// Tests of the plugin layer, run with the real processor (no host needed):
//   - every factory preset survives the trip through the host parameters
//   - playing through the processor sounds the same as the engine on its own, and MIDI lands
//     on the exact sample
//   - Grain changes rebuild the tables (in the background, and before rendering when offline)
//   - the state saved with a project brings back the patch, the macros and the activity
//   - GPX files (watch extensions, namespaces, gaps, bad files) and your saved activities
//   - presets as files, and the interface bridge's messages
#include <cmath>
#include <memory>
#include <cstdio>
#include <cstring>
#include <map>

#if defined(__GNUC__)
#pragma GCC diagnostic ignored "-Wfloat-equal"   // the tests compare audio exactly on purpose
#endif

#include <juce_audio_processors/juce_audio_processors.h>

#include "ActivityFiles.h"
#include "Gpx.h"
#include "ParamTable.h"
#include "PluginProcessor.h"
#include "PresetFiles.h"
#include "UiBridge.h"
#include "WebEditor.h"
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

// A factory preset, by name.
void applyPreset(WaverunnerProcessor& p, const std::string& name) {
    for (const auto& f : p.factoryPresets())
        if (f["name"].asString() == name) { p.applyPreset(f); return; }
    std::printf("  (no factory preset called %s)\n", name.c_str());
}

double km(const WaverunnerProcessor& p) { const auto a = p.activity(); return a.track ? a.track->km : 0; }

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

