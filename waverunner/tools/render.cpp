// Plays a factory preset (or any patch) on one of the built-in activities into a stereo WAV file,
// with the C++ engine. Run it from waverunner/ (or point --data and --presets at the folders).
//
//   wr_render [--preset NAME | --patch FILE.json] [--run ID] [--grain G] [--pos P] [--phrase NAME]
//             [--bpm B] [--automation FILE.json] [--sr RATE] [--seconds S]
//             [--data DIR] [--presets DIR] out.wav
//   wr_render --list
//
// A preset plays on its own activity unless --run says otherwise. --patch is a patch as JSON (any
// part left out comes from Init). --automation is a list of
// [{"t": seconds, "patch": {...}}]: each patch replaces the playing one at its time (for a macro
// sweep, say, written out as patches with the macro's moves applied). The phrases:
//   chord  a chord, a lower note under it, then the releases and the tail (the default)
//   pad    two long chords, held, for slow LFOs
//   keys   a slow chord progression, played and released
//   bass   a one-bar bass line, repeated
//   lead   a slow melody, legato
//   pluck  an arpeggio in eighths
//   drone  one low note held throughout
//   soul   extended chords, a bar each: Fmaj9, Em7(11), Dm9, G13, with the bass an octave down
//   stabs  short chords on a swung sixteenth-note groove, Am9 and Dm9 a bar each (no bass)
#include <algorithm>
#include <cstdio>
#include <memory>
#include <filesystem>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#include "core/Engine.h"
#include "core/Json.h"
#include "core/Params.h"
#include "core/Tables.h"
#include "core/Track.h"

using namespace wr;

namespace {
std::string readText(const std::string& path) {
    std::ifstream f(path, std::ios::binary);
    if (!f) throw std::runtime_error("can't open " + path);
    std::stringstream ss;
    ss << f.rdbuf();
    return ss.str();
}

void writeWav(const std::string& path, const std::vector<float>& L, const std::vector<float>& R, int sr) {
    std::ofstream f(path, std::ios::binary);
    if (!f) throw std::runtime_error("can't write " + path);
    auto u32 = [&](uint32_t v) { f.write(reinterpret_cast<const char*>(&v), 4); };
    auto u16 = [&](uint16_t v) { f.write(reinterpret_cast<const char*>(&v), 2); };
    const uint32_t frames = uint32_t(L.size()), data = frames * 2 * 4;
    f.write("RIFF", 4); u32(4 + 26 + 12 + 8 + data); f.write("WAVE", 4);
    f.write("fmt ", 4); u32(18); u16(3); u16(2); u32(uint32_t(sr)); u32(uint32_t(sr) * 8); u16(8); u16(32); u16(0);
    f.write("fact", 4); u32(4); u32(frames);
    f.write("data", 4); u32(data);
    for (uint32_t i = 0; i < frames; ++i) { f.write(reinterpret_cast<const char*>(&L[i]), 4); f.write(reinterpret_cast<const char*>(&R[i]), 4); }
}
}  // namespace

