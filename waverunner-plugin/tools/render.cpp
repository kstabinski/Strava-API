// Plays a preset on one of the built-in races into a stereo WAV file, with the C++ engine.
//
//   wr_render [--data DIR] [--preset NAME] [--run ID] [--grain G] [--sr RATE] [--seconds S] out.wav
//   wr_render --list
//
// The phrase: a chord, a lower note under it, then the releases and the tail.
#include <cstdio>
#include <cstring>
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
    std::string data = "data", preset = "Init", runId = "eugene", out;
    double grain = -1, seconds = 6;
    int sr = 48000;
    bool list = false;
    for (int i = 1; i < argc; ++i) {
        const std::string a = argv[i];
        auto next = [&]() -> std::string { if (i + 1 >= argc) throw std::runtime_error(a + " needs a value"); return argv[++i]; };
        try {
            if (a == "--data") data = next();
            else if (a == "--preset") preset = next();
            else if (a == "--run") runId = next();
            else if (a == "--grain") grain = std::stod(next());
            else if (a == "--sr") sr = std::stoi(next());
            else if (a == "--seconds") seconds = std::stod(next());
            else if (a == "--list") list = true;
            else out = a;
        } catch (const std::exception& e) { std::fprintf(stderr, "%s\n", e.what()); return 2; }
    }
    try {
        const Json presets = Json::parse(readText(data + "/presets.json"));
        const auto runs = decodeRuns(Json::parse(readText(data + "/waverunner.json")));
        if (list || out.empty()) {
            std::printf("Presets:\n");
            for (const auto& p : presets["presets"].items()) std::printf("  %s\n", p["name"].asString().c_str());
            std::printf("Races:\n");
            for (const auto& r : runs) std::printf("  %-16s %s (%.1f km)\n", r.id.c_str(), r.label.c_str(), r.km);
            if (out.empty() && !list) std::printf("\nusage: wr_render [--preset NAME] [--run ID] [--grain G] [--sr RATE] [--seconds S] out.wav\n");
            return 0;
        }
        const Json* patch = nullptr;
        for (const auto& p : presets["presets"].items()) if (p["name"].asString() == preset) patch = &p["patch"];
        if (!patch) throw std::runtime_error("no preset called \"" + preset + "\" (try --list)");
        const Track* run = nullptr;
        for (const auto& r : runs) if (r.id == runId) run = &r;
        if (!run) throw std::runtime_error("no race called \"" + runId + "\" (try --list)");

        Params p = Params::fromJson(*patch, Params::fromJson(presets["init"]));
        if (grain > 0) p.grain = grain;
        TableBuilder builder;
        Engine engine(sr, 1);
        engine.setParams(p);
        engine.setTables(builder.build(*run, run->id, p.grain));
        const auto b = bodyCurves(*run, 512);
        engine.setCurves(std::make_shared<const Curves>(Curves{{b.hr.begin(), b.hr.end()}, {b.cad.begin(), b.cad.end()}, {b.pace.begin(), b.pace.end()}}));

        const int total = int(seconds * sr), step = 128;
        std::vector<float> L(static_cast<size_t>(total)), R(static_cast<size_t>(total));
        struct Ev { double t; bool on; int note; double vel; };
        const Ev phrase[] = {{0, true, 60, 0.8}, {0, true, 64, 0.65}, {0, true, 67, 0.9}, {seconds * 0.27, true, 48, 0.5},
                             {seconds * 0.45, false, 60, 0}, {seconds * 0.45, false, 64, 0}, {seconds * 0.45, false, 67, 0}, {seconds * 0.6, false, 48, 0}};
        for (int i = 0; i < total; i += step) {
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
