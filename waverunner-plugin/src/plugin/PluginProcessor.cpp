#include "PluginProcessor.h"

#include <cmath>

#include "BinaryData.h"
#include "ActivityFiles.h"
#include "Gpx.h"
#include "PluginEditor.h"
#include "WebEditor.h"

namespace wr {

namespace {
constexpr const char* kSite = "https://kevinstabinski.com/waverunner.html";

// base64url without padding, as the website's share links use.
juce::String b64url(const std::string& bytes) {
    static const char* abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    auto at = [&](size_t i) { return i < bytes.size() ? unsigned(static_cast<unsigned char>(bytes[i])) : 0u; };
    juce::String out;
    for (size_t i = 0; i < bytes.size(); i += 3) {
        const unsigned v = at(i) << 16 | at(i + 1) << 8 | at(i + 2);
        const size_t left = bytes.size() - i;   // 1, 2 or 3+ bytes in this group
        out << abc[v >> 18 & 63] << abc[v >> 12 & 63];
        if (left > 1) out << abc[v >> 6 & 63];
        if (left > 2) out << abc[v & 63];
    }
    return out;
}
bool unb64url(const juce::String& s, std::string& out) {
    out.clear();
    unsigned acc = 0;
    int bits = 0;
    for (auto c : s) {
        int v;
        if (c >= 'A' && c <= 'Z') v = int(c - 'A');
        else if (c >= 'a' && c <= 'z') v = int(c - 'a') + 26;
        else if (c >= '0' && c <= '9') v = int(c - '0') + 52;
        else if (c == '-' || c == '+') v = 62;
        else if (c == '_' || c == '/') v = 63;
        else if (c == '=') break;
        else return false;
        acc = (acc << 6) | unsigned(v);
        bits += 6;
        if (bits >= 8) { bits -= 8; out += char((acc >> bits) & 0xFF); }
    }
    return true;
}
// The run of characters after `key=` that match the website's pattern ([A-Za-z0-9_-]+).
juce::String linkField(const juce::String& text, const juce::String& key) {
    for (int at = text.indexOf(key + "="); at >= 0; at = text.indexOf(at + 1, key + "=")) {
        if (at > 0 && text[at - 1] != '#' && text[at - 1] != '&') continue;
        juce::String v;
        for (int i = at + key.length() + 1; i < text.length(); ++i) {
            const auto c = text[i];
            if (!(juce::CharacterFunctions::isLetterOrDigit(c) || c == '-' || c == '_')) break;
            v += c;
        }
        return v;
    }
    return {};
}
}  // namespace

// ---- builds tables off the audio thread ---------------------------------------------------
class WaverunnerProcessor::Builder : public juce::Thread {
public:
    explicit Builder(WaverunnerProcessor& p) : Thread("Waverunner tables"), owner_(p) { startThread(); }
    ~Builder() override {
        signalThreadShouldExit();
        wake_.signal();
        stopThread(5000);
    }
    void poke() { wake_.signal(); }
    void rebuild() { force_ = true; wake_.signal(); }   // e.g. a new engine that has no tables yet

    void run() override {
        while (!threadShouldExit()) {
            wake_.wait(40);
            freeFinished();
            const int version = owner_.raceVersion_.load();
            const float grain = owner_.grainNow_.load();
            if (!force_.exchange(false) && version == builtVersion_ && juce::exactlyEqual(grain, builtGrain_)) continue;
            Race r;
            {
                const juce::ScopedLock l(owner_.raceLock_);
                r = owner_.race_;
            }
            if (!r.track) continue;
            Pending p;
            try {
                p.tables = builder_.build(*r.track, (r.key + "#" + juce::String(version)).toStdString(), grain);
                if (version != curvesVersion_ || !curves_) {
                    const auto b = bodyCurves(*r.track, 512);
                    curves_ = std::make_shared<const Curves>(Curves{{b.hr.begin(), b.hr.end()}, {b.cad.begin(), b.cad.end()}, {b.pace.begin(), b.pace.end()},
                                                                         {b.pwr.begin(), b.pwr.end()}, {b.grade.begin(), b.grade.end()}, b.totalSecs});
                    curvesVersion_ = version;
                }
                p.curves = curves_;
                p.raceVersion = version;
                p.grain = grain;
                p.ready = true;
                const juce::ScopedLock l(owner_.raceLock_);
                owner_.lastError_.clear();
            } catch (const std::exception& e) {
                const juce::ScopedLock l(owner_.raceLock_);
                owner_.lastError_ = e.what();
            }
            builtVersion_ = version;
            builtGrain_ = grain;
            if (!p.ready) continue;
            {
                const juce::SpinLock::ScopedLockType l(owner_.handoff_);
                std::swap(owner_.pending_, p);   // p now holds anything never picked up: freed below, not under the lock
            }
            owner_.published_.signal();
        }
    }

private:
    void freeFinished() {
        Engine::Retired done;
        const juce::SpinLock::ScopedLockType l(owner_.handoff_);
        std::swap(done, owner_.graveyard_);
        // `done` is destroyed after the lock is released (declared before it)
    }

