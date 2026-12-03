#include "PluginProcessor.h"

#include <map>

#include <algorithm>
#include <cmath>

#include "ActivityFiles.h"
#include "BinaryData.h"
#include "Gpx.h"
#include "WebEditor.h"

namespace wr {

namespace {
// The factory presets' menu order: by category (Init's has none), then by name.
int categoryRank(const std::string& c) {
    static const char* const order[] = {"", "Keys", "Pads", "Stabs and plucks", "Bass", "Leads", "Textures"};
    for (int i = 0; i < int(std::size(order)); ++i) if (c == order[i]) return i;
    return int(std::size(order));
}

std::vector<Json> loadFactoryPresets() {
    std::vector<Json> out;
    for (int i = 0; i < BinaryData::namedResourceListSize; ++i) {
        if (!juce::String(BinaryData::originalFilenames[i]).endsWith(".waverunner")) continue;
        int size = 0;
        const char* data = BinaryData::getNamedResource(BinaryData::namedResourceList[i], size);
        const Json p = Json::parse(std::string(data, size_t(size)));
        if (p["patch"].isObject() && p["name"].isString()) out.push_back(p);
    }
    std::sort(out.begin(), out.end(), [](const Json& a, const Json& b) {
        const int ca = categoryRank(a["category"].asString()), cb = categoryRank(b["category"].asString());
        return ca != cb ? ca < cb : a["name"].asString() < b["name"].asString();
    });
    return out;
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
            const int version = owner_.activityVersion_.load();
            const float grain = owner_.grainNow_.load();
            if (!force_.exchange(false) && version == builtVersion_ && juce::exactlyEqual(grain, builtGrain_)) continue;
            const Activity a = owner_.activity();
            if (!a.track) continue;
            Pending p;
            try {
                p.tables = builder_.build(*a.track, std::to_string(version), grain);
                if (version != curvesVersion_ || !curves_) {
                    const auto b = bodyCurves(*a.track, 512);
                    curves_ = std::make_shared<const Curves>(Curves{{b.hr.begin(), b.hr.end()}, {b.cad.begin(), b.cad.end()}, {b.pace.begin(), b.pace.end()},
                                                                         {b.pwr.begin(), b.pwr.end()}, {b.grade.begin(), b.grade.end()}, b.totalSecs});
                    curvesVersion_ = version;
                }
                p.curves = curves_;
                p.activityVersion = version;
                p.grain = grain;
                p.ready = true;
                const juce::ScopedLock l(owner_.activityLock_);
                owner_.lastError_.clear();
            } catch (const std::exception& e) {
                const juce::ScopedLock l(owner_.activityLock_);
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
    builtIn_ = decodeRuns(Json::parse(std::string(BinaryData::waverunner_json, size_t(BinaryData::waverunner_jsonSize))));
    factory_ = loadFactoryPresets();
    activity_ = {std::make_shared<const Track>(builtIn_.front()), juce::String(builtIn_.front().id), {}};
    builder_ = std::make_unique<Builder>(*this);
}

WaverunnerProcessor::~WaverunnerProcessor() { builder_.reset(); }

bool WaverunnerProcessor::isBusesLayoutSupported(const BusesLayout& layouts) const {
    return layouts.getMainOutputChannelSet() == juce::AudioChannelSet::stereo() && layouts.getMainInputChannelSet().isDisabled();
}

void WaverunnerProcessor::prepareToPlay(double sampleRate, int) {
    if (!engine_ || std::abs(engine_->sampleRate() - sampleRate) > 1e-6) {
        engine_ = std::make_unique<Engine>(sampleRate, juce::Random::getSystemRandom().nextInt() | 1);
        engineActivityVersion_ = -1;
        engineGrain_ = -1;
        reader_.read(knobs_);
        params_ = knobs_;
        macros_.apply(params_);
        grainNow_.store(float(params_.grain));
        builder_->rebuild();
        // Wait for the first tables here (the audio isn't running yet), so the first notes sound.
        // Only the right ones: the engine would fade in from any it was given before them.
        for (int i = 0; i < 40 && !tablesCurrent(); ++i) {
            published_.wait(50);
            adoptTables(true);
        }
    }
    sustain_ = false;
    down_.fill(false);
    held_.fill(false);
}

juce::AudioProcessorEditor* WaverunnerProcessor::createEditor() { return new WebEditor(*this); }

// ---- audio ----------------------------------------------------------------------------------
bool WaverunnerProcessor::tablesCurrent() const {
    return engineActivityVersion_.load() == activityVersion_.load() && juce::exactlyEqual(engineGrain_.load(), grainNow_.load());
}

void WaverunnerProcessor::adoptTables(bool currentOnly) {
    const juce::SpinLock::ScopedTryLockType l(handoff_);
    if (!l.isLocked() || !pending_.ready || !graveyard_.empty()) return;
    if (currentOnly && (pending_.activityVersion != activityVersion_.load() || !juce::exactlyEqual(pending_.grain, grainNow_.load()))) return;
    engine_->setTables(pending_.tables);
    engine_->setCurves(pending_.curves);
    engineActivityVersion_ = pending_.activityVersion;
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
    lfoDrivesMacros_ = int(knobs_.env2.dest) >= int(Dest::M1) || int(knobs_.env3.dest) >= int(Dest::M1);
    for (const auto& L : knobs_.lfo) lfoDrivesMacros_ = lfoDrivesMacros_ || int(L.dest) >= int(Dest::M1);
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

    // The output's peaks, for the window's meter.
    const float* l = buffer.getReadPointer(0);
    const float* r = buffer.getNumChannels() > 1 ? buffer.getReadPointer(1) : l;
    float pl = peakL_.load(std::memory_order_relaxed), pr = peakR_.load(std::memory_order_relaxed);
    for (int i = 0; i < n; ++i) { pl = std::max(pl, std::abs(l[i])); pr = std::max(pr, std::abs(r[i])); }
    peakL_.store(pl, std::memory_order_relaxed);
    peakR_.store(pr, std::memory_order_relaxed);

    std::array<uint64_t, 2> keys{};
    for (size_t note = 0; note < 128; ++note)
        if (down_[note] || held_[note]) keys[note / 64] |= uint64_t(1) << (note % 64);
    keysShown_[0].store(keys[0], std::memory_order_relaxed);
    keysShown_[1].store(keys[1], std::memory_order_relaxed);

    const juce::SpinLock::ScopedTryLockType lock(stateLock_);
    if (lock.isLocked()) shown_ = engine_->state();
}

// The macros' values now (their knobs, plus any LFO or mod envelope aimed at them), and the patch
// the engine plays: the knobs plus the macros' modulation.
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
        // An LFO or mod envelope on a macro: follow it every engine block (2.7 ms at 48 kHz).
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
        engine_->setBend((m.getPitchWheelValue() - 8192) / 8192.0 * 2);   // ±2 semitones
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

// ---- activities -----------------------------------------------------------------------------
void WaverunnerProcessor::setActivity(Activity a) {
    {
        const juce::ScopedLock l(activityLock_);
        activity_ = std::move(a);
        lastError_.clear();
    }
    ++activityVersion_;
    builder_->poke();
}

void WaverunnerProcessor::selectBuiltIn(const juce::String& id) {
    for (const auto& t : builtIn_)
        if (juce::String(t.id) == id) { setActivity({std::make_shared<const Track>(t), id, {}}); return; }
}

bool WaverunnerProcessor::loadTrack(const Json& track, const std::string& label, double km) {
    if (!track.isObject()) return false;
    Track t;
    try { t = decodeTrack(track); } catch (const std::exception&) { return false; }
    t.label = label;
    t.km = km;
    if (t.lat.size() < 2 || t.lat.size() != t.lng.size() || t.lat.size() != t.alt.size()) return false;
    const auto saved = ActivityFiles::find(t);   // one of yours: the menu shows it by its name
    setActivity({std::make_shared<const Track>(std::move(t)), {}, saved});
    return true;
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
        // Stored at the precision a project keeps, so it sounds the same after reopening.
        Track stored = decodeTrack(encodeTrack(t));
        stored.label = t.label.empty() ? fallbackName.toStdString() : t.label;
        stored.km = std::round(route.total / 10) / 100;
        // Saved to your activities (under its name, or the file's), unless it's there already.
        juce::String saved = ActivityFiles::find(stored);
        if (saved.isEmpty()) {
            const auto name = ActivityFiles::freeName(juce::String(stored.label));
            if (ActivityFiles::save(name, stored).isEmpty()) saved = name;
        }
        setActivity({std::make_shared<const Track>(std::move(stored)), {}, saved});
        return {};
    } catch (const std::exception& e) {
        return e.what();
    }
}

juce::String WaverunnerProcessor::loadActivity(const juce::String& name) {
    Track t;
    if (auto err = ActivityFiles::load(name, t); err.isNotEmpty()) return err;
    const juce::String saved(t.label);
    setActivity({std::make_shared<const Track>(std::move(t)), {}, saved});
    return {};
}

juce::String WaverunnerProcessor::saveActivity(const juce::String& name) {
    const Activity a = activity();
    if (a.builtIn.isNotEmpty() || !a.track) return "Only your own activities can be saved (the built-in ones are always here).";
    if (auto err = ActivityFiles::save(name, *a.track); err.isNotEmpty()) return err;
    const juce::ScopedLock l(activityLock_);
    if (activity_.track == a.track) activity_.saved = ActivityFiles::cleanName(name);
    return {};
}

juce::String WaverunnerProcessor::renameActivity(const juce::String& from, const juce::String& to) {
    if (auto err = ActivityFiles::rename(from, to); err.isNotEmpty()) return err;
    const juce::ScopedLock l(activityLock_);
    if (activity_.saved.equalsIgnoreCase(from)) activity_.saved = ActivityFiles::fileFor(to).getFileNameWithoutExtension();
    return {};
}

juce::String WaverunnerProcessor::deleteActivity(const juce::String& name) {
    if (!ActivityFiles::remove(name)) return "There's no activity called \"" + name + "\" any more.";
    const juce::ScopedLock l(activityLock_);
    if (activity_.saved.equalsIgnoreCase(name)) activity_.saved.clear();   // it plays on, unsaved
    return {};
}

// ---- presets --------------------------------------------------------------------------------
void WaverunnerProcessor::applyPreset(const Json& preset) {
    writeParams(state_, Params::fromJson(preset["patch"], Params::init()));
    const Json& mac = preset["macros"];
    macros_.fromJson(mac["map"]);
    macros_.namesFromJson(mac["names"]);
    const Json& values = mac["values"];
    for (int m = 0; m < Macros::kCount; ++m)
        state_.getParameter(Macros::paramId(m))->setValueNotifyingHost(
            juce::jlimit(0.0f, 1.0f, float(values.isArray() && size_t(m) < values.size() ? values[size_t(m)].asNumber() : 0.0)));
    const Json& a = preset["activity"];
    if (a["id"].isString()) selectBuiltIn(juce::String(a["id"].asString()));
    else if (a["track"].isObject()) loadTrack(a["track"], a["label"].asString(), a["km"].asNumber());
}

// ---- saving with the project ----------------------------------------------------------------
// {"plugin": "Waverunner", "version": 2, "params": {id: its value}, "macros": {"map", "names"},
// "uiScale", "preset", "activity": {"id"} or {"label", "km", "track"}}.
// Version 2 keeps each parameter's own value (a menu's index, a knob's seconds or hertz), so a menu
// that gains choices keeps its place. Version 1 (Waverunner 1.0) kept the host's 0..1, which for a
// menu depends on how many choices it has: those reopen through kV1Choices below.
void WaverunnerProcessor::getStateInformation(juce::MemoryBlock& dest) {
    Json s = Json::object();
    s.set("plugin", "Waverunner");
    s.set("version", 2);
    Json params = Json::object();
    for (auto* p : getParameters())
        if (auto* rp = dynamic_cast<juce::RangedAudioParameter*>(p)) params.set(rp->paramID.toStdString(), double(rp->convertFrom0to1(rp->getValue())));
    s.set("params", params);
    if (const auto preset = presetShown(); preset.isNotEmpty()) s.set("preset", preset.toStdString());
    Json mac = Json::object();
    mac.set("map", macros_.toJson());
    mac.set("names", macros_.namesJson());
    s.set("macros", mac);
    if (uiScale_ > 0) s.set("uiScale", uiScale_);
    const Activity a = activity();
    Json act = Json::object();
    if (a.builtIn.isNotEmpty()) act.set("id", a.builtIn.toStdString());
    else if (a.track) {
        act.set("label", a.track->label);
        act.set("km", a.track->km);
        act.set("track", encodeTrack(*a.track));
    }
    s.set("activity", act);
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
    writeParams(state_, Params::init());   // anything the project doesn't name starts from Init
    const int version = s["version"].isNumber() ? int(s["version"].asNumber()) : 1;
    // Menus whose choices have grown since version 1, with how many they had then.
    static const std::map<juce::String, int> kV1Choices{{"lfo1Shape", 16}, {"lfo2Shape", 16}, {"lfo3Shape", 16}, {"lfo4Shape", 16}};
    for (const auto& [id, v] : s["params"].members()) {
        auto* p = state_.getParameter(juce::String(id));
        if (!p || !v.isNumber() || !std::isfinite(v.asNumber())) continue;
        float norm = float(v.asNumber());
        if (version >= 2) norm = p->convertTo0to1(float(v.asNumber()));
        else if (const auto old = kV1Choices.find(juce::String(id)); old != kV1Choices.end())
            norm = p->convertTo0to1(float(std::lround(juce::jlimit(0.0, 1.0, v.asNumber()) * (old->second - 1))));
        p->setValueNotifyingHost(juce::jlimit(0.0f, 1.0f, norm));
    }
    setPresetShown(s["preset"].isString() ? juce::String(s["preset"].asString()) : juce::String());
    macros_.fromJson(s["macros"]["map"]);
    macros_.namesFromJson(s["macros"]["names"]);
    if (s["uiScale"].isNumber()) setUiScale(s["uiScale"].asNumber());
    const Json& a = s["activity"];
    if (a["id"].isString()) selectBuiltIn(juce::String(a["id"].asString()));
    else if (a["track"].isObject()) loadTrack(a["track"], a["label"].asString(), a["km"].asNumber());
}

}  // namespace wr

juce::AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new wr::WaverunnerProcessor(); }
