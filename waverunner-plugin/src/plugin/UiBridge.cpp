#include "UiBridge.h"

#include "ActivityFiles.h"
#include "PresetFiles.h"

#include "ParamTable.h"

namespace wr {

namespace {
constexpr juce::uint32 kGestureEndMs = 300;   // a knob counts as let go this long after it last moved

juce::var object(std::initializer_list<std::pair<const char*, juce::var>> fields) {
    auto* o = new juce::DynamicObject();
    for (const auto& [k, v] : fields) o->setProperty(k, v);
    return juce::var(o);
}
juce::var pair(double a, double b) { return juce::Array<juce::var>{a, b}; }

constexpr int kFft = 4096, kBands = 96;
constexpr double kPi = 3.14159265358979323846;

// In-place radix-2 FFT of real input (im starts at 0).
void fft(std::vector<double>& re, std::vector<double>& im) {
    const int n = int(re.size());
    for (int i = 1, j = 0; i < n; ++i) {
        int bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) { std::swap(re[size_t(i)], re[size_t(j)]); std::swap(im[size_t(i)], im[size_t(j)]); }
    }
    for (int len = 2; len <= n; len <<= 1) {
        const double ang = -2 * kPi / len;
        for (int i = 0; i < n; i += len)
            for (int k = 0; k < len / 2; ++k) {
                const double c = std::cos(ang * k), s = std::sin(ang * k);
                const size_t a = size_t(i + k), b = a + size_t(len / 2);
                const double xr = re[b] * c - im[b] * s, xi = re[b] * s + im[b] * c;
                re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
            }
    }
}
std::string currentPatch(const juce::AudioProcessorValueTreeState& s) { return paramsFrom(s).toJson().dump(); }
}  // namespace

juce::File& UiBridge::storageOverride() {
    static juce::File f;
    return f;
}

juce::File UiBridge::storageFile() {
    if (storageOverride() != juce::File()) return storageOverride();
    auto base = juce::File::getSpecialLocation(juce::File::userApplicationDataDirectory);
#if JUCE_MAC
    base = base.getChildFile("Application Support");
#endif
    return base.getChildFile("Kev's Kitchen").getChildFile("Waverunner").getChildFile("storage.json");
}

juce::String UiBridge::presetsJson() {
    Json st = Json::parse(storageJson().toStdString());
    if (st["waverunner-user-presets"].isString()) {
        PresetFiles::migrate(st);
        const auto f = storageFile();
        f.getParentDirectory().createDirectory();
        f.replaceWithText(juce::String(st.dump()));
    }
    return juce::String(PresetFiles::all().dump());
}

void UiBridge::storeValue(const juce::String& key, const juce::String& value) {
    Json all = Json::parse(storageJson().toStdString());
    all.set(key.toStdString(), value.toStdString());
    const auto f = storageFile();
    f.getParentDirectory().createDirectory();
    f.replaceWithText(juce::String(all.dump()));
}

juce::String UiBridge::storageJson() {
    const auto text = storageFile().loadFileAsString();
    try {
        if (Json::parse(text.toStdString()).isObject()) return text;
    } catch (const std::exception&) {}
    return "{}";
}

UiBridge::UiBridge(WaverunnerProcessor& p, Emit emit, std::function<void()> chooseGpx)
    : proc_(p), emit_(std::move(emit)), chooseGpx_(std::move(chooseGpx)) {
    const auto n = ParamTable::get().defs().size();
    inGesture_.assign(n, false);
    touched_.assign(n, 0);
    known_ = currentPatch(proc_.state());
    raceShown_ = proc_.raceVersion();
}

UiBridge::~UiBridge() { endGestures(true); }

juce::String UiBridge::patchJson() const { return juce::String(currentPatch(proc_.state())); }

juce::var UiBridge::raceMessage() const {
    const auto key = proc_.raceKey();
    juce::var m = object({{"type", "race"}, {"key", key}, {"label", proc_.raceLabel()}, {"km", proc_.raceKm()}, {"saved", proc_.raceSaved()}});
    if (key == "gpx")
        if (const auto t = proc_.raceTrack()) m.getDynamicObject()->setProperty("track", juce::String(encodeTrack(*t).dump()));
    return m;
}

void UiBridge::say(const juce::String& text, bool error) { emit_(object({{"type", "status"}, {"text", text}, {"error", error}})); }

void UiBridge::sendRace() {
    raceShown_ = proc_.raceVersion();
    emit_(raceMessage());
}

void UiBridge::sendActivities() {
    juce::Array<juce::var> list;
    for (const auto& n : ActivityFiles::names()) list.add(n);
    emit_(object({{"type", "activities"}, {"list", list}}));
}

