// Parity test: the native C++ core against the same core compiled to WebAssembly, which the
// website plays (web/waverunner-engine.wasm, driven through the website's own worklet and worker).
//
//   node tests/reference.js build/ref        (renders with the WebAssembly engine, in Node)
//   build/wr_parity data build/ref           (renders the same things natively and compares)
//
// It also catches a stale .wasm: change src/core/ and the website's engine must be rebuilt
// (tools/build_wasm.sh) for this to pass.
//
// Checks the band-limited wavetables, the metric curves, and the audio of every factory preset
// plus scenarios that cover the rest of the engine. Exits non-zero if anything is off.
#include <cmath>
#include <memory>
#include <cstdio>
#include <fstream>
#include <map>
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

std::vector<float> readF32(const std::string& path) {
    std::ifstream f(path, std::ios::binary | std::ios::ate);
    if (!f) throw std::runtime_error("can't open " + path);
    const auto bytes = size_t(f.tellg());
    std::vector<float> v(bytes / sizeof(float));
    f.seekg(0);
    f.read(reinterpret_cast<char*>(v.data()), std::streamsize(bytes));
    return v;
}

std::vector<float> flatten(const TableSet& t) {
    std::vector<float> out;
    for (const auto& o : t) {
        for (const auto& l : o->levels) out.insert(out.end(), l.begin(), l.end());
        out.insert(out.end(), o->gain.begin(), o->gain.end());
    }
    return out;
}

struct Diff {
    double maxAbs = 0, sumSq = 0, refSq = 0;
    size_t worstAt = 0, count = 0;
    bool sizeMismatch = false;
    void add(double a, double b, size_t i) {
        const double d = std::abs(a - b);
        if (d > maxAbs) { maxAbs = d; worstAt = i; }
        sumSq += d * d;
        refSq += b * b;
        ++count;
    }
    double snrDb() const { return sumSq == 0 ? 999 : 10 * std::log10(refSq / sumSq); }
};

Diff compare(const std::vector<float>& mine, const std::vector<float>& ref) {
    Diff d;
    d.sizeMismatch = mine.size() != ref.size();
    for (size_t i = 0; i < std::min(mine.size(), ref.size()); ++i) d.add(mine[i], ref[i], i);
    return d;
}

Diff compareCurve(const std::vector<double>& mine, const Json& ref) {
    Diff d;
    if (ref.isNull()) { d.sizeMismatch = !mine.empty(); return d; }
    d.sizeMismatch = mine.size() != ref.size();
    for (size_t i = 0; i < std::min(mine.size(), ref.size()); ++i) d.add(mine[i], ref[i].asNumber(), i);
    return d;
}

CurvesPtr curvesOf(const Track& t) {
    const auto b = bodyCurves(t, 512);
    auto f = [](const std::vector<double>& v) { return std::vector<float>(v.begin(), v.end()); };
    return std::make_shared<const Curves>(Curves{f(b.hr), f(b.cad), f(b.pace), f(b.pwr), f(b.grade), b.totalSecs});
}

}  // namespace

