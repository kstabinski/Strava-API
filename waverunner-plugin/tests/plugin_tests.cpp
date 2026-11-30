// Tests of the plugin layer, run with the real processor (no host needed):
//   - every preset survives the trip through the host parameters
//   - playing through the processor sounds the same as the engine on its own, and MIDI lands
//     on the exact sample
//   - Grain changes rebuild the tables (in the background, and before rendering when offline)
//   - the state saved with a project brings back the patch and the race, including a GPX
//   - GPX files: watch extensions, namespaces, gaps, bad files
//   - share links to and from the website
#include <cmath>
#include <cstdio>
#include <cstring>
#include <map>

#if defined(__GNUC__)
#pragma GCC diagnostic ignored "-Wfloat-equal"   // the tests compare audio exactly on purpose
#endif

#include <juce_audio_processors/juce_audio_processors.h>

#include "Gpx.h"
#include "ActivityFiles.h"
#include "PresetFiles.h"
#include "UiBridge.h"
#include "WebEditor.h"
#include "ParamTable.h"
#include "PluginProcessor.h"
#include "core/Engine.h"

using namespace wr;

namespace {
int failures = 0, checks = 0;
#define CHECK(cond, ...)                                                   \
    do {                                                                   \
        ++checks;                                                          \
        if (!(cond)) { ++failures; std::printf("  FAIL %s:%d ", __FILE__, __LINE__); std::printf(__VA_ARGS__); std::printf("\n"); } \
    } while (0)

// Largest difference between two patches' numbers (after the JSON round trip), and the field.
double patchDiff(const Json& a, const Json& b, std::string path, std::string& where) {
    if (a.isNumber() || b.isNumber()) {
        return std::abs(a.asNumber() - b.asNumber()) / std::max(1.0, std::abs(b.asNumber()));
    }
    if (a.isString() || a.isBool()) { if (a.dump() != b.dump()) { where = path; return 1; } return 0; }
    double worst = 0;
    auto take = [&](double d, const std::string& at) { if (d > worst) { worst = d; where = at; } };
    std::string inner;
    if (a.isArray()) for (size_t i = 0; i < a.size(); ++i) { const double d = patchDiff(a[i], b[i], path + "[" + std::to_string(i) + "]", inner); take(d, inner.empty() ? path + "[" + std::to_string(i) + "]" : inner); inner.clear(); }
    if (a.isObject()) for (const auto& [k, v] : a.members()) { const double d = patchDiff(v, b[k], path + "." + k, inner); take(d, inner.empty() ? path + "." + k : inner); inner.clear(); }
    return worst;
}

std::unique_ptr<WaverunnerProcessor> makeProcessor(double sr = 48000, int block = 128) {
    auto p = std::make_unique<WaverunnerProcessor>();
    p->setPlayConfigDetails(0, 2, sr, block);
    p->prepareToPlay(sr, block);
    return p;
}

void setParam(WaverunnerProcessor& p, const char* id, float value) {
    auto* param = p.state().getParameter(id);
    param->setValueNotifyingHost(param->convertTo0to1(value));
}

bool waitForTables(WaverunnerProcessor& p, juce::AudioBuffer<float>& buf, juce::MidiBuffer& midi) {
    for (int i = 0; i < 300; ++i) {   // the builder runs in the background; keep the audio going
        p.processBlock(buf, midi);
        if (p.tablesReady()) return true;
        juce::Thread::sleep(10);
    }
    return false;
}

// A GPX file of a built-in race, the way a Garmin watch writes one.
juce::String garminGpx(const Track& t) {
    juce::String s;
    s << "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<gpx xmlns=\"http://www.topografix.com/GPX/1/1\" "
         "xmlns:gpxtpx=\"http://www.garmin.com/xmlschemas/TrackPointExtension/v1\" version=\"1.1\">\n"
      << "<metadata><name>Metadata name</name></metadata><trk><name>Morning Run</name><trkseg>\n";
    const juce::Time start(2025, 3, 5, 13, 0, 0, 0, false);
    for (size_t i = 0; i < t.lat.size(); ++i) {
        const auto when = start + juce::RelativeTime::seconds(t.secs[i] + 0.25);   // fractional seconds
        s << "<trkpt lat=\"" << juce::String(t.lat[i], 6) << "\" lon=\"" << juce::String(t.lng[i], 6) << "\">";
        if (i % 50 != 7) s << "<ele>" << juce::String(t.alt[i], 1) << "</ele>";   // a few gaps
        s << "<time>" << when.toISO8601(true) << "</time><extensions><gpxtpx:TrackPointExtension>"
          << "<gpxtpx:hr>" << juce::roundToInt(t.hr[i]) << "</gpxtpx:hr><gpxtpx:cad>" << (80 + int(i % 9)) << "</gpxtpx:cad>"
          << "</gpxtpx:TrackPointExtension>";
        if (!t.pwr.empty()) s << "<power>" << juce::roundToInt(t.pwr[i]) << "</power>";   // as Strava writes it
        s << "</extensions></trkpt>\n";
    }
    s << "</trkseg></trk></gpx>\n";
    return s;
}

std::vector<float> renderPhrase(WaverunnerProcessor& p, int blocks, int block) {
    juce::AudioBuffer<float> buf(2, block);
    std::vector<float> out;
    for (int b = 0; b < blocks; ++b) {
        juce::MidiBuffer midi;
        if (b == 0) { midi.addEvent(juce::MidiMessage::noteOn(1, 60, 0.8f), 0); midi.addEvent(juce::MidiMessage::noteOn(1, 67, 0.6f), 0); }
        if (b == 100) midi.addEvent(juce::MidiMessage::noteOn(1, 48, 0.5f), 0);
        if (b == 200) { midi.addEvent(juce::MidiMessage::noteOff(1, 60), 0); midi.addEvent(juce::MidiMessage::noteOff(1, 67), 0); }
        if (b == 260) midi.addEvent(juce::MidiMessage::noteOff(1, 48), 0);
        p.processBlock(buf, midi);
        out.insert(out.end(), buf.getReadPointer(0), buf.getReadPointer(0) + block);
        out.insert(out.end(), buf.getReadPointer(1), buf.getReadPointer(1) + block);
    }
    return out;
}
}  // namespace