    WaverunnerProcessor& owner_;
    juce::WaitableEvent wake_;
    std::atomic<bool> force_{false};
    TableBuilder builder_;
    int builtVersion_ = -1, curvesVersion_ = -1;
    float builtGrain_ = -1;
    CurvesPtr curves_;
};

// ---- setup ----------------------------------------------------------------------------------
WaverunnerProcessor::WaverunnerProcessor()
    : AudioProcessor(BusesProperties().withOutput("Output", juce::AudioChannelSet::stereo(), true)),
      state_(*this, nullptr, "Waverunner", ParamTable::get().layout()),
      reader_(state_),
      params_(Params::init()) {
    races_ = decodeRuns(Json::parse(std::string(BinaryData::waverunner_json, size_t(BinaryData::waverunner_jsonSize))));
    for (auto& r : races_) r.id = r.id.empty() ? "race" : r.id;
    const Json presets = Json::parse(std::string(BinaryData::presets_json, size_t(BinaryData::presets_jsonSize)));
    for (const auto& p : presets["presets"].items()) presets_.push_back({juce::String(p["name"].asString()), p["patch"]});
    race_ = {std::make_shared<const Track>(races_.front()), "race:" + juce::String(races_.front().id), {}};
    builder_ = std::make_unique<Builder>(*this);
}

WaverunnerProcessor::~WaverunnerProcessor() { builder_.reset(); }

bool WaverunnerProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const {
    return layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo() && layouts.getMainInputChannelSet().isDisabled();
}

void WaverunnerProcessor::prepareToPlay(double sampleRate, int) {
    if (!engine_ || std::abs(engine_->sampleRate() - sampleRate) > 1e-6) {
        engine_ = std::make_unique<Engine>(sampleRate, juce::Random::getSystemRandom().nextInt() | 1);
        engineRaceVersion_ = -1;
        engineGrain_ = -1;
        reader_.read(knobs_);
        params_ = knobs_;
        macros_.apply(params_);
        grainNow_.store(float(params_.grain));
        builder_->rebuild();
        // Wait for the first tables here (the audio isn't running yet), so the first notes sound.
        for (int i = 0; i < 40 && !tablesCurrent(); ++i) {
            published_.wait(50);
            adoptTables();
        }
    }
    sustain_ = false;
    down_.fill(false);
    held_.fill(false);
}

// ---- audio ----------------------------------------------------------------------------------
bool WaverunnerProcessor::tablesCurrent() const {
    return engineRaceVersion_.load() == raceVersion_.load() && juce::exactlyEqual(engineGrain_.load(), grainNow_.load());
}

void WaverunnerProcessor::adoptTables() {
    const juce::SpinLock::ScopedTryLockType l(handoff_);
    if (!l.isLocked() || !pending_.ready || !graveyard_.empty()) return;
    engine_->setTables(pending_.tables);
    engine_->setCurves(pending_.curves);
    engineRaceVersion_ = pending_.raceVersion;
    engineGrain_ = pending_.grain;
    pending_ = Pending{};                  // the engine holds these now, so nothing is freed here
    graveyard_ = engine_->takeRetired();   // freed later by the builder thread
}

void WaverunnerProcessor::processBlock(juce::AudioBuffer<float>& buffer, juce::MidiBuffer& midi) {
    juce::ScopedNoDenormals noDenormals;
    const int n = buffer.getNumSamples();
    if (!engine_) { buffer.clear(); return; }

    reader_.read(knobs_);
    knobs_.cap = 8;
    // Synced LFOs and the delay follow the project's tempo (120 if the host doesn't say).
    knobs_.bpm = 120;
    if (auto* head = getPlayHead())
        if (auto pos = head->getPosition())
            if (auto bpm = pos->getBpm(); bpm && *bpm > 0) knobs_.bpm = *bpm;
    if (knobs_.voices != lastVoices_) { engine_->allOff(); lastVoices_ = knobs_.voices; }
    lfoDrivesMacros_ = false;
    for (const auto& L : knobs_.lfo) lfoDrivesMacros_ = lfoDrivesMacros_ || int(L.dest) >= int(Dest::M1);
    lfoDrivesMacros_ = lfoDrivesMacros_ || int(knobs_.env2.dest) >= int(Dest::M1) || int(knobs_.env3.dest) >= int(Dest::M1);
    modulate();

    adoptTables();
    if (isNonRealtime() && !tablesCurrent()) {
        // Rendering offline (freeze, export): wait for the right tables rather than play stale ones.
        builder_->poke();
        for (int i = 0; i < 300 && !tablesCurrent(); ++i) {
            published_.wait(10);
            adoptTables();
        }
    }

    playInterfaceEvents();
    float* L = buffer.getWritePointer(0);
    float* R = buffer.getNumChannels() > 1 ? buffer.getWritePointer(1) : nullptr;
    int from = 0;
    for (const auto meta : midi) {
        const int at = juce::jlimit(0, n, meta.samplePosition);
        if (at > from) { render(L + from, R ? R + from : nullptr, at - from); from = at; }
        handleMidi(meta.getMessage());
    }
    if (from < n) render(L + from, R ? R + from : nullptr, n - from);
    for (int ch = 2; ch < buffer.getNumChannels(); ++ch) buffer.clear(ch, 0, n);

    // The output for the meter and spectrogram.
    {
        const float* l = buffer.getReadPointer(0);
        const float* r = buffer.getNumChannels() > 1 ? buffer.getReadPointer(1) : l;
        float pl = peakL_.load(std::memory_order_relaxed), pr = peakR_.load(std::memory_order_relaxed);
        uint32_t w = scopeWrite_.load(std::memory_order_relaxed);
        for (int i = 0; i < n; ++i) {
            pl = std::max(pl, std::abs(l[i]));
            pr = std::max(pr, std::abs(r[i]));
            scope_[w++ & (kScopeSize - 1)].store(0.5f * (l[i] + r[i]), std::memory_order_relaxed);
        }
        scopeWrite_.store(w, std::memory_order_release);
        peakL_.store(pl, std::memory_order_relaxed);
        peakR_.store(pr, std::memory_order_relaxed);
    }

    std::array<uint64_t, 2> keys{};
    for (size_t note = 0; note < 128; ++note)
        if (down_[note] || held_[note]) keys[note / 64] |= uint64_t(1) << (note % 64);
    keysShown_[0].store(keys[0], std::memory_order_relaxed);
    keysShown_[1].store(keys[1], std::memory_order_relaxed);

    const juce::SpinLock::ScopedTryLockType l(stateLock_);
    if (l.isLocked()) shown_ = engine_->state();
}

// The macros' values now (their knobs, plus any LFO or the mod envelope aimed at them), and the
// patch the engine plays: the knobs plus the macros' modulation.
void WaverunnerProcessor::modulate() {
    std::array<float, Macros::kCount> v{};
    for (int m = 0; m < Macros::kCount; ++m) v[size_t(m)] = macros_.value(m);
    if (lfoDrivesMacros_) {
        const EngineState& st = engine_->state();
        for (size_t i = 0; i < 4; ++i)
            if (const int d = int(knobs_.lfo[i].dest) - int(Dest::M1); d >= 0) v[size_t(d)] += float(knobs_.lfo[i].amt * st.lfoOut[i]);
        if (const int d = int(knobs_.env2.dest) - int(Dest::M1); d >= 0) v[size_t(d)] += float(knobs_.env2.amt * st.env2Level);
        if (const int d = int(knobs_.env3.dest) - int(Dest::M1); d >= 0) v[size_t(d)] += float(knobs_.env3.amt * st.env3Level);
    }
    for (int m = 0; m < Macros::kCount; ++m) {
        v[size_t(m)] = juce::jlimit(0.0f, 1.0f, v[size_t(m)]);
        macroNow_[size_t(m)].store(v[size_t(m)], std::memory_order_relaxed);
    }
    params_ = knobs_;
    macros_.apply(params_, v);
    engine_->setParams(params_);
    grainNow_.store(float(params_.grain));
}

void WaverunnerProcessor::render(float* L, float* R, int n) {
    std::array<float, Engine::kBlock> scratch;
    for (int done = 0; done < n; done += Engine::kBlock) {
        const int m = std::min(Engine::kBlock, n - done);
        // An LFO or the mod envelope on a macro: follow it every engine block (2.7 ms at 48 kHz).
        if (lfoDrivesMacros_) modulate();
        engine_->process(L + done, R ? R + done : scratch.data(), m);
    }
}

void WaverunnerProcessor::handleMidi(const juce::MidiMessage& m) {
    if (m.isNoteOn()) {
        const int note = m.getNoteNumber();
        down_[size_t(note)] = true;
        held_[size_t(note)] = false;
        keyVel_[size_t(note)].store(uint8_t(juce::jlimit(1, 127, juce::roundToInt(m.getFloatVelocity() * 127))), std::memory_order_relaxed);
        engine_->noteOn(note, m.getFloatVelocity());
    } else if (m.isNoteOff()) {
        const int note = m.getNoteNumber();
        down_[size_t(note)] = false;
        if (sustain_) held_[size_t(note)] = true;
        else engine_->noteOff(note);
    } else if (m.isSustainPedalOn()) {
        sustain_ = true;
    } else if (m.isSustainPedalOff()) {
        sustain_ = false;
        for (int note = 0; note < 128; ++note)
            if (held_[size_t(note)]) { held_[size_t(note)] = false; if (!down_[size_t(note)]) engine_->noteOff(note); }
    } else if (m.isPitchWheel()) {
        engine_->setBend((m.getPitchWheelValue() - 8192) / 8192.0 * 2);   // ±2 semitones, as on the website
    } else if (m.isControllerOfType(1)) {
        engine_->setWheel(m.getControllerValue() / 127.0);
    } else if (m.isAllNotesOff() || m.isAllSoundOff()) {
        engine_->allOff();
        sustain_ = false;
        down_.fill(false);
        held_.fill(false);
    }
}

void WaverunnerProcessor::fromInterface(UiEvent type, int note, float value) {
    const auto w = uiFifo_.write(1);   // single writer: the message thread
    if (w.blockSize1 > 0) uiQueue_[size_t(w.startIndex1)] = {type, juce::jlimit(0, 127, note), value};
}

void WaverunnerProcessor::playInterfaceEvents() {
    const auto r = uiFifo_.read(uiFifo_.getNumReady());
    auto play = [this](const Queued& q) {
        switch (q.type) {
            case UiEvent::NoteOn: handleMidi(juce::MidiMessage::noteOn(1, q.note, juce::jlimit(0.0f, 1.0f, q.value))); break;
            case UiEvent::NoteOff: handleMidi(juce::MidiMessage::noteOff(1, q.note)); break;
            case UiEvent::AllOff: handleMidi(juce::MidiMessage::allNotesOff(1)); break;
            case UiEvent::Bend: engine_->setBend(double(q.value)); break;
            case UiEvent::Wheel: engine_->setWheel(double(q.value)); break;
        }
    };
    for (int i = 0; i < r.blockSize1; ++i) play(uiQueue_[size_t(r.startIndex1 + i)]);
    for (int i = 0; i < r.blockSize2; ++i) play(uiQueue_[size_t(r.startIndex2 + i)]);
}

void WaverunnerProcessor::readScope(float* out, int n) const {
    n = std::min(n, kScopeSize);
    const uint32_t w = scopeWrite_.load(std::memory_order_acquire);
    for (int i = 0; i < n; ++i) out[i] = scope_[(w - uint32_t(n) + uint32_t(i)) & (kScopeSize - 1)].load(std::memory_order_relaxed);
}

std::pair<float, float> WaverunnerProcessor::takePeaks() {
    return {peakL_.exchange(0, std::memory_order_relaxed), peakR_.exchange(0, std::memory_order_relaxed)};
}

bool WaverunnerProcessor::keyDown(int note) const {
    if (note < 0 || note > 127) return false;
    return (keysShown_[size_t(note / 64)].load(std::memory_order_relaxed) >> (note % 64)) & 1;
}

EngineState WaverunnerProcessor::engineState() const {
    const juce::SpinLock::ScopedLockType l(stateLock_);
    return shown_;
}

// ---- races ----------------------------------------------------------------------------------
bool WaverunnerProcessor::loadTrack(const Json& track, const std::string& label, double km) {
    if (!track.isObject()) return false;
    Track t;
    try { t = decodeTrack(track); } catch (const std::exception&) { return false; }
    t.id = "gpx";
    t.label = label;
    t.km = km;
    if (t.lat.size() < 2 || t.lat.size() != t.lng.size() || t.lat.size() != t.alt.size()) return false;
    const auto saved = ActivityFiles::find(t);   // one of your activities (the menu shows it by its name)
    setRace({std::make_shared<const Track>(std::move(t)), "gpx", saved});
    return true;
}

void WaverunnerProcessor::setRace(Race r) {
    {
        const juce::ScopedLock l(raceLock_);
        race_ = std::move(r);
        lastError_.clear();
    }
    ++raceVersion_;
    builder_->poke();
}

void WaverunnerProcessor::selectRace(const juce::String& id) {
    for (const auto& t : races_)
        if (juce::String(t.id) == id) { setRace({std::make_shared<const Track>(t), "race:" + id, {}}); return; }
}

juce::String WaverunnerProcessor::loadGpx(const juce::File& file) {
    if (!file.existsAsFile()) return "That file couldn't be opened.";
    if (file.getSize() > 64 * 1024 * 1024) return "That file is too big to be a GPX track.";
    return loadGpxText(file.loadFileAsString(), file.getFileNameWithoutExtension());
}

juce::String WaverunnerProcessor::loadGpxText(const juce::String& text, const juce::String& fallbackName) {
    try {
        Track t = parseGpx(text);
        const Route route = resample(t.lat, t.lng, t.alt);   // throws for tracks under 50 m
        // Store at the precision the project saves, so the sound is the same after reopening.
        Track stored = decodeTrack(encodeTrack(t));
        stored.id = "gpx";
        stored.label = t.label.empty() ? fallbackName.toStdString() : t.label;
        stored.km = std::round(route.total / 10) / 100;
        // Saved to your activities (under its name, or the file's), unless it's there already.
        juce::String saved = ActivityFiles::find(stored);
        if (saved.isEmpty()) {
            const auto name = ActivityFiles::freeName(juce::String(stored.label));
            if (ActivityFiles::save(name, stored).isEmpty()) saved = name;
        }
        setRace({std::make_shared<const Track>(std::move(stored)), "gpx", saved});
        return {};
    } catch (const std::exception& e) {
        return e.what();
    }
}

juce::String WaverunnerProcessor::loadActivity(const juce::String& name) {
    Track t;
    if (auto err = ActivityFiles::load(name, t); err.isNotEmpty()) return err;
    const auto saved = juce::String(t.label);
    setRace({std::make_shared<const Track>(std::move(t)), "gpx", saved});
    return {};
}

juce::String WaverunnerProcessor::saveActivity(const juce::String& name) {
    std::shared_ptr<const Track> t;
    {
        const juce::ScopedLock l(raceLock_);
        if (race_.key != "gpx" || !race_.track) return "Only your own activities can be saved (the built-in ones are always here).";
        t = race_.track;
    }
    if (auto err = ActivityFiles::save(name, *t); err.isNotEmpty()) return err;
    const juce::ScopedLock l(raceLock_);
    if (race_.track == t) race_.saved = ActivityFiles::cleanName(name);
    return {};
}

juce::String WaverunnerProcessor::renameActivity(const juce::String& from, const juce::String& to) {
    if (auto err = ActivityFiles::rename(from, to); err.isNotEmpty()) return err;
    const juce::ScopedLock l(raceLock_);
    if (race_.saved.equalsIgnoreCase(from)) race_.saved = ActivityFiles::fileFor(to).getFileNameWithoutExtension();
    return {};
}

juce::String WaverunnerProcessor::deleteActivity(const juce::String& name) {
    if (!ActivityFiles::remove(name)) return "There's no activity called \"" + name + "\" any more.";
    const juce::ScopedLock l(raceLock_);
    if (race_.saved.equalsIgnoreCase(name)) race_.saved.clear();   // it keeps playing, unsaved
    return {};
}

juce::String WaverunnerProcessor::raceSaved() const { const juce::ScopedLock l(raceLock_); return race_.saved; }

juce::String WaverunnerProcessor::raceKey() const { const juce::ScopedLock l(raceLock_); return race_.key; }
juce::String WaverunnerProcessor::raceLabel() const {
    const juce::ScopedLock l(raceLock_);
    return race_.saved.isNotEmpty() ? race_.saved : race_.track ? juce::String(race_.track->label) : juce::String();
}
double WaverunnerProcessor::raceKm() const { const juce::ScopedLock l(raceLock_); return race_.track ? race_.track->km : 0; }
bool WaverunnerProcessor::raceHasMetric(int which) const {
    const juce::ScopedLock l(raceLock_);
    if (!race_.track) return false;
    return which == 0 ? !race_.track->hr.empty() : which == 1 ? !race_.track->cad.empty() : !race_.track->secs.empty();
}

juce::String WaverunnerProcessor::status() const {
    const juce::ScopedLock l(raceLock_);
    if (lastError_.isNotEmpty()) return lastError_;
    if (!race_.track) return "No activity loaded.";
    juce::String s = juce::String(race_.track->label) + ", " + juce::String(race_.track->km, 1) + " km";
    if (engine_ && !tablesCurrent()) s << " - building wavetables...";
    return s;
}

// ---- patches --------------------------------------------------------------------------------
void WaverunnerProcessor::applyPreset(int index) {
    if (index < 0 || index >= int(presets_.size())) return;
    const Json& patch = presets_[size_t(index)].patch;
    writeParams(state_, Params::fromJson(patch, Params::init()));
    // Its macros (what they drive, where they sit, their names); none if it has none.
    const Json& mac = patch["macros"];
    macros_.fromJson(mac["map"]);
    macros_.namesFromJson(mac["names"]);
    const Json& values = mac["values"];
    for (int m = 0; m < Macros::kCount; ++m) {
        auto* param = state_.getParameter(Macros::paramId(m));
        param->setValueNotifyingHost(juce::jlimit(0.0f, 1.0f, float(values.isArray() && size_t(m) < values.size() ? values[size_t(m)].asNumber() : 0.0)));
    }
}

juce::String WaverunnerProcessor::shareLink() const {
    const std::string json = paramsFrom(state_).toJson().dump();
    const juce::String key = raceKey();
    return juce::String(kSite) + "#patch=" + b64url(json) + (key.startsWith("race:") ? "&activity=" + key.fromFirstOccurrenceOf("race:", false, false) : juce::String());
}

juce::String WaverunnerProcessor::applyLink(const juce::String& text) {
    const auto t = text.trim();
    std::string json;
    const auto field = linkField(t, "patch");
    if (field.isNotEmpty()) { if (!unb64url(field, json)) return "That link's patch couldn't be read."; }
    else if (t.startsWithChar('{')) json = t.toStdString();
    else return "Paste a Waverunner share link (it has #patch= in it) or a patch's JSON.";
    try {
        const Json j = Json::parse(json);
        if (!j.isObject()) throw std::runtime_error("not a patch");
        writeParams(state_, Params::fromJson(j, Params::init()));   // like the website: Init, then the link's values
    } catch (const std::exception&) {
        return "That link's patch couldn't be read.";
    }
    // The activity the link names (links made before it was called that say run=).
    auto run = linkField(t, "activity");
    if (run.isEmpty()) run = linkField(t, "run");
    if (run.isNotEmpty()) selectRace(run);
    // The macros (the plugin's own; the website ignores them): what they drive, where they sit,
    // their names. A link without them leaves the macros alone.
    if (const auto m = linkField(t, "macros"); m.isNotEmpty()) {
        std::string mj;
        try {
            if (unb64url(m, mj)) {
                const Json mac = Json::parse(mj);
                macros_.fromJson(mac["map"]);
                macros_.namesFromJson(mac["names"]);
                for (int i = 0; i < Macros::kCount; ++i)
                    state_.getParameter(Macros::paramId(i))->setValueNotifyingHost(
                        juce::jlimit(0.0f, 1.0f, float(mac["values"].isArray() && size_t(i) < mac["values"].size() ? mac["values"][size_t(i)].asNumber() : 0.0)));
            }
        } catch (const std::exception&) {}
    }
    return {};
}

// ---- saving with the project ----------------------------------------------------------------
void WaverunnerProcessor::getStateInformation(juce::MemoryBlock& dest) {
    Json s = Json::object();
    s.set("plugin", "Waverunner");
    s.set("version", 4);   // 2: Grain's range is 1% to 100% (it was 1% to 40%). 3: more filter types, and LFO/mod envelope targets for the macros.
                           // 4: effect slots (instead of one effects order), and LFO divisions end with Activity
    s.set("patch", paramsFrom(state_).toJson());   // readable, and what the website understands
    // The parameters exactly as the host holds them (0..1), so reopening a project is exact.
    Json exact = Json::object();
    for (auto* p : getParameters())
        if (auto* rp = dynamic_cast<juce::RangedAudioParameter*>(p)) exact.set(rp->paramID.toStdString(), double(rp->getValue()));
    s.set("params", exact);
    s.set("macros", macros_.toJson());   // what each macro drives (their values are in "params")
    s.set("macroNames", macros_.namesJson());
    if (uiScale_ > 0) s.set("uiScale", uiScale_);
    Json race = Json::object();
    {
        const juce::ScopedLock l(raceLock_);
        race.set("key", race_.key.toStdString());
        if (race_.key == "gpx" && race_.track) {
            race.set("label", race_.track->label);
            race.set("km", race_.track->km);
            race.set("track", encodeTrack(*race_.track));
        }
    }
    s.set("race", race);
    const std::string text = s.dump();
    dest.replaceAll(text.data(), text.size());
}

void WaverunnerProcessor::setStateInformation(const void* data, int size) {
    Json s;
    try {
        s = Json::parse(std::string(static_cast<const char*>(data), size_t(std::max(0, size))));
    } catch (const std::exception&) {
        return;   // not ours, or damaged: keep the current sound
    }
    if (s["plugin"].asString() != "Waverunner") return;
    writeParams(state_, Params::fromJson(s["patch"], Params::init()));
    // A project saved before Grain's range grew holds its 0..1 position on the old range: its value
    // comes from the patch instead.
    // Likewise a project saved before the filter types and the LFO and mod envelope targets grew:
    // their 0..1 positions meant other choices then, so those come from the patch too.
    const double version = s["version"].isNumber() ? s["version"].asNumber() : 1;
    const auto fromPatch = [version](const std::string& id) {
        if (version < 2 && id == "grain") return true;
        if (version < 4 && id.rfind("lfo", 0) == 0 && id.size() == 7 && id.compare(4, 3, "Div") == 0) return true;   // the list grew (Activity)
        return version < 3 && (id == "filterType" || id == "env2Dest" || (id.rfind("lfo", 0) == 0 && id.size() == 8 && id.compare(4, 4, "Dest") == 0));
    };
    for (const auto& [id, v] : s["params"].members())
        if (fromPatch(id)) continue;
        else if (auto* p = state_.getParameter(juce::String(id)); p && v.isNumber() && std::isfinite(v.asNumber()))
            p->setValueNotifyingHost(juce::jlimit(0.0f, 1.0f, float(v.asNumber())));
    // Before the slots, the four effects ran in the order of one "fxOrder" parameter: the same effects
    // in the same order, as slots.
    if (version < 4 && s["params"]["fxOrder"].isNumber()) {
        Params p = paramsFrom(state_);
        p.fx.slots = slotsFromOldOrder(s["params"]["fxOrder"].asNumber());
        writeParams(state_, p);
    }
    macros_.fromJson(s["macros"]);
    macros_.namesFromJson(s["macroNames"]);
    if (s["uiScale"].isNumber()) setUiScale(s["uiScale"].asNumber());
    const Json& race = s["race"];
    const juce::String key = race["key"].asString();
    if (key == "gpx" && race["track"].isObject()) {
        loadTrack(race["track"], race["label"].asString(), race["km"].asNumber());
    } else if (key.startsWith("race:")) {
        selectRace(key.fromFirstOccurrenceOf("race:", false, false));
    }
}

juce::AudioProcessorEditor* WaverunnerProcessor::createEditor() {
#if JUCE_WEB_BROWSER
    return new WebEditor(*this);        // the website's interface
#else
    return new WaverunnerEditor(*this); // a plain one, for builds without a web view
#endif
}

}  // namespace wr

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new wr::WaverunnerProcessor(); }
