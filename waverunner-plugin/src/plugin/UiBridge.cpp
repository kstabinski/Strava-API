#include "UiBridge.h"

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
    juce::var m = object({{"type", "race"}, {"key", key}, {"label", proc_.raceLabel()}, {"km", proc_.raceKm()}});
    if (key == "gpx")
        if (const auto t = proc_.raceTrack()) m.getDynamicObject()->setProperty("track", juce::String(encodeTrack(*t).dump()));
    return m;
}

void UiBridge::say(const juce::String& text, bool error) { emit_(object({{"type", "status"}, {"text", text}, {"error", error}})); }

void UiBridge::sendRace() {
    raceShown_ = proc_.raceVersion();
    emit_(raceMessage());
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
    for (size_t i = 0; i < defs.size(); ++i)
        if (inGesture_[i] && (all || now - touched_[i] > kGestureEndMs)) {
            proc_.state().getParameter(defs[i].id)->endChangeGesture();
            inGesture_[i] = false;
        }
}

void UiBridge::loadGpxFile(const juce::File& f) {
    const auto err = proc_.loadGpx(f);
    if (err.isNotEmpty()) say(err, true);
    else say("Loaded " + f.getFileName() + ". It's saved with your project.");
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
        else say("Loaded " + m["name"].toString() + ". It's saved with your project.");
    } else if (type == "pasteLink") {
        const auto err = proc_.applyLink(juce::SystemClipboard::getTextFromClipboard());
        say(err.isEmpty() ? juce::String("Loaded the patch from the link.") : err, err.isNotEmpty());
        tick();   // send the new patch (and race) now
    } else if (type == "copy") {
        juce::SystemClipboard::copyTextToClipboard(m["text"].toString());
    } else if (type == "store") {
        Json all = Json::parse(storageJson().toStdString());
        all.set(m["key"].toString().toStdString(), m["value"].toString().toStdString());
        const auto f = storageFile();
        f.getParentDirectory().createDirectory();
        if (!f.replaceWithText(juce::String(all.dump()))) say("Couldn't save to " + f.getFullPathName(), true);
    } else if (type == "ready") {
        // The page has (re)loaded: give it everything.
        known_ = currentPatch(proc_.state());
        emit_(object({{"type", "patch"}, {"json", juce::String(known_)}}));
        sendRace();
        const auto err = proc_.lastError();
        errorShown_ = err;
        if (err.isNotEmpty()) say(err, true);
    }
}

void UiBridge::tick() {
    // What the engine is doing, for the map, displays and readout.
    const auto s = proc_.engineState();
    juce::Array<juce::var> lfos;
    for (size_t i = 0; i < 4; ++i) lfos.add(s.lfoShown[i] ? pair(s.lfoPhase[i], s.lfoValue[i]) : juce::var());
    juce::Array<juce::var> notes;   // keys held from Ableton (or the window), to light up on the piano
    for (int n = 0; n < 128; ++n) if (proc_.keyDown(n)) notes.add(n);
    emit_(object({{"type", "state"}, {"pos", s.pos}, {"voices", s.voices}, {"cut", s.cut}, {"res", s.res}, {"lfos", lfos},
                  {"env1", pair(s.env1Stage, s.env1Level)}, {"env2", pair(s.env2Stage, s.env2Level)}, {"notes", notes}}));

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