int main() {
    std::setvbuf(stdout, nullptr, _IONBF, 0);
    juce::ScopedJuceInitialiser_GUI juce;
    // Loading a GPX saves it to your activities: here, a folder of the tests' own.
    const auto activityDir = juce::File::getSpecialLocation(juce::File::tempDirectory).getChildFile("wr-test-activities-" + juce::String(juce::Time::currentTimeMillis()));
    ActivityFiles::folderOverride() = activityDir;

    std::printf("Presets through the host parameters\n");
    {
        auto p = makeProcessor();
        for (int i = 0; i < int(p->presets().size()); ++i) {
            p->applyPreset(i);
            const Json want = Params::fromJson(p->presets()[size_t(i)].patch).toJson();
            const Json got = paramsFrom(p->state()).toJson();
            std::string where;
            const double d = patchDiff(got, want, "", where);
            CHECK(d < 1e-5, "%s: %s differs by %g", p->presets()[size_t(i)].name.toRawUTF8(), where.c_str(), d);
        }
        // Every patch field except BPM: the project's tempo sets that.
        CHECK(ParamTable::get().defs().size() == 195, "expected 195 patch parameters (134, 4 effect slots, Warp's 18, the new effects' 24, the effect settings' 15), got %zu", ParamTable::get().defs().size());
        CHECK(p->getParameters().size() == 199, "expected 199 host parameters (the patch's 134, 4 macros, 4 effect slots, Warp's 18, the new effects' 24, the effect settings' 15), got %d", p->getParameters().size());
        CHECK(p->getParameters()[138]->getName(30) == "Effect slot 1" && p->getParameters()[138]->getCurrentValueAsText() == "Distortion"
              && p->getParameters()[141]->getName(30) == "Effect slot 4" && p->getParameters()[141]->getCurrentValueAsText() == "Reverb"
              && p->getParameters()[138]->getNumSteps() == 10,
              "the effect slots come after the macros, where the effects order was, and offer the ten effects: %s", p->getParameters()[138]->getCurrentValueAsText().toRawUTF8());
        auto* comp = p->state().getParameter("compMix");
        CHECK(comp && comp->getParameterIndex() == 183 && p->state().getParameter("eqOn")->getParameterIndex() > p->state().getParameter("osc6WarpSrc")->getParameterIndex(),
              "the new effects' parameters come after Warp's (compMix at %d)", comp ? comp->getParameterIndex() : -1);
        CHECK(p->state().getParameter("distType")->getParameterIndex() == 184 && p->state().getParameter("compRatio")->getParameterIndex() == 198
              && p->state().getParameter("compRatio")->getCurrentValueAsText() == "4:1",
              "the effect settings come last, nothing before them moved (Ratio 4:1 at first)");
        CHECK(p->getParameters()[134]->getName(20) == "Macro 1" && p->getParameters()[137]->getName(20) == "Macro 4", "the macros come after the patch's parameters");
        // Warp came later: its parameters come after the macros and the effects order, so nothing before moved.
        auto* warp1 = p->state().getParameter("osc1Warp");
        CHECK(warp1 && warp1->getParameterIndex() > 141 && warp1->getNumSteps() == 8 && p->state().getParameter("osc6WarpSrc") && p->state().getParameter("osc3WarpAmt"),
              "the Warp parameters come last (osc1Warp at %d)", warp1 ? warp1->getParameterIndex() : -1);
        Params w = Params::init();
        w.osc[2].warp = Warp::Ring; w.osc[2].warpAmt = 0.4; w.osc[2].warpSrc = 6;
        const Params back = Params::fromJson(w.toJson(), Params::init());
        CHECK(back.osc[2].warp == Warp::Ring && std::abs(back.osc[2].warpAmt - 0.4) < 1e-12 && back.osc[2].warpSrc == 6 && back.osc[0].warpSrc == 1,
              "a warp survives the patch's JSON (and each oscillator's source starts at the next one along)");
        CHECK(p->state().getParameter("bpm") == nullptr && p->state().getParameter("hostTempo") == nullptr, "no BPM or tempo switch");
    }

    std::printf("Processor vs engine, and sample-accurate MIDI\n");
    {
        for (int preset : {0, 2, 7, 12}) {   // Init, Flower Juno (analog), Switchback Chords (Position and wave LFOs), Rubber Bass (legato)
            // Patch first, then prepareToPlay (which waits for the tables), then play straight away,
            // so the processor's engine starts from the same state as the one below.
            auto p = std::make_unique<WaverunnerProcessor>();
            p->applyPreset(preset);
            p->setPlayConfigDetails(0, 2, 48000, 128);
            p->prepareToPlay(48000, 128);
            CHECK(p->tablesReady(), "prepareToPlay didn't wait for the tables");
            p->reseedForTests(99);
            const auto viaPlugin = renderPhrase(*p, 320, 128);

            // The same thing straight into the engine, with the patch as the parameters hold it.
            Engine e(48000, 99);
            Params params = paramsFrom(p->state());
            p->macros().apply(params);   // a preset's macros may start partway up
            params.cap = 8;
            e.setParams(params);
            TableBuilder tb;
            const Track& race = p->builtInRaces().front();
            e.setTables(tb.build(race, race.id, float(params.grain)));
            const auto b = bodyCurves(race, 512);
            e.setCurves(std::make_shared<const Curves>(Curves{{b.hr.begin(), b.hr.end()}, {b.cad.begin(), b.cad.end()}, {b.pace.begin(), b.pace.end()},
                                                                   {b.pwr.begin(), b.pwr.end()}, {b.grade.begin(), b.grade.end()}, b.totalSecs}));
            std::vector<float> direct, L(128), R(128);
            for (int blk = 0; blk < 320; ++blk) {
                auto vel = [](float v) { return juce::MidiMessage::noteOn(1, 60, v).getFloatVelocity(); };   // MIDI's 7-bit velocity
                if (blk == 0) { e.noteOn(60, vel(0.8f)); e.noteOn(67, vel(0.6f)); }
                if (blk == 100) e.noteOn(48, vel(0.5f));
                if (blk == 200) { e.noteOff(60); e.noteOff(67); }
                if (blk == 260) e.noteOff(48);
                e.process(L.data(), R.data(), 128);
                direct.insert(direct.end(), L.begin(), L.end());
                direct.insert(direct.end(), R.begin(), R.end());
            }
            double worst = 0, peak = 0;
            for (size_t i = 0; i < direct.size(); ++i) { worst = std::max(worst, double(std::abs(direct[i] - viaPlugin[i]))); peak = std::max(peak, double(std::abs(direct[i]))); }
            CHECK(worst == 0 && peak > 0.05, "%s: max diff %g, peak %g", p->presets()[size_t(preset)].name.toRawUTF8(), worst, peak);
        }

        // A note 37 samples into a 512-sample block starts on sample 37.
        auto p = makeProcessor(48000, 512);
        juce::AudioBuffer<float> buf(2, 512);
        juce::MidiBuffer midi;
        CHECK(waitForTables(*p, buf, midi), "tables never arrived");
        setParam(*p, "env1A", 0.001f);
        p->processBlock(buf, midi);
        midi.addEvent(juce::MidiMessage::noteOn(1, 64, 1.0f), 37);
        p->processBlock(buf, midi);
        int firstSound = -1;
        for (int i = 0; i < 512 && firstSound < 0; ++i) if (buf.getSample(0, i) != 0 || buf.getSample(1, i) != 0) firstSound = i;
        CHECK(firstSound >= 37 && firstSound <= 40, "the note started at sample %d", firstSound);

        // Sustain pedal holds a released note; letting go of the pedal releases it.
        juce::MidiBuffer m2;
        m2.addEvent(juce::MidiMessage::controllerEvent(1, 64, 127), 0);
        m2.addEvent(juce::MidiMessage::noteOff(1, 64), 10);
        p->processBlock(buf, m2);
        for (int i = 0; i < 40; ++i) { juce::MidiBuffer e; p->processBlock(buf, e); }
        CHECK(p->engineState().voices == 1 && p->engineState().env1Stage < 4, "pedal didn't hold the note (stage %d)", p->engineState().env1Stage);
        juce::MidiBuffer m3;
        m3.addEvent(juce::MidiMessage::controllerEvent(1, 64, 0), 0);
        p->processBlock(buf, m3);
        CHECK(p->engineState().env1Stage == 4, "pedal up didn't release the note (stage %d)", p->engineState().env1Stage);
    }

    std::printf("Grain changes rebuild the tables\n");
    {
        auto p = makeProcessor();
        juce::AudioBuffer<float> buf(2, 128);
        juce::MidiBuffer midi;
        CHECK(waitForTables(*p, buf, midi), "first tables never arrived");
        setParam(*p, "grain", 0.2f);
        p->processBlock(buf, midi);
        CHECK(waitForTables(*p, buf, midi), "realtime: tables for Grain 20%% never arrived");
        // Offline (freeze, export): the block waits for the right tables.
        p->setNonRealtime(true);
        setParam(*p, "grain", 0.03f);
        p->processBlock(buf, midi);
        CHECK(p->tablesReady(), "offline: the block didn't wait for the new tables");
        // Hammer it: automating Grain while notes play must not crash or leak.
        p->setNonRealtime(false);
        juce::MidiBuffer on;
        on.addEvent(juce::MidiMessage::noteOn(1, 60, 1.0f), 0);
        p->processBlock(buf, on);
        for (int i = 0; i < 400; ++i) {
            setParam(*p, "grain", 0.01f + 0.39f * float((i * 37) % 100) / 100.0f);
            if (i % 50 == 0) p->selectRace(juce::String(p->builtInRaces()[size_t(i / 50 % 4)].id));
            p->processBlock(buf, midi);
            if (i % 4 == 0) juce::Thread::sleep(1);
        }
        bool finite = true;
        for (int i = 0; i < 128; ++i) finite = finite && std::isfinite(buf.getSample(0, i));
        CHECK(finite, "non-finite output while automating Grain");
    }

    std::printf("Every built-in route: races, rides and hikes\n");
    {
        auto p = makeProcessor();
        const auto& races = p->builtInRaces();
        CHECK(races.size() == 10, "%zu built-in activities, expected 10", races.size());
        juce::AudioBuffer<float> buf(2, 128);
        for (const auto& r : races) {
            p->selectRace(juce::String(r.id));
            juce::MidiBuffer midi;
            CHECK(waitForTables(*p, buf, midi), "%s: tables never arrived", r.id.c_str());
            CHECK(!r.hr.empty() && !r.secs.empty(), "%s: no heart rate or time", r.id.c_str());
            juce::MidiBuffer on;
            on.addEvent(juce::MidiMessage::noteOn(1, 57, 1.0f), 0);
            p->processBlock(buf, on);
            double peak = 0;
            for (int b = 0; b < 40; ++b) {
                p->processBlock(buf, midi);
                for (int i = 0; i < 128; ++i) peak = std::max(peak, double(std::abs(buf.getSample(0, i))));
            }
            CHECK(peak > 1e-3 && std::isfinite(peak), "%s: silent or not finite (peak %g)", r.id.c_str(), peak);
            juce::MidiBuffer off;
            off.addEvent(juce::MidiMessage::allNotesOff(1), 0);
            p->processBlock(buf, off);
        }
    }

    std::printf("GPX files\n");
    const Track cherry = makeProcessor()->builtInRaces().front();
    {
        const Track g = parseGpx(garminGpx(cherry));
        CHECK(g.lat.size() == cherry.lat.size(), "%zu points, expected %zu", g.lat.size(), cherry.lat.size());
        CHECK(g.label == "Morning Run", "name: %s", g.label.c_str());
        CHECK(!g.hr.empty() && std::abs(g.hr[10] - cherry.hr[10]) < 1e-9, "heart rate not read");
        CHECK(!g.cad.empty() && g.cad[3] == 83, "cadence not read");
        CHECK(!cherry.pwr.empty() && !g.pwr.empty() && std::abs(g.pwr[10] - cherry.pwr[10]) < 1e-9, "power not read");
        {
            const auto b = bodyCurves(g, 512);
            CHECK(b.pwr.size() == 512 && b.grade.size() == 512, "power and grade curves: %zu, %zu", b.pwr.size(), b.grade.size());
        }
        CHECK(!g.secs.empty() && std::abs(g.secs.back() - (cherry.secs.back() - cherry.secs.front())) < 1e-6, "time: %g vs %g", g.secs.empty() ? -1 : g.secs.back(), cherry.secs.back());
        CHECK(g.hasEle && std::abs(g.alt[7] - g.alt[6]) < 1e-9, "elevation gap not filled from the reading before");
        double worst = 0;
        for (size_t i = 0; i < g.lat.size(); ++i) worst = std::max(worst, std::abs(g.lat[i] - cherry.lat[i]) + std::abs(g.lng[i] - cherry.lng[i]));
        CHECK(worst < 1e-6, "positions differ by %g", worst);

        const Track route = parseGpx("<gpx><rte><name>Route</name><rtept lat=\"40.0\" lon=\"-75.0\"/><rtept lat=\"40.001\" lon=\"-75.0\"/>"
                                     "<rtept lat=\"40.002\" lon=\"-75.001\"/></rte></gpx>");
        CHECK(route.lat.size() == 3 && !route.hasEle && route.alt[0] == 0 && route.secs.empty() && route.label == "Route", "route points");
        for (const char* bad : {"not xml at all", "<gpx></gpx>", "<gpx><trk><trkseg><trkpt lat=\"x\" lon=\"y\"/></trkseg></trk></gpx>"}) {
            bool threw = false;
            try { parseGpx(bad); } catch (const std::exception&) { threw = true; }
            CHECK(threw, "accepted a bad file: %s", bad);
        }
        auto p = makeProcessor();
        CHECK(p->loadGpxText("<gpx><trk><trkseg><trkpt lat=\"40\" lon=\"-75\"/><trkpt lat=\"40.0001\" lon=\"-75\"/></trkseg></trk></gpx>", "tiny").contains("too short"),
              "a 10 m track should be refused");
        CHECK(p->raceKey().startsWith("race:"), "a refused GPX replaced the race");
    }

    std::printf("Presets set the macros\n");
    {
        auto a = makeProcessor();
        a->applyPreset(1);   // Tape Wobble: Wobble, Bloom, Grit, Space
        CHECK(a->macros().names()[0] == "Wobble" && a->macros().names()[3] == "Space" && a->macros().amount(0, "lfo1Amt") > 0.01f && a->macros().amount(1, "cutoff") > 0.05f,
              "a built-in preset names its macros and assigns them");
        a->applyPreset(0);   // Init: none
        CHECK(a->macros().toJson().dump() == "[[],[],[],[]]" && a->macros().names()[0].isEmpty(), "Init clears them");
    }

    std::printf("Your activities\n");
    {
        auto a = makeProcessor();
        CHECK(a->loadGpxText(garminGpx(cherry), "file").isEmpty(), "GPX didn't load");
        CHECK(a->raceSaved() == "Morning Run" && ActivityFiles::names().contains("Morning Run") && a->raceLabel() == "Morning Run",
              "a GPX loaded is saved to your activities, under its own name (%s)", a->raceSaved().toRawUTF8());
        CHECK(a->loadGpxText(garminGpx(cherry), "file").isEmpty() && ActivityFiles::names().size() == 1 && a->raceSaved() == "Morning Run",
              "loading it again doesn't save it twice (%d)", ActivityFiles::names().size());
        CHECK(a->renameActivity("Morning Run", "Blossom Tempo").isEmpty() && a->raceSaved() == "Blossom Tempo" && a->raceLabel() == "Blossom Tempo"
              && ActivityFiles::names().joinIntoString(",") == "Blossom Tempo", "renaming it renames its file, and the one playing: %s", ActivityFiles::names().joinIntoString(",").toRawUTF8());
        CHECK(a->renameActivity("Blossom Tempo", "blossom tempo").isEmpty() && a->raceSaved() == "blossom tempo", "even when only its capitals change (%s)", a->raceSaved().toRawUTF8());
        a->selectRace("eugene");
        CHECK(a->loadActivity("blossom tempo").isEmpty() && a->raceKey() == "gpx" && a->raceSaved() == "blossom tempo" && a->raceKm() > 15, "a saved one loads (%g km)", a->raceKm());
        // One a preset brings: not saved, until it is; then it's found by its track.
        const Json track = encodeTrack(*a->raceTrack());
        CHECK(a->deleteActivity("blossom tempo").isEmpty() && a->raceSaved().isEmpty() && a->raceKey() == "gpx" && ActivityFiles::names().isEmpty(),
              "deleting it leaves it playing, unsaved");
        CHECK(a->loadTrack(track, "Their run", 16.1) && a->raceSaved().isEmpty() && a->raceLabel() == "Their run", "a preset's activity plays, unsaved");
        CHECK(a->saveActivity("Their run").isEmpty() && a->raceSaved() == "Their run" && a->saveActivity("Their run").contains("already have"),
              "saving it adds it (and the same name twice is refused)");
        auto b = makeProcessor();
        CHECK(b->loadTrack(track, "Anything", 16.1) && b->raceSaved() == "Their run", "a track you've saved is known by its name, wherever it comes from");
        CHECK(a->saveActivity("Copy").contains("already") == false, "a second name for the same track is fine");
        a->selectRace("eugene");
        CHECK(a->saveActivity("Eugene").contains("built-in"), "a built-in activity can't be saved (it's always there)");
        CHECK(a->loadActivity("Nope").contains("no activity"), "a missing one says so");
        // A GPX put in the folder by hand is listed and loads.
        activityDir.getChildFile("Hand Placed.gpx").replaceWithText(garminGpx(cherry));
        CHECK(ActivityFiles::names().contains("Hand Placed") && a->loadActivity("Hand Placed").isEmpty() && a->raceSaved() == "Hand Placed", "a GPX put in the folder is listed and loads");
        CHECK(ActivityFiles::freeName("Their run") == "Their run 2", "a new name for a taken one: %s", ActivityFiles::freeName("Their run").toRawUTF8());
        // The window gets the list and the activity's saved name.
        std::vector<juce::var> sent;
        UiBridge bridge(*a, [&](const juce::var& m) { sent.push_back(m); }, [] {});
        auto msg = [](std::initializer_list<std::pair<const char*, juce::var>> f) { auto* o = new juce::DynamicObject(); for (auto& [k, v] : f) o->setProperty(k, v); return juce::var(o); };
        bridge.handle(msg({{"type", "activityRename"}, {"name", "Hand Placed"}, {"to", "By Hand"}}));
        bool listed = false, named = false;
        for (auto& m : sent) {
            if (m["type"].toString() == "activities") listed = m["list"].getArray() && m["list"].getArray()->contains("By Hand");
            if (m["type"].toString() == "race") named = m["saved"].toString() == "By Hand";
        }
        CHECK(listed && named && activityDir.getChildFile("By Hand.gpx").existsAsFile(), "renaming from the window renames the file and tells the window");
        activityDir.deleteRecursively();
    }

    std::printf("Saving and reopening a project\n");
    {
        auto a = makeProcessor();
        a->applyPreset(6);   // Dusty Keys
        setParam(*a, "cutoff", 777.0f);
        CHECK(a->loadGpxText(garminGpx(cherry), "file").isEmpty(), "GPX didn't load");
        juce::MemoryBlock saved;
        a->getStateInformation(saved);

        auto b = makeProcessor();
        b->setStateInformation(saved.getData(), int(saved.getSize()));
        std::string where;
        const double d = patchDiff(paramsFrom(b->state()).toJson(), paramsFrom(a->state()).toJson(), "", where);
        CHECK(d == 0, "patch differs after reopening: %s by %g", where.c_str(), d);
        CHECK(b->raceKey() == "gpx" && b->raceLabel() == "Morning Run", "race after reopening: %s %s", b->raceKey().toRawUTF8(), b->raceLabel().toRawUTF8());
        CHECK(std::abs(b->raceKm() - a->raceKm()) < 1e-9 && a->raceKm() > 15, "km: %g vs %g", b->raceKm(), a->raceKm());
        juce::MemoryBlock again;
        b->getStateInformation(again);
        CHECK(again == saved, "saving the reopened project gave different data");

        // Garbage and other plugins' data leave the sound alone.
        const juce::String before = juce::String(paramsFrom(b->state()).toJson().dump());
        for (const char* junk : {"", "{", "{\"plugin\":\"Other\",\"patch\":{\"master\":0}}", "\x01\x02\x03"})
            b->setStateInformation(junk, int(std::strlen(junk)));
        CHECK(juce::String(paramsFrom(b->state()).toJson().dump()) == before, "junk state changed the patch");

        // Grain runs to the whole run (100%), and a project saved when it stopped at 40% (state
        // version 1, its 0..1 position on the old range) reopens with the same Grain.
        setParam(*a, "grain", 1.0f);
        CHECK(std::abs(a->state().getParameter("grain")->convertFrom0to1(1.0f) - 1.0f) < 1e-6f && paramsFrom(a->state()).grain > 0.999,
              "Grain doesn't reach 100%%: %g", paramsFrom(a->state()).grain);
        Json old = Json::parse(saved.toString().toStdString());
        old.set("version", 1);
        const double oldNorm = std::log(0.12 / 0.01) / std::log(0.4 / 0.01);   // a Grain of 12% on the old range
        Json oldParams = old["params"];
        oldParams.set("grain", oldNorm);
        old.set("params", oldParams);
        Json oldPatch = old["patch"];   // (such a project's Grain comes from its patch)
        oldPatch.set("grain", 0.12);
        old.set("patch", oldPatch);
        const std::string oldText = old.dump();
        auto c = makeProcessor();
        c->setStateInformation(oldText.data(), int(oldText.size()));
        CHECK(std::abs(paramsFrom(c->state()).grain - 0.12) < 1e-4, "an old project's Grain reopened as %g, not 0.12", paramsFrom(c->state()).grain);
    }

    std::printf("Macros\n");
    {
        auto p = makeProcessor();
        juce::AudioBuffer<float> buf(2, 128);
        juce::MidiBuffer midi;
        auto block = [&] { buf.clear(); p->processBlock(buf, midi); };
        setParam(*p, "cutoff", 1000.0f);
        setParam(*p, "reverbMix", 0.9f);
        auto& m = p->macros();
        m.setAmount(0, "cutoff", 0.25f);
        m.setAmount(0, "reverbMix", 0.5f);    // pushed past the top: stops at 100%
        m.setAmount(1, "cutoff", -0.25f);
        m.setAmount(0, "osc1Oct", 0.5f);      // a stepped knob: not a target
        CHECK(m.amount(0, "osc1Oct") == 0 && !Macros::assignable("voices") && Macros::assignable("cutoff"), "only continuous knobs can be targets");
        block();
        CHECK(std::abs(p->playedParams().filter.cutoff - 1000) < 0.01, "macros at 0 change nothing: cutoff %g", p->playedParams().filter.cutoff);
        setParam(*p, "macro1", 1.0f);
        block();
        auto* cut = p->state().getParameter("cutoff");
        const double want = cut->convertFrom0to1(cut->convertTo0to1(1000.0f) + 0.25f);
        CHECK(std::abs(p->playedParams().filter.cutoff - want) < 0.5, "Macro 1 at 100%% moves cutoff a quarter of its travel: %g, want %g", p->playedParams().filter.cutoff, want);
        CHECK(std::abs(p->playedParams().fx.reverb.mix - 1.0) < 1e-6, "and reverb mix stops at the top: %g", p->playedParams().fx.reverb.mix);
        CHECK(std::abs(paramsFrom(p->state()).filter.cutoff - 1000) < 0.01, "the knob itself stays at 1 kHz (%g)", paramsFrom(p->state()).filter.cutoff);
        setParam(*p, "macro2", 1.0f);
        block();
        CHECK(std::abs(p->playedParams().filter.cutoff - 1000) < 0.5, "two macros add up (here, cancel): %g", p->playedParams().filter.cutoff);

        // Saved with the project, kept by presets, cleared by a project that has none.
        juce::MemoryBlock saved;
        p->getStateInformation(saved);
        auto q = makeProcessor();
        q->setStateInformation(saved.getData(), int(saved.getSize()));
        CHECK(q->macros().amount(0, "cutoff") == 0.25f && q->macros().amount(1, "cutoff") == -0.25f && q->macros().amount(0, "reverbMix") == 0.5f,
              "assignments reopen with the project");
        CHECK(std::abs(q->state().getParameter("macro2")->getValue() - 1.0f) < 1e-6f, "and so do the macros' values");
        q->applyPreset(3);   // Neon Swell: its own macros (Bend in, Bloom, Space)
        CHECK(juce::exactlyEqual(q->macros().amount(0, "cutoff"), 0.0f) && q->macros().names()[0] == "Bend in" && q->macros().amount(0, "env3Amt") < 0,
              "loading a built-in preset replaces the assignments with its own");
        Json old = Json::parse(saved.toString().toStdString());
        old.set("macros", Json());
        const std::string oldText = old.dump();
        q->setStateInformation(oldText.data(), int(oldText.size()));
        CHECK(q->macros().toJson().dump() == "[[],[],[],[]]", "a project without macros clears them: %s", q->macros().toJson().dump().c_str());
    }

    std::printf("Filter types\n");
    {
        auto p = makeProcessor();
        juce::AudioBuffer<float> buf(2, 512);
        for (int t = 0; t <= int(FilterType::Formant); ++t) {
            Params x = Params::init();
            x.filter.type = FilterType(t); x.filter.res = 0.9; x.filter.drive = 0.5; x.filter.keytrack = 1;
            writeParams(p->state(), x);
            juce::MidiBuffer on; on.addEvent(juce::MidiMessage::noteOn(1, 57, 0.9f), 0);
            juce::MidiBuffer none;
            double peak = 0; bool finite = true;
            for (int b = 0; b < 40; ++b) {
                buf.clear(); p->processBlock(buf, b ? none : on);
                for (int i = 0; i < 512; ++i) { const float v = buf.getSample(0, i); finite = finite && std::isfinite(v); peak = std::max(peak, double(std::abs(v))); }
            }
            juce::MidiBuffer off; off.addEvent(juce::MidiMessage::allNotesOff(1), 0);
            buf.clear(); p->processBlock(buf, off);
            for (int b = 0; b < 200; ++b) { buf.clear(); p->processBlock(buf, none); }
            CHECK(finite && peak > 0.02 && peak <= 1.0, "%s at full resonance plays (peak %.3f)", filterName(FilterType(t)), peak);
        }
    }

    std::printf("LFOs and the mod envelope on the macros\n");
    {
        auto p = makeProcessor();
        juce::AudioBuffer<float> buf(2, 128);
        juce::MidiBuffer none;
        setParam(*p, "cutoff", 1000.0f);
        p->macros().setAmount(0, "cutoff", 0.3f);
        setParam(*p, "lfo1Shape", 3.0f);    // square
        setParam(*p, "lfo1Rate", 4.0f);
        setParam(*p, "lfo1Dest", 7.0f);     // Macro 1
        setParam(*p, "lfo1Amt", 0.25f);    // ±25% of the macro's travel
        setParam(*p, "macro1", 0.5f);
        double lo = 1e9, hi = 0, mlo = 1, mhi = 0;
        for (int b = 0; b < 400; ++b) {
            buf.clear(); p->processBlock(buf, none);
            lo = std::min(lo, p->playedParams().filter.cutoff); hi = std::max(hi, p->playedParams().filter.cutoff);
            mlo = std::min(mlo, double(p->macroNow(0))); mhi = std::max(mhi, double(p->macroNow(0)));
        }
        auto* cut = p->state().getParameter("cutoff");
        const double top = cut->convertFrom0to1(cut->convertTo0to1(1000.0f) + 0.3f * 0.75f), bottom = cut->convertFrom0to1(cut->convertTo0to1(1000.0f) + 0.3f * 0.25f);
        CHECK(std::abs(mhi - 0.75) < 0.01 && std::abs(mlo - 0.25) < 0.01, "a square LFO at 25%% swings Macro 1 (at 50%%) from 25%% to 75%% (%.3f..%.3f)", mlo, mhi);
        CHECK(std::abs(hi - top) < 1 && std::abs(lo - bottom) < 1, "and through it Cutoff (%.0f..%.0f Hz, want %.0f..%.0f)", lo, hi, bottom, top);
        CHECK(std::abs(paramsFrom(p->state()).filter.cutoff - 1000) < 0.01 && std::abs(p->macros().value(0) - 0.5f) < 1e-6, "the knobs themselves don't move");
        CHECK(p->playedParams().lfo[0].dest == Dest::M1 && std::abs(p->playedParams().filter.res - paramsFrom(p->state()).filter.res) < 1e-9,
              "the engine leaves a macro target alone (nothing else is modulated)");
        // The mod envelope on Macro 2, through to Resonance.
        setParam(*p, "lfo1Dest", 0.0f);
        p->macros().setAmount(1, "res", 0.5f);
        setParam(*p, "env2Dest", 8.0f);     // Macro 2
        setParam(*p, "env2Amt", 1.0f);
        setParam(*p, "env2S", 1.0f);
        buf.clear(); p->processBlock(buf, none);
        CHECK(p->macroNow(1) < 0.01f, "the mod envelope is quiet before a note (%.3f)", p->macroNow(1));
        juce::MidiBuffer on; on.addEvent(juce::MidiMessage::noteOn(1, 60, 0.8f), 0);
        buf.clear(); p->processBlock(buf, on);
        for (int b = 0; b < 100; ++b) { buf.clear(); p->processBlock(buf, none); }
        CHECK(p->macroNow(1) > 0.95f && p->playedParams().filter.res > paramsFrom(p->state()).filter.res + 0.4, "a held note's envelope turns Macro 2 up (%.3f), and Resonance with it", p->macroNow(1));
        setParam(*p, "env3Dest", 9.0f);     // mod envelope 2 on Macro 3
        setParam(*p, "env3Amt", 0.5f);
        setParam(*p, "env3S", 1.0f);
        juce::MidiBuffer again; again.addEvent(juce::MidiMessage::noteOn(1, 64, 0.8f), 0);
        buf.clear(); p->processBlock(buf, again);
        for (int b = 0; b < 100; ++b) { buf.clear(); p->processBlock(buf, none); }
        CHECK(std::abs(p->macroNow(2) - 0.5f) < 0.02f, "mod envelope 2 turns Macro 3 by its amount (%.3f)", p->macroNow(2));
    }

    std::printf("The modulation in silence, for the pictures\n");
    {
        Engine e(48000, 3);
        Params x = Params::init();
        x.lfo[0].dest = Dest::Pos; x.lfo[0].amt = 0.3; x.lfo[0].rate = 2;
        x.lfo[1].dest = Dest::Cutoff; x.lfo[1].amt = 0.4; x.lfo[1].rate = 3; x.lfo[1].shape = Shape::Saw;
        e.setParams(x);
        std::vector<float> L(128), R(128);
        double posLo = 1, posHi = -1, cutLo = 1, cutHi = -1;
        for (int b = 0; b < 400; ++b) {
            e.process(L.data(), R.data(), 128);
            const auto& st = e.state();
            posLo = std::min(posLo, st.posMod); posHi = std::max(posHi, st.posMod);
            cutLo = std::min(cutLo, st.cutMod); cutHi = std::max(cutHi, st.cutMod);
            if (st.voices != 0) { CHECK(false, "no notes were played"); break; }
        }
        CHECK(posHi - posLo > 0.4 && cutHi - cutLo > 0.6 && std::abs(e.state().resMod) < 1e-12,
              "with no note, the engine reports the LFOs on Position (%.2f to %.2f) and Cutoff (%.2f to %.2f)", posLo, posHi, cutLo, cutHi);
    }

    std::printf("The effect slots\n");
    {
        // Straight into the engine with a fixed seed, so only the slots differ.
        TableBuilder tb;
        const auto owner = makeProcessor();
        const Track& race = owner->builtInRaces().front();
        const auto tables = tb.build(race, race.id, 0.05);
        auto render = [&](std::array<FxType, 4> slots) {
            Engine e(48000, 7);
            Params x = Params::init();
            x.cap = 8; x.fx.dist.on = true; x.fx.dist.drive = 0.9; x.fx.reverb.on = true; x.fx.reverb.mix = 0.6; x.fx.slots = slots;
            x.fx.phaser.on = true; x.fx.tape.on = true;
            e.setParams(x);
            e.setTables(tables);
            std::vector<float> out, L(128), R(128);
            for (int blk = 0; blk < 200; ++blk) {
                if (blk == 0) e.noteOn(60, 0.8);
                if (blk == 60) e.noteOff(60);
                e.process(L.data(), R.data(), 128);
                out.insert(out.end(), L.begin(), L.end());
            }
            return out;
        };
        using T = FxType;
        const auto a = render({{T::Dist, T::Chorus, T::Delay, T::Reverb}}), b = render({{T::Dist, T::Chorus, T::Delay, T::Reverb}});
        const auto c = render({{T::Reverb, T::Chorus, T::Delay, T::Dist}}), d = render({{T::Phaser, T::Tape, T::Delay, T::Reverb}});
        double same = 0, diff = 0, other = 0;
        for (size_t i = 0; i < a.size(); ++i) {
            same = std::max(same, double(std::abs(a[i] - b[i])));
            diff = std::max(diff, double(std::abs(a[i] - c[i])));
            other = std::max(other, double(std::abs(a[i] - d[i])));
        }
        CHECK(same == 0 && diff > 0.05, "reverb before distortion sounds different (by %.3f; the same slots repeat exactly)", diff);
        CHECK(other > 0.05, "a phaser and tape in place of distortion and chorus sound different (by %.3f)", other);
        Params j = Params::init();
        j.fx.slots = {{T::Comp, T::EQ, T::Crush, T::Flanger}};
        j.fx.crush.bits = 5.5; j.fx.eq.mid = -3;
        const Params back = Params::fromJson(j.toJson(), Params::init());
        CHECK(back.fx.slots == j.fx.slots && back.fx.crush.bits == 5.5 && back.fx.eq.mid == -3, "the slots and the new effects survive the patch's JSON");
        Json bad = j.toJson();
        Json fx = bad["fx"];
        Json wrong = Json::array();
        for (const char* k : {"eq", "nope", "dist", "reverb"}) wrong.push(Json(std::string(k)));
        fx.set("slots", wrong);
        bad.set("fx", fx);
        CHECK(Params::fromJson(bad, Params::init()).fx.slots == Params::init().fx.slots, "slots naming an unknown effect fall back to the default four");

        auto p = makeProcessor();
        UiBridge bridge(*p, [](const juce::var&) {}, [] {});
        auto msg = [](std::initializer_list<std::pair<const char*, juce::var>> f) { auto* o = new juce::DynamicObject(); for (auto& [k, v] : f) o->setProperty(k, v); return juce::var(o); };
        Params fromPage = paramsFrom(p->state());
        fromPage.fx.slots = {{T::Reverb, T::Tape, T::Chorus, T::Delay}};
        fromPage.fx.tape.on = true; fromPage.fx.tape.wow = 0.7;
        bridge.handle(msg({{"type", "params"}, {"json", juce::String(fromPage.toJson().dump())}}));
        CHECK(paramsFrom(p->state()).fx.slots == fromPage.fx.slots && p->state().getParameter("fxSlot2")->getCurrentValueAsText() == "Tape",
              "the window sets the slots (a drag, or a slot's menu) through the patch");
        juce::MemoryBlock saved;
        p->getStateInformation(saved);
        auto q = makeProcessor();
        q->setStateInformation(saved.getData(), int(saved.getSize()));
        CHECK(paramsFrom(q->state()).fx.slots == fromPage.fx.slots && std::abs(paramsFrom(q->state()).fx.tape.wow - 0.7) < 1e-4, "they reopen with the project");
        q->applyPreset(2);
        CHECK(paramsFrom(q->state()).fx.slots == Params::init().fx.slots, "and a preset brings its own (the default four, for one that doesn't name them)");

        // A project from before the slots: its "fxOrder" parameter (reverb first, choice 18 of 24,
        // 3 0 1 2) becomes the slots, and its LFO divisions come from the patch.
        Json old = Json::object();
        old.set("plugin", "Waverunner");
        old.set("version", 3);
        Params oldPatch = Params::init();
        oldPatch.lfo[1].sync = true; oldPatch.lfo[1].div = 11;   // 1/16T, the last of the 12 then
        old.set("patch", oldPatch.toJson());
        Json params = Json::object();
        params.set("fxOrder", 18.0 / 23);
        params.set("lfo2Div", 1.0);   // the end of the list then: 1/16T (now Activity follows it)
        old.set("params", params);
        const std::string text = old.dump();
        auto r = makeProcessor();
        r->setStateInformation(text.data(), int(text.size()));
        CHECK(paramsFrom(r->state()).fx.slots == (std::array<FxType, 4>{{T::Reverb, T::Dist, T::Chorus, T::Delay}}), "an old project's effects order becomes its slots");
        CHECK(paramsFrom(r->state()).lfo[1].div == 11, "and its LFO division is still 1/16T (%d)", paramsFrom(r->state()).lfo[1].div);
    }

    std::printf("Projects from before the lists grew\n");
    {
        // Version 2 saved the filter type and LFO target as 0..1 positions on shorter lists (6 filter
        // types, 7 targets): those come from the patch instead.
        auto a = makeProcessor();
        Params x = Params::init();
        x.filter.type = FilterType::HP12; x.lfo[2].dest = Dest::Pitch; x.env2.dest = Dest::Pan;
        writeParams(a->state(), x);
        juce::MemoryBlock saved;
        a->getStateInformation(saved);
        Json old = Json::parse(saved.toString().toStdString());
        old.set("version", 2);
        Json ps = old["params"];
        ps.set("filterType", 3.0 / 5); ps.set("lfo3Dest", 4.0 / 6); ps.set("env2Dest", 6.0 / 6);
        old.set("params", ps);
        const std::string text = old.dump();
        auto b = makeProcessor();
        b->setStateInformation(text.data(), int(text.size()));
        const Params got = paramsFrom(b->state());
        CHECK(got.filter.type == FilterType::HP12 && got.lfo[2].dest == Dest::Pitch && got.env2.dest == Dest::Pan,
              "an older project reopens with its filter type and targets (%s)", filterName(got.filter.type));
    }

    std::printf("Share links\n");
    {
        auto a = makeProcessor();
        a->applyPreset(4);   // Bounce Stabs
        a->selectRace("philly");
        const auto link = a->shareLink();
        CHECK(link.startsWith("https://kevinstabinski.com/waverunner.html#patch=") && link.endsWith("&activity=philly"), "link: %s", link.toRawUTF8());
        auto b = makeProcessor();
        CHECK(b->applyLink(link).isEmpty(), "link didn't apply");
        std::string where;
        const double ld = patchDiff(paramsFrom(b->state()).toJson(), paramsFrom(a->state()).toJson(), "", where);
        CHECK(ld < 1e-5, "patch from link differs at %s by %g", where.c_str(), ld);
        CHECK(b->raceKey() == "race:philly", "race from link: %s", b->raceKey().toRawUTF8());
        // A link made by the website (a partial patch: the rest comes from Init).
        const juce::String web = "https://kevinstabinski.com/waverunner.html#patch=eyJwb3MiOjAuOSwiZmlsdGVyIjp7InR5cGUiOiJsYWRkZXIifX0&run=eugene";
        CHECK(b->applyLink(web).isEmpty(), "website link didn't apply");
        const Params p = paramsFrom(b->state());
        CHECK(std::abs(p.pos - 0.9) < 1e-6 && p.filter.type == FilterType::Ladder && std::abs(p.filter.cutoff - 2400) < 1e-3, "website link values");
        CHECK(b->raceKey() == "race:eugene", "website link race");
        CHECK(b->applyLink("#patch=!!!").isNotEmpty() && b->applyLink("hello").isNotEmpty(), "bad links should be refused");
        CHECK(b->applyLink("{\"master\": 0.3, \"voices\": \"mono\"}").isEmpty() && paramsFrom(b->state()).voices == VoiceMode::Mono, "patch JSON paste");
    }

    std::printf("Interface bridge (the page's messages, without a web view)\n");
    {
        const auto tmp = juce::File::createTempFile(".json");
        UiBridge::storageOverride() = tmp;
        auto p = makeProcessor();
        std::vector<juce::var> sent;
        int gpxAsked = 0;
        UiBridge bridge(*p, [&](const juce::var& m) { sent.push_back(m); }, [&] { ++gpxAsked; });
        auto of = [&](const char* type) { std::vector<juce::var> out; for (auto& m : sent) if (m["type"].toString() == type) out.push_back(m); return out; };
        auto msg = [](std::initializer_list<std::pair<const char*, juce::var>> f) { auto* o = new juce::DynamicObject(); for (auto& [k, v] : f) o->setProperty(k, v); return juce::var(o); };

        // Count what the host would see: value changes and gestures per parameter.
        struct Counter : juce::AudioProcessorParameter::Listener {
            std::map<int, int> changes, begins, ends;
            void parameterValueChanged(int i, float) override { ++changes[i]; }
            void parameterGestureChanged(int i, bool starting) override { ++(starting ? begins : ends)[i]; }
        } counter;
        for (auto* q : p->getParameters()) q->addListener(&counter);

        // A stepped control left at an in-between position by automation (octave +1.4 means +1).
        p->state().getParameter("osc1Oct")->setValueNotifyingHost(0.73f);
        counter.changes.clear();
        bridge.handle(msg({{"type", "params"}, {"json", juce::String(paramsFrom(p->state()).toJson().dump())}}));
        CHECK(counter.changes.empty(), "the page sending back the plugin's own patch changes nothing (%zu did)", counter.changes.size());
        bridge.handle(msg({{"type", "ready"}}));
        CHECK(of("patch").size() == 1 && of("race").size() == 1, "ready: patch and race sent");
        CHECK(of("race")[0]["key"].toString() == "race:cherry-blossom", "ready: the current race");

        // The page turns the cutoff knob: only Cutoff changes, inside a gesture, and nothing comes back.
        Params fromPage = paramsFrom(p->state());
        fromPage.filter.cutoff = 900;
        sent.clear();
        bridge.handle(msg({{"type", "params"}, {"json", juce::String(fromPage.toJson().dump())}}));
        const int cutIdx = p->state().getParameter("cutoff")->getParameterIndex();
        CHECK(counter.changes.size() == 1 && counter.changes.count(cutIdx), "only Cutoff told the host it changed (%zu parameters did)", counter.changes.size());
        CHECK(counter.begins[cutIdx] == 1 && counter.ends[cutIdx] == 0, "Cutoff's gesture started");
        CHECK(std::abs(paramsFrom(p->state()).filter.cutoff - 900) < 0.01, "cutoff is 900");
        bridge.tick();
        CHECK(of("patch").empty(), "the page's own change isn't sent back to it");
        CHECK(of("state").size() == 1 && of("state")[0]["lfos"].size() == 4, "engine state sent each tick");
        juce::Thread::sleep(350);
        bridge.tick();
        CHECK(counter.ends[cutIdx] == 1, "Cutoff's gesture ended after the knob stopped");

        // The host automates resonance: the page is told.
        sent.clear();
        setParam(*p, "res", 0.6f);
        bridge.tick();
        CHECK(of("patch").size() == 1 && std::abs(Json::parse(of("patch")[0]["json"].toString().toStdString())["filter"]["res"].asNumber() - 0.6) < 1e-6,
              "automation reaches the page");
        bridge.tick();
        CHECK(of("patch").size() == 1, "and only once");

        // Keys on the page play the synth.
        juce::AudioBuffer<float> buf(2, 128);
        juce::MidiBuffer none;
        bridge.handle(msg({{"type", "noteOn"}, {"note", 64}, {"vel", 0.9}}));
        p->processBlock(buf, none);
        CHECK(p->engineState().voices == 1, "a key on the page plays a note");
        bridge.handle(msg({{"type", "allOff"}}));
        p->processBlock(buf, none);
        CHECK(p->engineState().env1Stage == 4, "all notes off releases it");

        // Notes from Ableton light up the piano: held keys go to the page with the engine state.
        juce::MidiBuffer chord;
        for (int note : {48, 60, 67}) chord.addEvent(juce::MidiMessage::noteOn(1, note, 0.7f), 5);
        p->processBlock(buf, chord);
        sent.clear();
        bridge.tick();
        auto held = [&] { std::vector<int> v; for (auto& n : *of("state").back()["notes"].getArray()) v.push_back(int(n)); return v; };
        CHECK((held() == std::vector<int>{48, 60, 67}), "held notes sent to the page");
        CHECK(std::abs(double(of("state").back()["vels"][1]) - 0.7) < 0.01, "with how hard each was played (%g)", double(of("state").back()["vels"][1]));
        juce::MidiBuffer pedal;
        pedal.addEvent(juce::MidiMessage::controllerEvent(1, 64, 127), 0);
        pedal.addEvent(juce::MidiMessage::noteOff(1, 48), 1);
        pedal.addEvent(juce::MidiMessage::noteOff(1, 60), 2);
        p->processBlock(buf, pedal);
        sent.clear();
        bridge.tick();
        CHECK((held() == std::vector<int>{48, 60, 67}), "notes held by the sustain pedal stay lit");
        juce::MidiBuffer up;
        up.addEvent(juce::MidiMessage::controllerEvent(1, 64, 0), 0);
        up.addEvent(juce::MidiMessage::noteOff(1, 67), 1);
        p->processBlock(buf, up);
        sent.clear();
        bridge.tick();
        CHECK(held().empty(), "and go out when released"); 

        // The meter and spectrogram: a pure 440 Hz sine (the sub oscillator alone) peaks in its band.
        {
            Params sine = Params::init();
            for (auto& o : sine.osc) o.on = false;
            sine.sub.level = 1; sine.sub.oct = -1; sine.filter.type = FilterType::Off; sine.env1.a = 0.001;
            writeParams(p->state(), sine);
            juce::MidiBuffer a5;
            a5.addEvent(juce::MidiMessage::noteOn(1, 81, 1.0f), 0);   // A5, so the sub plays A4 = 440 Hz
            p->processBlock(buf, a5);
            for (int i = 0; i < 40; ++i) p->processBlock(buf, none);
            sent.clear();
            bridge.tick();
            const auto st = of("state").back();
            int best = 0;
            for (int b = 0; b < st["spec"].size(); ++b) if (int(st["spec"][b]) > int(st["spec"][best])) best = b;
            const double center = 20 * std::pow(1000.0, (best + 0.5) / 96);
            CHECK(st["spec"].size() == 96 && center > 410 && center < 470 && int(st["spec"][best]) > 200, "a 440 Hz sine peaks at %.0f Hz (band %d, level %d)", center, best, int(st["spec"][best]));
            CHECK(double(st["peak"][0]) > 0.3 && double(st["peak"][1]) > 0.3, "the meter sees the level (%.2f, %.2f)", double(st["peak"][0]), double(st["peak"][1]));
            juce::MidiBuffer off; off.addEvent(juce::MidiMessage::allNotesOff(1), 0);
            p->processBlock(buf, off);
            for (int i = 0; i < 400; ++i) p->processBlock(buf, none);
            sent.clear();
            bridge.tick(); bridge.tick();
            int loud = 0;
            for (auto& v : *of("state").back()["spec"].getArray()) loud = std::max(loud, int(v));
            CHECK(loud < 20 && double(of("state").back()["peak"][0]) < 1e-3, "silence shows nothing (loudest band %d)", loud);
            writeParams(p->state(), Params::init());
        }

        // Macros from the window: turning one is a host gesture; assigning one comes back as the map.
        sent.clear();
        bridge.handle(msg({{"type", "ready"}}));
        CHECK(of("macroInfo").size() == 1 && of("macroInfo")[0]["targets"].hasProperty("cutoff") && !of("macroInfo")[0]["targets"].hasProperty("osc1Oct")
              && of("macroInfo")[0]["targets"].getDynamicObject()->getProperties().size() == 103 && of("macroInfo")[0]["targets"].hasProperty("osc1WarpAmt"),
              "ready: the 103 knobs a macro can drive (as tests/ui/macro_targets.js lists them), Warp's amount among them");
        const int m3 = p->state().getParameter("macro3")->getParameterIndex();
        counter.changes.clear(); counter.begins.clear();
        bridge.handle(msg({{"type", "macro"}, {"i", 2}, {"value", 0.6}}));
        CHECK(std::abs(p->state().getParameter("macro3")->getValue() - 0.6f) < 1e-6f && counter.begins[m3] == 1 && counter.changes.size() == 1,
              "turning Macro 3 in the window moves that one host parameter, in a gesture");
        bridge.handle(msg({{"type", "macroAmt"}, {"i", 2}, {"id", "res"}, {"amt", -0.4}}));
        sent.clear();
        bridge.tick();
        CHECK(std::abs(p->macros().amount(2, "res") + 0.4f) < 1e-6f && of("macroMap").size() == 1
              && of("macroMap")[0]["map"].toString().contains("\"res\""), "assigning Resonance to Macro 3 comes back in the map");
        CHECK(of("state").size() == 1 && std::abs(double(of("state")[0]["macros"][2]) - 0.6) < 1e-6, "the state carries the macros' values");
        sent.clear();
        bridge.tick();
        CHECK(of("macroMap").empty(), "the map is only sent when it changes");
        bridge.handle(msg({{"type", "macroAmt"}, {"i", 2}, {"id", "res"}, {"amt", 0}}));
        p->state().getParameter("macro3")->setValueNotifyingHost(0);

        // A preset sets every macro at once: what each drives (replacing what was there) and where it sits.
        bridge.handle(msg({{"type", "macroAmt"}, {"i", 3}, {"id", "glide"}, {"amt", 0.5}}));
        counter.changes.clear(); counter.begins.clear();
        bridge.handle(msg({{"type", "macroSet"}, {"map", R"([[{"id":"cutoff","amt":0.3},{"id":"reverbMix","amt":0.2}],[],[{"id":"osc1Detune","amt":-0.25}],[]])"},
                           {"values", juce::Array<juce::var>{0.4, 0.0, 0.75, 0.0}}, {"names", juce::Array<juce::var>{"Bloom", "", "  Wobble  ", ""}}}));
        sent.clear();
        bridge.tick();
        CHECK(p->macros().names()[0] == "Bloom" && p->macros().names()[2] == "Wobble" && p->macros().names()[1].isEmpty()
              && of("macroMap").size() == 1 && of("macroMap")[0]["names"].toString() == R"(["Bloom","","Wobble",""])", "and names them, in the map sent back");
        {
            juce::MemoryBlock saved;
            p->getStateInformation(saved);
            p->macros().setNames({});
            p->setStateInformation(saved.getData(), int(saved.getSize()));
            CHECK(p->macros().names()[0] == "Bloom", "the macros' names are saved with the project");
            p->setUiScale(1.25);
            juce::MemoryBlock withSize;
            p->getStateInformation(withSize);
            p->setUiScale(0);
            p->setStateInformation(withSize.getData(), int(withSize.getSize()));
            CHECK(std::abs(p->uiScale() - 1.25) < 1e-9, "the window's size is saved with the project: %g", p->uiScale());
        }
        CHECK(std::abs(p->macros().amount(0, "cutoff") - 0.3f) < 1e-6f && std::abs(p->macros().amount(2, "osc1Detune") + 0.25f) < 1e-6f
              && juce::exactlyEqual(p->macros().amount(3, "glide"), 0.0f) && of("macroMap").size() == 1,
              "a preset's macros replace the old assignments, and the map goes back to the window");
        CHECK(std::abs(p->state().getParameter("macro1")->getValue() - 0.4f) < 1e-6f && std::abs(p->state().getParameter("macro3")->getValue() - 0.75f) < 1e-6f
              && counter.begins[p->state().getParameter("macro1")->getParameterIndex()] == 1,
              "and sets the macros' values as host gestures");
        bridge.handle(msg({{"type", "macroSet"}, {"map", "[[],[],[],[]]"}, {"values", juce::Array<juce::var>{0.0, 0.0, 0.0, 0.0}}}));
        CHECK(p->macros().toJson().dump() == "[[],[],[],[]]" && juce::exactlyEqual(p->state().getParameter("macro3")->getValue(), 0.0f), "a preset without macros clears them");

        // Races and GPX.
        sent.clear();
        bridge.handle(msg({{"type", "race"}, {"id", "philly"}}));
        bridge.tick();
        CHECK(of("race").size() == 1 && of("race")[0]["key"].toString() == "race:philly", "choosing a race");
        bridge.handle(msg({{"type", "chooseGpx"}}));
        CHECK(gpxAsked == 1, "Load GPX opens a file chooser");
        sent.clear();
        bridge.handle(msg({{"type", "gpxText"}, {"name", "run"}, {"text", garminGpx(cherry)}}));
        bridge.tick();
        CHECK(of("race").size() == 1 && of("race")[0]["key"].toString() == "gpx" && of("race")[0]["track"].toString().length() > 1000, "a dropped GPX goes back to the page with its track");
        bridge.handle(msg({{"type", "gpxText"}, {"name", "bad"}, {"text", "nope"}}));
        CHECK(!of("status").empty() && bool(of("status").back()["error"]), "a bad GPX shows an error");

        // A link typed or pasted into the Share box.
        bridge.handle(msg({{"type", "applyLink"}, {"text", "https://kevinstabinski.com/waverunner.html#patch=eyJwb3MiOjAuOSwiZmlsdGVyIjp7InR5cGUiOiJsYWRkZXIifX0&run=eugene"}}));
        CHECK(std::abs(paramsFrom(p->state()).pos - 0.9) < 1e-6 && paramsFrom(p->state()).filter.type == FilterType::Ladder && p->raceKey() == "race:eugene",
              "a link from the Share box loads its patch and race");
        sent.clear();
        bridge.handle(msg({{"type", "applyLink"}, {"text", "not a link"}}));
        CHECK(!of("status").empty() && bool(of("status").back()["error"]), "a bad link says so");

                // Saved presets go to a file shared by every copy of the plugin.
        bridge.handle(msg({{"type", "store"}, {"key", "waverunner-user-presets"}, {"value", "{\"A\":{}}"}}));
        CHECK(Json::parse(UiBridge::storageJson().toStdString())["waverunner-user-presets"].asString() == "{\"A\":{}}", "presets saved to the file");
        bridge.handle(msg({{"type", "params"}, {"json", "not json"}}));
        bridge.handle(msg({{"type", "nonsense"}}));
        CHECK(true, "junk messages are ignored");

        for (auto* q : p->getParameters()) q->removeListener(&counter);
        tmp.deleteFile();
        UiBridge::storageOverride() = juce::File();
    }

    std::printf("Your presets as files\n");
    {
        const auto dir = juce::File::getSpecialLocation(juce::File::tempDirectory).getChildFile("wr-presets-test");
        dir.deleteRecursively();
        PresetFiles::folderOverride() = dir;
        const auto store = juce::File::createTempFile(".json");
        UiBridge::storageOverride() = store;
        // Presets saved before they were files move into the folder, once, and leave the storage.
        store.replaceWithText(R"({"waverunner-user-presets":"{\"Old one\":{\"pos\":0.3,\"macros\":{\"names\":[\"Open\",\"\",\"\",\"\"]}}}","other":"kept"})");
        Json all = Json::parse(UiBridge::presetsJson().toStdString());
        const Json st = Json::parse(UiBridge::storageJson().toStdString());
        CHECK(all["Old one"]["patch"]["pos"].asNumber() == 0.3 && all["Old one"]["macros"]["names"][size_t(0)].asString() == "Open" && PresetFiles::fileFor("Old one").existsAsFile()
              && !st["waverunner-user-presets"].isString() && st["waverunner-user-presets-before-files"].isString() && st["other"].asString() == "kept",
              "old presets become files (macros kept), and leave the storage with a backup");
        // Saving, reading back, deleting.
        auto p = makeProcessor();
        std::vector<juce::var> sent;
        UiBridge bridge(*p, [&](const juce::var& m) { sent.push_back(m); }, [] {});
        auto msg = [](std::initializer_list<std::pair<const char*, juce::var>> f) { auto* o = new juce::DynamicObject(); for (auto& [k, v] : f) o->setProperty(k, v); return juce::var(o); };
        auto of = [&](const char* type) { std::vector<juce::var> out; for (auto& m : sent) if (m["type"].toString() == type) out.push_back(m); return out; };
        bridge.handle(msg({{"type", "presetSave"}, {"name", "Keys / 2"}, {"preset", R"({"patch":{"pos":0.5},"category":"Keys","activity":{"id":"hiei"}})"}}));
        all = PresetFiles::all();
        CHECK(all["Keys / 2"]["category"].asString() == "Keys" && all["Keys / 2"]["activity"]["id"].asString() == "hiei" && all["Keys / 2"]["format"].asString() == "waverunner-preset"
              && PresetFiles::fileFor("Keys / 2").getFileName().endsWith(".waverunner"), "a saved preset is a .waverunner file with its category and activity");
        bridge.handle(msg({{"type", "presetDelete"}, {"name", "Keys / 2"}}));
        CHECK(!PresetFiles::fileFor("Keys / 2").existsAsFile() && PresetFiles::all()["Keys / 2"].isNull(), "deleting takes its file away");
        // A dropped file: imported under its own name, numbered if a different preset has it.
        sent.clear();
        bridge.handle(msg({{"type", "presetImport"}, {"name", "whatever"}, {"text", R"({"name":"Old one","patch":{"pos":0.9}})"}}));
        CHECK(of("presetImported").size() == 1 && of("presetImported")[0]["name"].toString() == "Old one 2" && PresetFiles::fileFor("Old one 2").existsAsFile(),
              "a dropped preset with a taken name is numbered: %s", of("presetImported").empty() ? "" : of("presetImported")[0]["name"].toString().toRawUTF8());
        sent.clear();
        bridge.handle(msg({{"type", "presetImport"}, {"name", "x"}, {"text", R"({"name":"Old one 2","patch":{"pos":0.9}})"}}));
        CHECK(of("presetImported").size() == 1 && of("presetImported")[0]["name"].toString() == "Old one 2", "the same preset dropped again just loads");
        sent.clear();
        bridge.handle(msg({{"type", "presetImport"}, {"name", "x"}, {"text", "not a preset"}}));
        CHECK(of("presetImported").empty() && of("status").size() == 1 && bool(of("status")[0]["error"]), "a file that isn't a preset says so");
        // A preset's own GPX activity.
        const auto cherryTrack = [&] { auto q = makeProcessor(); q->loadGpxText(garminGpx(cherry), "Friend's run"); return encodeTrack(*q->raceTrack()).dump(); }();
        ActivityFiles::remove("Morning Run");   // (loading it saved it to your activities: this one's a friend's, not yours)
        bridge.handle(msg({{"type", "raceTrack"}, {"label", "Friend's run"}, {"km", 16.1}, {"track", juce::String(cherryTrack)}}));
        CHECK(p->raceKey() == "gpx" && p->raceLabel() == "Friend's run" && std::abs(p->raceKm() - 16.1) < 1e-9, "a preset's GPX activity loads");
        // Links carry the macros.
        auto q = makeProcessor();
        const std::string mac = R"({"map":[[{"id":"cutoff","amt":0.3}],[],[],[]],"values":[0.4,0,0,0],"names":["Open","","",""]})";
        const juce::String b64 = juce::Base64::toBase64(mac.data(), mac.size()).replace("+", "-").replace("/", "_").trimCharactersAtEnd("=");
        const juce::String link = "https://kevinstabinski.com/waverunner.html#patch=eyJwb3MiOjAuOX0&macros=" + b64;
        CHECK(q->applyLink(link).isEmpty() && std::abs(q->macros().amount(0, "cutoff") - 0.3f) < 1e-6f && q->macros().names()[0] == "Open"
              && std::abs(q->state().getParameter("macro1")->getValue() - 0.4f) < 1e-6f, "a link's macros are applied");
        PresetFiles::folderOverride() = juce::File();
        UiBridge::storageOverride() = juce::File();
        store.deleteFile();
        dir.deleteRecursively();
    }

    std::printf("Interface files\n");
    {
        for (const char* f : {"/", "/host.js", "/site/waverunner-synth-ui.js", "/site/synth-section.html", "/fonts/figtree.woff2", "/waverunner.json"}) {
            const auto r = WebEditor::resource(f);
            CHECK(r && r->data.size() > 100, "%s is in the plugin", f);
        }
        CHECK(WebEditor::resource("/index.html")->mimeType.contains("utf-8"), "text is served as UTF-8");
        CHECK(!WebEditor::resource("/../../etc/passwd") && !WebEditor::resource("/nothing.js"), "anything else is refused");
    }

    std::printf(failures ? "%d of %d checks failed\n" : "All %d checks passed\n", failures ? failures : checks, checks);
    return failures ? 1 : 0;
}