int main(int argc, char** argv) {
    if (argc < 3) { std::fprintf(stderr, "usage: wr_parity <data dir> <reference dir>\n"); return 2; }
    const std::string dataDir = argv[1], refDir = argv[2];
    int failures = 0;
    try {
        const auto runs = decodeRuns(Json::parse(readText(dataDir + "/waverunner.json")));
        std::map<std::string, const Track*> byId;
        for (const auto& r : runs) byId[r.id] = &r;
        const Json spec = Json::parse(readText(refDir + "/scenarios.json"));
        const double sr = spec["sampleRate"].asNumber();
        const int block = int(spec["block"].asNumber());

        std::printf("Wavetables (6 oscillators x 9 band-limited sizes + gains)\n");
        for (const auto& t : spec["tables"].items()) {
            TableBuilder builder;
            const Track& run = *byId.at(t["run"].asString());
            const auto mine = flatten(builder.build(run, run.id, t["grain"].asNumber()));
            const Diff d = compare(mine, readF32(refDir + "/" + t["file"].asString()));
            const bool ok = !d.sizeMismatch && d.maxAbs <= 1e-6;
            failures += !ok;
            std::printf("  %-4s %-16s grain %-5g  %zu samples, max diff %.2e\n", ok ? "ok" : "FAIL", run.id.c_str(), t["grain"].asNumber(), d.count, d.maxAbs);
        }

        std::printf("Heart rate, cadence and pace curves\n");
        const Json refCurves = Json::parse(readText(refDir + "/curves.json"));
        for (const auto& r : runs) {
            const auto b = bodyCurves(r, 512);
            const Json& c = refCurves[r.id];
            double worst = 0;
            bool ok = std::abs(b.totalSecs - c["totalSecs"].asNumber()) < 1e-6;
            for (const auto& [mine, key] : {std::pair{&b.time, "time"}, {&b.hr, "hr"}, {&b.cad, "cad"}, {&b.pace, "pace"}, {&b.pwr, "pwr"}, {&b.grade, "grade"}}) {
                const Diff d = compareCurve(*mine, c[key]);
                ok = ok && !d.sizeMismatch && d.maxAbs <= 1e-9;
                worst = std::max(worst, d.maxAbs);
            }
            failures += !ok;
            std::printf("  %-4s %-16s max diff %.2e (moving time %.0f s)\n", ok ? "ok" : "FAIL", r.id.c_str(), worst, b.totalSecs);
        }

        std::printf("Audio (48 kHz, max difference and signal-to-difference ratio)\n");
        for (const auto& sc : spec["scenarios"].items()) {
            const Track& run = *byId.at(sc["run"].asString());
            TableBuilder builder;
            auto enginePtr = std::make_unique<Engine>(sr, uint32_t(sc["seed"].asNumber()));   // (half a megabyte: too big for some stacks)
            Engine& engine = *enginePtr;
            Params p = Params::fromJson(sc["patch"]);
            engine.setParams(p);
            engine.setTables(builder.build(run, run.id, p.grain));
            engine.setCurves(curvesOf(run));
            const int blocks = int(sc["blocks"].asNumber());
            std::vector<float> L(size_t(blocks) * block), R(size_t(blocks) * block);
            for (int b = 0; b < blocks; ++b) {
                for (const auto& e : sc["events"].items()) {
                    if (int(e["block"].asNumber()) != b) continue;
                    const std::string type = e["type"].asString();
                    if (type == "noteOn") engine.noteOn(int(e["note"].asNumber()), e["vel"].asNumber());
                    else if (type == "noteOff") engine.noteOff(int(e["note"].asNumber()));
                    else if (type == "bend") engine.setBend(e["value"].asNumber());
                    else if (type == "wheel") engine.setWheel(e["value"].asNumber());
                    else if (type == "params") { p = Params::fromJson(e["patch"], p); engine.setParams(p); }
                    else if (type == "tables") engine.setTables(builder.build(run, run.id, e["grain"].asNumber()));
                }
                engine.process(L.data() + size_t(b) * block, R.data() + size_t(b) * block, block);
            }
            std::vector<float> mine(L);
            mine.insert(mine.end(), R.begin(), R.end());
            const Diff d = compare(mine, readF32(refDir + "/" + sc["file"].asString()));
            const bool ok = !d.sizeMismatch && d.maxAbs <= 1e-4;
            failures += !ok;
            const size_t half = mine.size() / 2;
            std::printf("  %-4s %-42s max diff %.2e  %5.0f dB  (worst at %.3f s %s)\n", ok ? "ok" : "FAIL", sc["name"].asString().c_str(), d.maxAbs,
                        d.snrDb(), double(d.worstAt % half) / sr, d.worstAt < half ? "L" : "R");
        }
    } catch (const std::exception& e) {
        std::fprintf(stderr, "error: %s\n", e.what());
        return 2;
    }
    std::printf(failures ? "%d check(s) failed\n" : "All checks passed\n", failures);
    return failures ? 1 : 0;
}