void UiBridge::writeFromPage(const Params& p) {
    const auto& defs = ParamTable::get().defs();
    const auto now = juce::Time::getMillisecondCounter();
    for (size_t i = 0; i < defs.size(); ++i) {
        auto* param = proc_.state().getParameter(defs[i].id);
        // Compare values, not 0..1 positions: a stepped control (octave, voices) automated to an
        // in-between position already stands for this value, and rewriting it would record
        // automation just for opening the window.
        const float target = juce::jlimit(defs[i].min, defs[i].max, float(defs[i].get(p)));
        const float current = param->convertFrom0to1(param->getValue());
        if (std::abs(target - current) <= 1e-6f * std::max(1.0f, std::abs(target))) continue;
        const float norm = param->convertTo0to1(target);
        if (!inGesture_[i]) { param->beginChangeGesture(); inGesture_[i] = true; }
        param->setValueNotifyingHost(norm);
        touched_[i] = now;
    }
    known_ = currentPatch(proc_.state());
}

void UiBridge::endGestures(bool all) {
    const auto& defs = ParamTable::get().defs();
    const auto now = juce::Time::getMillisecondCounter();
    for (int m = 0; m < Macros::kCount; ++m)
        if (macroGesture_[size_t(m)] && (all || now - macroTouched_[size_t(m)] > kGestureEndMs)) {
            proc_.state().getParameter(Macros::paramId(m))->endChangeGesture();
            macroGesture_[size_t(m)] = false;
        }
    for (size_t i = 0; i < defs.size(); ++i)
        if (inGesture_[i] && (all || now - touched_[i] > kGestureEndMs)) {
            proc_.state().getParameter(defs[i].id)->endChangeGesture();
            inGesture_[i] = false;
        }
}

void UiBridge::loadGpxFile(const juce::File& f) {
    const auto err = proc_.loadGpx(f);
    if (err.isNotEmpty()) say(err, true);
    else { sendActivities(); gpxLoaded(); }
}

// After a GPX loads: where it went (saved to your activities, or already there).
void UiBridge::gpxLoaded() {
    const auto saved = proc_.raceSaved();
    say(saved.isNotEmpty() ? "Loaded \"" + saved + "\", saved in your activities." : juce::String("Loaded. It's saved with your project."));
}