// A GPX file of a built-in activity, the way a Garmin watch writes one.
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
    std::printf("Starting\n");
    // A crash says where it happened (on Windows, with the symbols CI builds in).
    juce::SystemStats::setApplicationCrashHandler([](void*) {
        std::printf("\nCRASHED. Stack:\n%s\n", juce::SystemStats::getStackBacktrace().toRawUTF8());
        std::fflush(stdout);
        std::_Exit(3);
    });
    juce::ScopedJuceInitialiser_GUI juce;
    std::printf("JUCE is up\n");
    // Loading a GPX saves it to your activities: here, a folder of the tests' own.
    const auto activityDir = juce::File::getSpecialLocation(juce::File::tempDirectory).getChildFile("wr-test-activities-" + juce::String(juce::Time::currentTimeMillis()));
    ActivityFiles::folderOverride() = activityDir;

    std::printf("Factory presets through the host parameters\n");
    {
        auto p = makeProcessor();
        const auto& factory = p->factoryPresets();
        CHECK(factory.size() == 21 && factory.front()["name"].asString() == "Init" && factory[1]["category"].asString() == "Keys",
              "21 factory presets, Init first, then by category (%zu)", factory.size());
        for (const auto& f : factory) {
            p->applyPreset(f);
            const Json want = Params::fromJson(f["patch"]).toJson();
            const Json got = paramsFrom(p->state()).toJson();
            std::string where;
            const double d = patchDiff(got, want, "", where);
            CHECK(d < 1e-5, "%s: %s differs by %g", f["name"].asString().c_str(), where.c_str(), d);
        }
        p->applyPreset(factory.front());   // back to Init for what follows
        // Every patch field except BPM (the project's tempo sets that), and the four macros first.
        CHECK(ParamTable::get().defs().size() == 200, "expected 200 patch parameters, got %zu", ParamTable::get().defs().size());
        CHECK(p->getParameters().size() == 204, "expected 204 host parameters (4 macros and the patch's 200), got %d", p->getParameters().size());
        CHECK(p->getParameters()[0]->getName(20) == "Macro 1" && p->getParameters()[3]->getName(20) == "Macro 4", "the macros come first");
        auto index = [&](const char* id) { auto* q = p->state().getParameter(id); return q ? q->getParameterIndex() : -1; };
        CHECK(index("osc1Warp") == index("osc1Width") + 1 && index("osc1WarpSrc") + 1 == index("osc2On"), "each oscillator's Warp is with its other parameters");
        CHECK(index("osc3WarpSrc") + 1 == index("osc6On") && index("osc6WarpSrc") + 1 == index("osc4On") && index("osc5WarpSrc") + 1 == index("sub")
              && p->state().getParameter("osc6On")->getName(30) == "Latitude on",
              "the oscillators are listed as the window shows them: Wander, Heading, Hills, Latitude, Longitude, Elevation");
        auto* slot1 = p->state().getParameter("fxSlot1");
        CHECK(slot1 && slot1->getCurrentValueAsText() == "Distortion" && slot1->getNumSteps() == 10 && p->state().getParameter("fxSlot4")->getCurrentValueAsText() == "Reverb"
              && index("fxSlot4") + 1 == index("distOn"), "the four effect slots, offering the ten effects, come before the effects");
        {
            juce::StringArray choices;
            for (int i = 0; i < 10; ++i) choices.add(slot1->getText(float(i) / 9, 30));
            const Params back = paramsFrom(p->state());
            CHECK(choices.joinIntoString(",") == "Bitcrush,Chorus,Compressor,Delay,Distortion,EQ,Flanger,Phaser,Reverb,Tape" && back.fx.slots == Params::init().fx.slots,
                  "the slots offer the effects alphabetically, and still read back as the patch's: %s", choices.joinIntoString(",").toRawUTF8());
        }
        CHECK(index("compRatio") == index("compOn") + 1 && p->state().getParameter("compRatio")->getCurrentValueAsText() == "4:1" && index("compMix") == 198,
              "each effect's settings are with it (the compressor last)");
        Params w = Params::init();
        w.osc[2].warp = Warp::Ring; w.osc[2].warpAmt = 0.4; w.osc[2].warpSrc = 6;
        w.osc[4].warp = Warp::FM; w.osc[4].warpAmt = 0.7; w.osc[4].warpSrc = 7;
        const Params back = Params::fromJson(w.toJson(), Params::init());
        CHECK(back.osc[2].warp == Warp::Ring && std::abs(back.osc[2].warpAmt - 0.4) < 1e-12 && back.osc[2].warpSrc == 6 && back.osc[0].warpSrc == 1
                  && back.osc[4].warp == Warp::FM && back.osc[4].warpSrc == 7,
              "a warp survives the patch's JSON, from the sub or the noise too (and each oscillator's source starts at the next one along)");
        if (auto* src = dynamic_cast<juce::AudioParameterChoice*>(p->state().getParameter("osc1WarpSrc")))
            CHECK(src->choices.joinIntoString(",") == "Wander,Heading,Hills,Longitude,Elevation,Latitude,Sub,Noise",
                  "Warp's sources: the oscillators, the sub, then the noise: %s", src->choices.joinIntoString(",").toRawUTF8());
        else CHECK(false, "osc1WarpSrc is a choice");
        CHECK(p->state().getParameter("bpm") == nullptr && p->state().getParameter("hostTempo") == nullptr, "no BPM or tempo switch");
    }

    std::printf("Processor vs engine, and sample-accurate MIDI\n");
    {
        // Analog, a wave LFO and Out & Back on Position, a long Grain and a comb filter; FM; legato with a
        // notch; noise, the formant filter and Stagger; Stagger with section metrics. (Not a preset with an
        // LFO on a macro: the engine alone below doesn't apply macros as they move.)
        for (const char* preset : {"Init", "Night Before", "Woodgrain", "IGOR", "Rain Delay", "Glowstick"}) {
            // Patch first, then prepareToPlay (which waits for the tables), then play straight away,
            // so the processor's engine starts from the same state as the one below.
            auto p = std::make_unique<WaverunnerProcessor>();
            applyPreset(*p, preset);
            p->setPlayConfigDetails(0, 2, 48000, 128);
            p->prepareToPlay(48000, 128);
            CHECK(p->tablesReady(), "prepareToPlay didn't wait for the tables");
            p->reseedForTests(99);
            const auto viaPlugin = renderPhrase(*p, 320, 128);

            // The same thing straight into the engine, with the patch as the parameters hold it.
            auto ePtr = std::make_unique<Engine>(48000, 99);   // (half a megabyte: too big for some stacks)
            Engine& e = *ePtr;
            Params params = paramsFrom(p->state());
            p->macros().apply(params);   // a preset's macros may start partway up
            params.cap = 8;
            e.setParams(params);
            TableBuilder tb;
            const Track& run = *p->activity().track;   // the preset's own
            e.setTables(tb.build(run, run.id, float(params.grain)));
            const auto b = bodyCurves(run, 512);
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
            CHECK(worst == 0 && peak > 0.05, "%s: max diff %g, peak %g", preset, worst, peak);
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
            if (i % 50 == 0) p->selectBuiltIn(juce::String(p->builtInActivities()[size_t(i / 50 % 4)].id));
            p->processBlock(buf, midi);
            if (i % 4 == 0) juce::Thread::sleep(1);
        }
        bool finite = true;
        for (int i = 0; i < 128; ++i) finite = finite && std::isfinite(buf.getSample(0, i));
        CHECK(finite, "non-finite output while automating Grain");
    }

    std::printf("Every built-in activity: races, rides and hikes\n");
    {
        auto p = makeProcessor();
        const auto& all = p->builtInActivities();
        CHECK(all.size() == 12, "%zu built-in activities, expected 12", all.size());
        juce::AudioBuffer<float> buf(2, 128);
        for (const auto& r : all) {
            p->selectBuiltIn(juce::String(r.id));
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
    const Track cherry = makeProcessor()->builtInActivities().front();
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
        CHECK(p->activity().builtIn.isNotEmpty(), "a refused GPX replaced the activity");
    }

    std::printf("Presets set the macros\n");
    {
        auto a = makeProcessor();
        applyPreset(*a, "Velvet Room");   // Tine, Hold, Space
        CHECK(a->macros().names()[0] == "Tine" && a->macros().names()[2] == "Space" && a->macros().amount(0, "osc3WarpAmt") > 0.01f && a->macros().amount(1, "env1D") > 0.05f,
              "a factory preset names its macros and assigns them");
        applyPreset(*a, "Init");   // none
        CHECK(a->macros().toJson().dump() == "[[],[],[],[]]" && a->macros().names()[0].isEmpty(), "Init clears them");
    }

    std::printf("Your activities\n");
    {
        auto a = makeProcessor();
        CHECK(a->loadGpxText(garminGpx(cherry), "file").isEmpty(), "GPX didn't load");
        CHECK(a->activity().saved == "Morning Run" && ActivityFiles::names().contains("Morning Run") && a->activity().label() == "Morning Run",
              "a GPX loaded is saved to your activities, under its own name (%s)", a->activity().saved.toRawUTF8());
        CHECK(a->loadGpxText(garminGpx(cherry), "file").isEmpty() && ActivityFiles::names().size() == 1 && a->activity().saved == "Morning Run",
              "loading it again doesn't save it twice (%d)", ActivityFiles::names().size());
        CHECK(a->renameActivity("Morning Run", "Blossom Tempo").isEmpty() && a->activity().saved == "Blossom Tempo" && a->activity().label() == "Blossom Tempo"
              && ActivityFiles::names().joinIntoString(",") == "Blossom Tempo", "renaming it renames its file, and the one playing: %s", ActivityFiles::names().joinIntoString(",").toRawUTF8());
        CHECK(a->renameActivity("Blossom Tempo", "blossom tempo").isEmpty() && a->activity().saved == "blossom tempo", "even when only its capitals change (%s)", a->activity().saved.toRawUTF8());
        a->selectBuiltIn("eugene");
        CHECK(a->loadActivity("blossom tempo").isEmpty() && a->activity().builtIn.isEmpty() && a->activity().saved == "blossom tempo" && km(*a) > 15, "a saved one loads (%g km)", km(*a));
        // One a preset brings: not saved, until it is; then it's found by its track.
        const Json track = encodeTrack(*a->activity().track);
        CHECK(a->deleteActivity("blossom tempo").isEmpty() && a->activity().saved.isEmpty() && a->activity().builtIn.isEmpty() && ActivityFiles::names().isEmpty(),
              "deleting it leaves it playing, unsaved");
        CHECK(a->loadTrack(track, "Their run", 16.1) && a->activity().saved.isEmpty() && a->activity().label() == "Their run", "a preset's activity plays, unsaved");
        CHECK(a->saveActivity("Their run").isEmpty() && a->activity().saved == "Their run" && a->saveActivity("Their run").contains("already have"),
              "saving it adds it (and the same name twice is refused)");
        auto b = makeProcessor();
        CHECK(b->loadTrack(track, "Anything", 16.1) && b->activity().saved == "Their run", "a track you've saved is known by its name, wherever it comes from");
        CHECK(a->saveActivity("Copy").contains("already") == false, "a second name for the same track is fine");
        a->selectBuiltIn("eugene");
        CHECK(a->saveActivity("Eugene").contains("built-in"), "a built-in activity can't be saved (it's always there)");
        CHECK(a->loadActivity("Nope").contains("no activity"), "a missing one says so");
        // A GPX put in the folder by hand is listed and loads.
        activityDir.getChildFile("Hand Placed.gpx").replaceWithText(garminGpx(cherry));
        CHECK(ActivityFiles::names().contains("Hand Placed") && a->loadActivity("Hand Placed").isEmpty() && a->activity().saved == "Hand Placed", "a GPX put in the folder is listed and loads");
        CHECK(ActivityFiles::freeName("Their run") == "Their run 2", "a new name for a taken one: %s", ActivityFiles::freeName("Their run").toRawUTF8());
        // The window gets the list and the activity's saved name.
        std::vector<juce::var> sent;
        UiBridge bridge(*a, [&](const juce::var& m) { sent.push_back(m); }, [] {});
        auto msg = [](std::initializer_list<std::pair<const char*, juce::var>> f) { auto* o = new juce::DynamicObject(); for (auto& [k, v] : f) o->setProperty(k, v); return juce::var(o); };
        bridge.handle(msg({{"type", "activityRename"}, {"name", "Hand Placed"}, {"to", "By Hand"}}));
        bool listed = false, named = false;
        for (auto& m : sent) {
            if (m["type"].toString() == "activities") listed = m["list"].getArray() && m["list"].getArray()->contains("By Hand");
            if (m["type"].toString() == "activity") named = m["saved"].toString() == "By Hand";
        }
        CHECK(listed && named && activityDir.getChildFile("By Hand.gpx").existsAsFile(), "renaming from the window renames the file and tells the window");
        activityDir.deleteRecursively();
    }

    std::printf("Saving and reopening a project\n");
    {
        auto a = makeProcessor();
        applyPreset(*a, "Tuscan Organ");
        setParam(*a, "cutoff", 777.0f);
        CHECK(a->loadGpxText(garminGpx(cherry), "file").isEmpty(), "GPX didn't load");
        juce::MemoryBlock saved;
        a->getStateInformation(saved);

        auto b = makeProcessor();
        b->setStateInformation(saved.getData(), int(saved.getSize()));
        std::string where;
        const double d = patchDiff(paramsFrom(b->state()).toJson(), paramsFrom(a->state()).toJson(), "", where);
        CHECK(d == 0, "patch differs after reopening: %s by %g", where.c_str(), d);
        CHECK(b->activity().builtIn.isEmpty() && b->activity().label() == "Morning Run", "activity after reopening: %s", b->activity().label().toRawUTF8());
        CHECK(std::abs(km(*b) - km(*a)) < 1e-9 && km(*a) > 15, "km: %g vs %g", km(*b), km(*a));
        juce::MemoryBlock again;
        b->getStateInformation(again);
        CHECK(again == saved, "saving the reopened project gave different data");

        // The preset the menu showed reopens with the project.
        a->setPresetShown("b:Tuscan Organ");
        juce::MemoryBlock withPreset;
        a->getStateInformation(withPreset);
        auto c = makeProcessor();
        c->setStateInformation(withPreset.getData(), int(withPreset.getSize()));
        CHECK(c->presetShown() == "b:Tuscan Organ", "the preset menu's choice reopens with the project: %s", c->presetShown().toRawUTF8());

        // Menus keep their choice when they gain choices: an LFO on Grade, Section heart rate.
        setParam(*a, "lfo1Shape", float(int(Shape::Grade)));
        setParam(*a, "lfo2Shape", float(int(Shape::SecHeartRate)));
        juce::MemoryBlock v2;
        a->getStateInformation(v2);
        auto d2 = makeProcessor();
        d2->setStateInformation(v2.getData(), int(v2.getSize()));
        CHECK(paramsFrom(d2->state()).lfo[0].shape == Shape::Grade && paramsFrom(d2->state()).lfo[1].shape == Shape::SecHeartRate, "LFO shapes reopen as saved");
        // A project saved by Waverunner 1.0 kept the host's 0..1, over a menu of 16 shapes.
        Json v1 = Json::parse(v2.toString().toStdString());
        v1.set("version", 1);
        Json old = Json::object();
        for (auto* q : a->getParameters())
            if (auto* rp = dynamic_cast<juce::RangedAudioParameter*>(q)) old.set(rp->paramID.toStdString(), double(rp->getValue()));
        old.set("lfo1Shape", 15.0 / 15);   // Grade, the last of 1.0's 16
        old.set("lfo2Shape", 11.0 / 15);   // Heart rate
        v1.set("params", old);
        const std::string v1Text = v1.dump();
        auto e1 = makeProcessor();
        e1->setStateInformation(v1Text.data(), int(v1Text.size()));
        CHECK(paramsFrom(e1->state()).lfo[0].shape == Shape::Grade && paramsFrom(e1->state()).lfo[1].shape == Shape::HeartRate,
              "a 1.0 project's LFO shapes reopen as they were (got %d, %d)", int(paramsFrom(e1->state()).lfo[0].shape), int(paramsFrom(e1->state()).lfo[1].shape));
        CHECK(std::abs(paramsFrom(e1->state()).filter.cutoff - 777) < 0.5, "and its knobs as they were: cutoff %g", paramsFrom(e1->state()).filter.cutoff);

        // Garbage and other plugins' data leave the sound alone.
        const juce::String before = juce::String(paramsFrom(b->state()).toJson().dump());
        for (const char* junk : {"", "{", "{\"plugin\":\"Other\",\"patch\":{\"master\":0}}", "\x01\x02\x03"})
            b->setStateInformation(junk, int(std::strlen(junk)));
        CHECK(juce::String(paramsFrom(b->state()).toJson().dump()) == before, "junk state changed the patch");

        // Grain runs to the whole run (100%).
        setParam(*a, "grain", 1.0f);
        CHECK(std::abs(a->state().getParameter("grain")->convertFrom0to1(1.0f) - 1.0f) < 1e-6f && paramsFrom(a->state()).grain > 0.999,
              "Grain doesn't reach 100%%: %g", paramsFrom(a->state()).grain);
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
        applyPreset(*q, "Velvet Room");   // its own macros (Tine, Hold, Space)
        CHECK(juce::exactlyEqual(q->macros().amount(0, "cutoff"), 0.0f) && q->macros().names()[0] == "Tine" && q->macros().amount(0, "osc3WarpAmt") > 0,
              "loading a factory preset replaces the assignments with its own");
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
        auto ePtr = std::make_unique<Engine>(48000, 3);   // (half a megabyte: too big for some stacks)
        Engine& e = *ePtr;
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
        const Track& run = owner->builtInActivities().front();
        const auto tables = tb.build(run, run.id, 0.05);
        auto render = [&](std::array<FxType, 4> slots) {
            auto ePtr = std::make_unique<Engine>(48000, 7);   // (half a megabyte: too big for some stacks)
            Engine& e = *ePtr;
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
        applyPreset(*q, "Init");
        CHECK(paramsFrom(q->state()).fx.slots == Params::init().fx.slots, "and a preset brings its own");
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
        CHECK(of("patch").size() == 1 && of("activity").size() == 1, "ready: patch and activity sent");
        CHECK(of("activity")[0]["id"].toString() == "cherry-blossom", "ready: the current activity");
        CHECK(of("about").size() == 1 && of("about")[0]["version"].toString() == JucePlugin_VersionString
              && of("about")[0]["os"].toString().isNotEmpty(), "ready: the version and the OS, for the explainer");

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

        // The meter: a full sine (the sub oscillator alone) shows, and silence doesn't.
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
            CHECK(double(st["peak"][0]) > 0.3 && double(st["peak"][1]) > 0.3, "the meter sees the level (%.2f, %.2f)", double(st["peak"][0]), double(st["peak"][1]));
            juce::MidiBuffer off; off.addEvent(juce::MidiMessage::allNotesOff(1), 0);
            p->processBlock(buf, off);
            for (int i = 0; i < 400; ++i) p->processBlock(buf, none);
            sent.clear();
            bridge.tick(); bridge.tick();
            CHECK(double(of("state").back()["peak"][0]) < 1e-3 && !of("state").back().hasProperty("spec"), "silence shows nothing");
            writeParams(p->state(), Params::init());
        }

        // Macros from the window: turning one is a host gesture; assigning one comes back as the map.
        sent.clear();
        bridge.handle(msg({{"type", "ready"}}));
        CHECK(of("macroInfo").size() == 1 && of("macroInfo")[0]["targets"].hasProperty("cutoff") && !of("macroInfo")[0]["targets"].hasProperty("osc1Oct")
              && of("macroInfo")[0]["targets"].getDynamicObject()->getProperties().size() == 104 && of("macroInfo")[0]["targets"].hasProperty("osc1WarpAmt") && of("macroInfo")[0]["targets"].hasProperty("pack"),
              "ready: the 104 knobs a macro can drive (as tests/ui/macro_targets.js lists them), Warp's amount and Pack among them");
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

        // Activities and GPX.
        sent.clear();
        bridge.handle(msg({{"type", "activity"}, {"id", "philly"}}));
        bridge.tick();
        CHECK(of("activity").size() == 1 && of("activity")[0]["id"].toString() == "philly", "choosing an activity");
        bridge.handle(msg({{"type", "chooseGpx"}}));
        CHECK(gpxAsked == 1, "Load GPX opens a file chooser");
        sent.clear();
        bridge.handle(msg({{"type", "gpxText"}, {"name", "run"}, {"text", garminGpx(cherry)}}));
        bridge.tick();
        CHECK(of("activity").size() == 1 && of("activity")[0]["id"].toString().isEmpty() && of("activity")[0]["track"].toString().length() > 1000,
              "a dropped GPX goes back to the page with its track");
        bridge.handle(msg({{"type", "gpxText"}, {"name", "bad"}, {"text", "nope"}}));
        CHECK(!of("status").empty() && bool(of("status").back()["error"]), "a bad GPX shows an error");

        // The window's settings go to a file shared by every copy of the plugin.
        bridge.handle(msg({{"type", "store"}, {"key", "activity-lock"}, {"value", "1"}}));
        CHECK(Json::parse(UiBridge::storageJson().toStdString())["activity-lock"].asString() == "1", "settings saved to the file");
        // The factory presets, for the page's menu.
        const Json factory = Json::parse(bridge.factoryJson().toStdString());
        CHECK(factory.size() == p->factoryPresets().size() && factory[size_t(0)]["name"].asString() == "Init", "the factory presets go to the page, in order");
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
        // Saving, reading back, deleting.
        auto p = makeProcessor();
        std::vector<juce::var> sent;
        UiBridge bridge(*p, [&](const juce::var& m) { sent.push_back(m); }, [] {});
        auto msg = [](std::initializer_list<std::pair<const char*, juce::var>> f) { auto* o = new juce::DynamicObject(); for (auto& [k, v] : f) o->setProperty(k, v); return juce::var(o); };
        auto of = [&](const char* type) { std::vector<juce::var> out; for (auto& m : sent) if (m["type"].toString() == type) out.push_back(m); return out; };
        bridge.handle(msg({{"type", "presetSave"}, {"name", "Keys / 2"}, {"preset", R"({"patch":{"pos":0.5},"category":"Keys","activity":{"id":"hiei"}})"}}));
        bridge.handle(msg({{"type", "presetSave"}, {"name", "Old one"}, {"preset", R"({"patch":{"pos":0.3},"macros":{"names":["Open","","",""]}})"}}));
        Json all = Json::parse(UiBridge::presetsJson().toStdString());
        CHECK(all["Old one"]["patch"]["pos"].asNumber() == 0.3 && all["Old one"]["macros"]["names"][size_t(0)].asString() == "Open", "the page gets your presets back, macros and all");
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
        const auto cherryTrack = [&] { auto q = makeProcessor(); q->loadGpxText(garminGpx(cherry), "Friend's run"); return encodeTrack(*q->activity().track).dump(); }();
        ActivityFiles::remove("Morning Run");   // (loading it saved it to your activities: this one's a friend's, not yours)
        bridge.handle(msg({{"type", "activityTrack"}, {"label", "Friend's run"}, {"km", 16.1}, {"track", juce::String(cherryTrack)}}));
        CHECK(p->activity().builtIn.isEmpty() && p->activity().label() == "Friend's run" && std::abs(km(*p) - 16.1) < 1e-9, "a preset's GPX activity loads");
        PresetFiles::folderOverride() = juce::File();
        UiBridge::storageOverride() = juce::File();
        store.deleteFile();
        dir.deleteRecursively();
    }

    std::printf("Interface files\n");
    {
        for (const char* f : {"/", "/host.js", "/base.css", "/waverunner-synth-ui.js", "/synth-section.html", "/fonts/figtree.woff2", "/waverunner.json"}) {
            const auto r = WebEditor::resource(f);
            CHECK(r && r->data.size() > 100, "%s is in the plugin", f);
        }
        CHECK(WebEditor::resource("/index.html")->mimeType.contains("utf-8"), "text is served as UTF-8");
        CHECK(!WebEditor::resource("/../../etc/passwd") && !WebEditor::resource("/nothing.js"), "anything else is refused");
    }

    std::printf(failures ? "%d of %d checks failed\n" : "All %d checks passed\n", failures ? failures : checks, checks);
    return failures ? 1 : 0;
}