int main(int argc, char** argv) {
    std::string data = "data", presetDir = "presets", preset = "Init", runId, out, patchFile, phraseName = "chord", autoFile;
    double grain = -1, seconds = 6, posArg = -1, bpm = 100;
    int sr = 48000;
    bool list = false;
    for (int i = 1; i < argc; ++i) {
        const std::string a = argv[i];
        auto next = [&]() -> std::string { if (i + 1 >= argc) throw std::runtime_error(a + " needs a value"); return argv[++i]; };
        try {
            if (a == "--data") data = next();
            else if (a == "--presets") presetDir = next();
            else if (a == "--preset") preset = next();
            else if (a == "--run") runId = next();
            else if (a == "--grain") grain = std::stod(next());
            else if (a == "--patch") patchFile = next();
            else if (a == "--pos") posArg = std::stod(next());
            else if (a == "--phrase") phraseName = next();
            else if (a == "--bpm") bpm = std::stod(next());
            else if (a == "--automation") autoFile = next();
            else if (a == "--sr") sr = std::stoi(next());
            else if (a == "--seconds") seconds = std::stod(next());
            else if (a == "--list") list = true;
            else out = a;
        } catch (const std::exception& e) { std::fprintf(stderr, "%s\n", e.what()); return 2; }
    }
    try {
        std::vector<Json> presets;
        for (const auto& f : std::filesystem::directory_iterator(presetDir))
            if (f.path().extension() == ".waverunner") presets.push_back(Json::parse(readText(f.path().string())));
        std::sort(presets.begin(), presets.end(), [](const Json& a, const Json& b) { return a["name"].asString() < b["name"].asString(); });
        const auto runs = decodeRuns(Json::parse(readText(data + "/waverunner.json")));
        if (list || out.empty()) {
            std::printf("Presets:\n");
            for (const auto& p : presets) std::printf("  %s\n", p["name"].asString().c_str());
            std::printf("Activities:\n");
            for (const auto& r : runs) std::printf("  %-16s %s (%.1f km)\n", r.id.c_str(), r.label.c_str(), r.km);
            if (out.empty() && !list) std::printf("\nusage: wr_render [--preset NAME] [--run ID] [--grain G] [--sr RATE] [--seconds S] out.wav\n");
            return 0;
        }
        const Json* patch = nullptr;
        Json fromFile;
        if (!patchFile.empty()) { fromFile = Json::parse(readText(patchFile)); patch = &fromFile; preset = patchFile; }
        else for (const auto& p : presets)
            if (p["name"].asString() == preset) {
                patch = &p["patch"];
                if (runId.empty() && p["activity"]["id"].isString()) runId = p["activity"]["id"].asString();
            }
        if (!patch) throw std::runtime_error("no preset called \"" + preset + "\" (try --list)");
        if (runId.empty()) runId = runs.front().id;
        const Track* run = nullptr;
        for (const auto& r : runs) if (r.id == runId) run = &r;
        if (!run) throw std::runtime_error("no activity called \"" + runId + "\" (try --list)");

        Params p = Params::fromJson(*patch, Params::init());
        if (grain > 0) p.grain = grain;
        if (posArg >= 0) p.pos = posArg;
        p.bpm = bpm;
        TableBuilder builder;
        auto enginePtr = std::make_unique<Engine>(sr, 1);   // (half a megabyte: too big for some stacks)
        Engine& engine = *enginePtr;
        engine.setParams(p);
        engine.setTables(builder.build(*run, run->id, p.grain));
        const auto b = bodyCurves(*run, 512);
        engine.setCurves(std::make_shared<const Curves>(Curves{{b.hr.begin(), b.hr.end()}, {b.cad.begin(), b.cad.end()}, {b.pace.begin(), b.pace.end()},
                                                                         {b.pwr.begin(), b.pwr.end()}, {b.grade.begin(), b.grade.end()}, b.totalSecs}));

        const int total = int(seconds * sr), step = 128;
        std::vector<float> L(static_cast<size_t>(total)), R(static_cast<size_t>(total));
        struct Ev { double t; bool on; int note; double vel; };
        std::vector<Ev> phrase;
        const double beat = 60.0 / bpm, T = seconds;
        // A note from t for len seconds (only if it starts before the end).
        auto note = [&](double t, double len, int n, double vel) { if (t < T) { phrase.push_back({t, true, n, vel}); phrase.push_back({std::min(t + len, T * 0.999), false, n, 0}); } };
        auto chord = [&](double t, double len, std::initializer_list<int> ns, double vel) { for (int n : ns) note(t, len, n, vel); };
        if (phraseName == "chord") {
            chord(0, T * 0.45, {60, 64, 67}, 0.8); note(T * 0.27, T * 0.33, 48, 0.5);
        } else if (phraseName == "pad") {
            chord(0, T * 0.48, {48, 55, 62, 64}, 0.7); chord(T * 0.5, T * 0.4, {45, 52, 60, 64}, 0.7);
        } else if (phraseName == "keys") {
            const std::vector<std::vector<int>> prog = {{57, 60, 64, 67}, {53, 57, 60, 64}, {55, 59, 62, 65}, {52, 55, 59, 64}};
            const double bar = 4 * beat;
            for (int b = 0; b * bar < T * 0.9; ++b) { const auto& c = prog[size_t(b) % prog.size()];
                for (size_t k = 0; k < c.size(); ++k) note(b * bar + k * 0.012, bar * 0.92, c[k], 0.55 + 0.1 * double(k % 2));
                note(b * bar, bar * 0.92, c[0] - 12, 0.5); }
        } else if (phraseName == "bass") {
            const int line[] = {36, 36, 48, 36, 39, 36, 43, 41}, bar = 8;
            for (int i = 0; i * beat / 2 < T * 0.92; ++i) note(i * beat / 2, beat / 2 * 0.8, line[i % bar], i % 4 == 0 ? 0.95 : 0.7);
        } else if (phraseName == "lead") {
            const int mel[] = {67, 70, 72, 74, 72, 70, 67, 65, 67};
            const double len[] = {1, 0.5, 0.5, 2, 1, 1, 1.5, 0.5, 4};
            double t = 0;
            for (int i = 0; t < T * 0.9; i = (i + 1) % 9) { note(t, len[i] * beat * 1.02, mel[i], 0.75); t += len[i] * beat; }
        } else if (phraseName == "pluck") {
            const int arp[] = {60, 67, 72, 74, 75, 74, 72, 67, 58, 65, 70, 72, 74, 72, 70, 65};
            for (int i = 0; i * beat / 2 < T * 0.85; ++i) note(i * beat / 2, beat / 2 * 0.6, arp[i % 16], i % 2 ? 0.6 : 0.85);
        } else if (phraseName == "soul") {
            const std::vector<std::vector<int>> prog = {{41, 57, 60, 64, 67}, {40, 55, 59, 62, 69}, {38, 53, 57, 60, 64}, {43, 53, 59, 64, 69}};
            const double bar = 4 * beat;
            for (int b = 0; b * bar < T * 0.9; ++b) { const auto& c = prog[size_t(b) % prog.size()];
                for (size_t k = 0; k < c.size(); ++k) note(b * bar + (k ? 0.008 * double(k) : 0), bar * 0.96, c[k], k ? 0.62 : 0.7); }
        } else if (phraseName == "stabs") {
            const std::vector<std::vector<int>> prog = {{60, 64, 67, 71}, {53, 57, 60, 64}};
            const int hits[] = {0, 3, 6, 8, 10, 13};   // sixteenths in the bar
            const double bar = 4 * beat, six = beat / 4, swing = 0.58;   // the off sixteenths come late
            for (int b = 0; b * bar < T * 0.9; ++b) for (int h : hits) {
                const double t = b * bar + (h / 2) * 2 * six + (h % 2 ? 2 * six * swing : 0);
                for (int n : prog[size_t(b) % 2]) note(t, six * 1.1, n, h % 4 == 0 ? 0.9 : 0.68);
            }
        } else if (phraseName == "drone") {
            note(0, T * 0.85, 36, 0.8); note(0, T * 0.85, 43, 0.6);
        } else throw std::runtime_error("no phrase called \"" + phraseName + "\"");
        struct Auto { double t; Params p; };
        std::vector<Auto> autos;
        if (!autoFile.empty()) {
            const Json list = Json::parse(readText(autoFile));
            for (const auto& a : list.items()) {
                Params q = Params::fromJson(a["patch"], Params::init());
                if (posArg >= 0) q.pos = posArg;
                q.bpm = bpm;
                autos.push_back({a["t"].asNumber(), q});
            }
        }
        size_t nextAuto = 0;
        for (int i = 0; i < total; i += step) {
            while (nextAuto < autos.size() && autos[nextAuto].t * sr < i + step) engine.setParams(autos[nextAuto++].p);
            for (const auto& e : phrase) {
                const int at = int(e.t * sr);
                if (at >= i && at < i + step) e.on ? engine.noteOn(e.note, e.vel) : engine.noteOff(e.note);
            }
            engine.process(L.data() + i, R.data() + i, std::min(step, total - i));
        }
        writeWav(out, L, R, sr);
        std::printf("Wrote %s: \"%s\" on %s, %.1f s at %d Hz\n", out.c_str(), preset.c_str(), run->label.c_str(), seconds, sr);
    } catch (const std::exception& e) {
        std::fprintf(stderr, "error: %s\n", e.what());
        return 1;
    }
    return 0;
}