void UiBridge::handle(const juce::var& m) {
    const auto type = m["type"].toString();
    using E = WaverunnerProcessor::UiEvent;
    if (type == "params") {
        try {
            const Json j = Json::parse(m["json"].toString().toStdString());
            if (j.isObject()) writeFromPage(Params::fromJson(j, Params::init()));
        } catch (const std::exception&) {}
    } else if (type == "noteOn") proc_.fromInterface(E::NoteOn, int(m["note"]), float(double(m["vel"])));
    else if (type == "noteOff") proc_.fromInterface(E::NoteOff, int(m["note"]));
    else if (type == "allOff") proc_.fromInterface(E::AllOff);
    else if (type == "bend") proc_.fromInterface(E::Bend, 0, float(double(m["value"])));
    else if (type == "wheel") proc_.fromInterface(E::Wheel, 0, float(double(m["value"])));
    else if (type == "race") proc_.selectRace(m["id"].toString());
    else if (type == "chooseGpx") { if (chooseGpx_) chooseGpx_(); }
    else if (type == "gpxText") {
        const auto err = proc_.loadGpxText(m["text"].toString(), m["name"].toString());
        if (err.isNotEmpty()) say(err, true);
        else { sendActivities(); gpxLoaded(); }
    } else if (type == "activities") {   // the activity menu opening: the folder may have changed
        sendActivities();
    } else if (type == "activityLoad" || type == "activitySave" || type == "activityRename" || type == "activityDelete") {
        const auto name = m["name"].toString();
        const auto err = type == "activityLoad" ? proc_.loadActivity(name)
                       : type == "activitySave" ? proc_.saveActivity(name)
                       : type == "activityRename" ? proc_.renameActivity(name, m["to"].toString())
                       : proc_.deleteActivity(name);
        if (err.isNotEmpty()) say(err, true);
        else if (type == "activitySave") say("Saved to your activities as \"" + ActivityFiles::cleanName(name) + "\".");
        else if (type == "activityRename") say("Renamed to \"" + ActivityFiles::cleanName(m["to"].toString()) + "\".");
        else if (type == "activityDelete") say("Deleted \"" + name + "\" (it's in the trash). It plays on until you choose another.");
        sendActivities();
        sendRace();
    } else if (type == "activityReveal") {   // show the activity's file (or the folder) in the Finder
        const auto f = ActivityFiles::fileFor(m["name"].toString());
        if (f.existsAsFile()) f.revealToUser();
        else { ActivityFiles::folder().createDirectory(); ActivityFiles::folder().revealToUser(); }
    } else if (type == "pasteLink" || type == "applyLink") {   // the clipboard, or text from the Share box
        const auto err = proc_.applyLink(type == "applyLink" ? m["text"].toString() : juce::SystemClipboard::getTextFromClipboard());
        say(err.isEmpty() ? juce::String("Loaded the patch from the link.") : err, err.isNotEmpty());
        tick();   // send the new patch (and race) now
    } else if (type == "macro") {   // a macro knob turned in the window
        const int i = int(m["i"]);
        if (i >= 0 && i < Macros::kCount) {
            auto* param = proc_.state().getParameter(Macros::paramId(i));
            if (!macroGesture_[size_t(i)]) { param->beginChangeGesture(); macroGesture_[size_t(i)] = true; }
            param->setValueNotifyingHost(juce::jlimit(0.0f, 1.0f, float(double(m["value"]))));
            macroTouched_[size_t(i)] = juce::Time::getMillisecondCounter();
        }
    } else if (type == "macroSet") {   // a preset (or Undo) sets what every macro drives, and where each sits
        try { proc_.macros().fromJson(Json::parse(m["map"].toString().toStdString())); } catch (const std::exception&) {}
        std::array<juce::String, Macros::kCount> names;
        if (const auto* n = m["names"].getArray())
            for (int i = 0; i < Macros::kCount && i < n->size(); ++i) names[size_t(i)] = (*n)[i].toString();
        proc_.macros().setNames(names);
        if (const auto* v = m["values"].getArray())
            for (int i = 0; i < Macros::kCount && i < v->size(); ++i) {
                auto* param = proc_.state().getParameter(Macros::paramId(i));
                param->beginChangeGesture();
                param->setValueNotifyingHost(juce::jlimit(0.0f, 1.0f, float(double((*v)[i]))));
                param->endChangeGesture();
            }
    } else if (type == "presetSave") {   // one of your presets, saved (or saved over) as a file
        try {
            const auto err = PresetFiles::save(m["name"].toString(), Json::parse(m["preset"].toString().toStdString()));
            if (err.isNotEmpty()) say(err, true);
        } catch (const std::exception&) { say("Couldn't save that preset.", true); }
    } else if (type == "presetDelete") {
        PresetFiles::remove(m["name"].toString());
    } else if (type == "presetImport") {   // a preset file dropped on the window
        juce::String name;
        Json preset;
        const auto err = PresetFiles::import(m["text"].toString(), m["name"].toString(), name, preset);
        if (err.isNotEmpty()) say(err, true);
        else emit_(object({{"type", "presetImported"}, {"name", name}, {"preset", juce::String(preset.dump())}}));
    } else if (type == "presetReveal") {   // show the preset's file (or the folder) in the Finder
        const auto f = PresetFiles::fileFor(m["name"].toString());
        if (f.existsAsFile()) f.revealToUser();
        else { PresetFiles::folder().createDirectory(); PresetFiles::folder().revealToUser(); }
    } else if (type == "raceTrack") {   // a preset's own GPX activity
        try {
            if (!proc_.loadTrack(Json::parse(m["track"].toString().toStdString()), m["label"].toString().toStdString(), double(m["km"])))
                say("That preset's activity couldn't be read.", true);
        } catch (const std::exception&) { say("That preset's activity couldn't be read.", true); }
        tick();
    } else if (type == "macroAmt") {   // assign mode: how far macro i moves a knob (0 removes it)
        proc_.macros().setAmount(int(m["i"]), m["id"].toString(), float(double(m["amt"])));
    } else if (type == "copy") {
        juce::SystemClipboard::copyTextToClipboard(m["text"].toString());
    } else if (type == "store") {
        const auto f = storageFile();
        storeValue(m["key"].toString(), m["value"].toString());
        if (!f.existsAsFile()) say("Couldn't save to " + f.getFullPathName(), true);
    } else if (type == "ready") {
        // The page has (re)loaded: give it everything.
        known_ = currentPatch(proc_.state());
        emit_(object({{"type", "patch"}, {"json", juce::String(known_)}}));
        sendActivities();
        sendRace();
        // What macros can drive: every continuous knob, with its range and curve (so the window
        // can draw a macro's reach on it), and what each macro drives now.
        juce::DynamicObject::Ptr info = new juce::DynamicObject();
        for (const auto& d : ParamTable::get().defs())
            if (d.kind == ParamDef::Kind::Float)
                info->setProperty(d.id, juce::Array<juce::var>{d.min, d.max, int(d.curve)});
        emit_(object({{"type", "macroInfo"}, {"targets", juce::var(info.get())}}));
        macrosShown_ = ~0u;
        const auto err = proc_.lastError();
        errorShown_ = err;
        if (err.isNotEmpty()) say(err, true);
    }
}

