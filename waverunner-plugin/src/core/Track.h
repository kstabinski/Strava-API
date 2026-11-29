// A run's GPS track and the route maths behind the wavetables.
// Line-for-line port of waverunner-core.js (itself a port of run_wavetables.py), so the
// plugin builds the same tables as the website and the Python scripts.
#pragma once

#include <string>
#include <vector>

#include "Json.h"

namespace wr {

constexpr int kFrame = 2048;      // samples per wavetable frame
constexpr int kNumKeys = 20;      // keyframes in progress mode (sets the minimum resample density)

struct Track {
    std::vector<double> lat, lng, alt;
    std::vector<double> secs, hr, cad, pwr;   // empty when the activity doesn't have them
    bool hasEle = true;
    std::string id, label, sub;          // page id, race name, small text
    double km = 0;
};

// Race tracks in waverunner.json: integers (lat/lng in millionths of a degree, altitude in
// tenths of a meter, seconds, bpm, spm), each stored as the change from the previous point.
Track decodeTrack(const Json& t);
// The reverse: a track in that format (lat/lng rounded to 1e-6 degrees, altitude to 0.1 m,
// seconds, heart rate and cadence to whole numbers). decodeTrack(encodeTrack(t)) is stable.
Json encodeTrack(const Track& t);
// Every run in a waverunner.json document.
std::vector<Track> decodeRuns(const Json& doc);

// The route resampled every ~2 m, in meters from the start.
struct Route {
    int n = 0;
    std::vector<double> u, X, Y, A, heading;
    double total = 0;
};
// Throws std::runtime_error for tracks under 50 m.
Route resample(const std::vector<double>& lat, const std::vector<double>& lng, const std::vector<double>& alt);

// Signed distance of each point in [a, b) from the straight line between its ends.
std::vector<double> sideOf(const std::vector<double>& X, const std::vector<double>& Y, int a, int b);
// Subtract the straight line from the first to the last value.
std::vector<double> detrend(const double* v, int n);
// Stretch/compress to n samples, center on 0 and peak-normalize to +/-1.
std::vector<double> wavTransform(const std::vector<double>& v, int n = kFrame);

// The run as it happened, indexed by distance (0..1 along the route, n samples), each scaled
// 0..1 across the run; empty when the run doesn't have the reading. Pace is speed (faster = higher).
struct BodyCurves {
    int n = 0;
    std::vector<double> time, hr, cad, pace, pwr, grade;
    double totalSecs = 0;
};
BodyCurves bodyCurves(const Track& track, int n = 512);

// numpy helpers, exposed for tests
std::vector<double> linspace(double a, double b, int n);
std::vector<double> interp(const std::vector<double>& x, const std::vector<double>& xp, const std::vector<double>& fp);

}  // namespace wr