// The output's spectrum as 96 bands from 20 Hz to 20 kHz (log-spaced, band b starts at
// 20 x 1000^(b/96) Hz), each 0..255 for -84..0 dB (0 dB: a full-scale sine).
juce::var UiBridge::spectrum() {
    scope_.resize(kFft);
    proc_.readScope(scope_.data(), kFft);
    std::vector<double> re(kFft), im(kFft, 0.0);
    for (int i = 0; i < kFft; ++i) re[size_t(i)] = scope_[size_t(i)] * (0.5 - 0.5 * std::cos(2 * kPi * i / (kFft - 1)));
    fft(re, im);
    const double sr = proc_.getSampleRate() > 0 ? proc_.getSampleRate() : 48000, binHz = sr / kFft, ref = kFft / 4.0;
    juce::Array<juce::var> bands;
    for (int b = 0; b < kBands; ++b) {
        const double f0 = 20 * std::pow(1000.0, double(b) / kBands), f1 = 20 * std::pow(1000.0, double(b + 1) / kBands);
        int k0 = int(f0 / binHz), k1 = std::max(k0, int(f1 / binHz));
        k1 = std::min(k1, kFft / 2 - 1);
        double mag = 0;
        for (int k = k0; k <= k1; ++k) mag = std::max(mag, std::hypot(re[size_t(k)], im[size_t(k)]));
        const double db = 20 * std::log10(std::max(mag / ref, 1e-9));
        bands.add(juce::jlimit(0, 255, int(std::lround((db + 84) / 84 * 255))));
    }
    return bands;
}

juce::var UiBridge::macroValues(bool now) const {
    juce::Array<juce::var> v;
    for (int m = 0; m < Macros::kCount; ++m) v.add(now ? proc_.macroNow(m) : proc_.macros().value(m));
    return v;
}

juce::var UiBridge::macroMap() const {
    return object({{"type", "macroMap"}, {"map", juce::var(juce::String(proc_.macros().toJson().dump()))},
                   {"names", juce::var(juce::String(proc_.macros().namesJson().dump()))}});
}

void UiBridge::tick() {
    // What the engine is doing, for the map, displays and readout.
    const auto s = proc_.engineState();
    juce::Array<juce::var> lfos;
    for (size_t i = 0; i < 4; ++i) lfos.add(s.lfoShown[i] ? pair(s.lfoPhase[i], s.lfoValue[i]) : juce::var());
    juce::Array<juce::var> notes, vels;   // keys held from Ableton (or the window), to light up on the piano, and how hard
    for (int n = 0; n < 128; ++n) if (proc_.keyDown(n)) { notes.add(n); vels.add(std::round(proc_.keyVelocity(n) * 100) / 100); }
    const auto [pl, pr] = proc_.takePeaks();
    emit_(object({{"type", "state"}, {"pos", s.pos}, {"voices", s.voices}, {"cut", s.cut}, {"res", s.res}, {"posMod", s.posMod}, {"cutMod", s.cutMod}, {"resMod", s.resMod}, {"lfos", lfos},
                  {"env1", pair(s.env1Stage, s.env1Level)}, {"env2", pair(s.env2Stage, s.env2Level)}, {"env3", pair(s.env3Stage, s.env3Level)}, {"notes", notes}, {"vels", vels},
                  {"peak", pair(pl, pr)}, {"spec", spectrum()}, {"macros", macroValues(false)}, {"macrosNow", macroValues(true)}}));
    if (proc_.macros().version() != macrosShown_) {
        macrosShown_ = proc_.macros().version();
        emit_(macroMap());
    }

    // Parameters the host changed.
    const auto cur = currentPatch(proc_.state());
    if (cur != known_) {
        known_ = cur;
        emit_(object({{"type", "patch"}, {"json", juce::String(cur)}}));
    }
    if (proc_.raceVersion() != raceShown_) sendRace();
    const auto err = proc_.lastError();
    if (err != errorShown_) { errorShown_ = err; if (err.isNotEmpty()) say(err, true); }
    endGestures(false);
}

}  // namespace wr
