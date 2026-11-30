#include "Track.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <stdexcept>

namespace wr {

namespace {
constexpr double kPi = 3.14159265358979323846;

std::vector<double> gradient(const std::vector<double>& f) {
    const size_t n = f.size();
    std::vector<double> out(n, 0.0);
    if (n < 2) return out;
    out[0] = f[1] - f[0];
    out[n - 1] = f[n - 1] - f[n - 2];
    for (size_t i = 1; i + 1 < n; ++i) out[i] = (f[i + 1] - f[i - 1]) / 2;
    return out;
}

std::vector<double> unwrap(const std::vector<double>& p) {
    const size_t n = p.size();
    std::vector<double> out(n, 0.0);
    if (!n) return out;
    out[0] = p[0];
    double corr = 0;
    const double tau = 2 * kPi;
    for (size_t i = 1; i < n; ++i) {
        const double d = p[i] - p[i - 1];
        double dd = std::fmod(std::fmod(d + kPi, tau) + tau, tau) - kPi;
        if (dd == -kPi && d > 0) dd = kPi;
        if (std::abs(d) >= kPi) corr += dd - d;
        out[i] = p[i] + corr;
    }
    return out;
}

// Moving average with edge padding (same result as run_wavetables._smooth).
std::vector<double> smooth(const std::vector<double>& v, int width) {
    if (width < 2) return v;
    const int n = int(v.size()), h = width / 2;
    std::vector<double> out(n);
    auto at = [&](int j) { return v[std::min(std::max(j - h, 0), n - 1)]; };
    double sum = 0;
    for (int j = 0; j < width; ++j) sum += at(j);
    out[0] = sum / width;
    for (int r = 1; r < n; ++r) { sum += at(r + width - 1) - at(r - 1); out[r] = sum / width; }
    return out;
}

double maxAbs(const std::vector<double>& v) {
    double m = 0;
    for (double x : v) { const double a = std::abs(x); if (a > m) m = a; }
    return m;
}

void toMeters(const std::vector<double>& lat, const std::vector<double>& lng, std::vector<double>& x, std::vector<double>& y) {
    double mean = 0;
    for (double v : lat) mean += v;
    mean /= double(lat.size());
    const double k = 111320 * std::cos(mean * kPi / 180);
    x.resize(lat.size());
    y.resize(lat.size());
    for (size_t i = 0; i < lat.size(); ++i) { x[i] = (lng[i] - lng[0]) * k; y[i] = (lat[i] - lat[0]) * 110540; }
}

std::vector<double> runOf(const Json& d, double scale) {
    std::vector<double> out;
    out.reserve(d.size());
    double v = 0;
    for (const auto& x : d.items()) { v += x.asNumber(); out.push_back(v / scale); }
    return out;
}
}  // namespace

std::vector<double> linspace(double a, double b, int n) {
    std::vector<double> out(std::max(n, 0));
    if (n <= 0) return out;
    if (n == 1) { out[0] = a; return out; }
    const double step = (b - a) / (n - 1);
    for (int i = 0; i < n; ++i) out[i] = a + i * step;
    out[n - 1] = b;
    return out;
}

// np.interp for increasing xp
std::vector<double> interp(const std::vector<double>& x, const std::vector<double>& xp, const std::vector<double>& fp) {
    std::vector<double> out(x.size());
    size_t j = 0;
    const size_t last = xp.size() - 1;
    for (size_t i = 0; i < x.size(); ++i) {
        const double v = x[i];
        if (v <= xp[0]) { out[i] = fp[0]; continue; }
        if (v >= xp[last]) { out[i] = fp[last]; continue; }
        while (j < last - 1 && xp[j + 1] < v) ++j;
        while (j > 0 && xp[j] > v) --j;
        const double t = (v - xp[j]) / (xp[j + 1] - xp[j]);
        out[i] = fp[j] + t * (fp[j + 1] - fp[j]);
    }
    return out;
}

Track decodeTrack(const Json& t) {
    Track out;
    out.lat = runOf(t["lat"], 1e6);
    out.lng = runOf(t["lng"], 1e6);
    out.alt = runOf(t["alt"], 10);
    out.hasEle = !(t["hasEle"].isBool() && !t["hasEle"].asBool());
    if (t["time"].isArray()) out.secs = runOf(t["time"], 1);
    if (t["hr"].isArray()) out.hr = runOf(t["hr"], 1);
    if (t["cad"].isArray()) out.cad = runOf(t["cad"], 1);
    if (t["pwr"].isArray()) out.pwr = runOf(t["pwr"], 1);
    return out;
}

Json encodeTrack(const Track& t) {
    auto delta = [](const std::vector<double>& v, double scale) {
        Json a = Json::array();
        long long prev = 0;
        for (double x : v) { const long long q = std::llround(x * scale); a.push(Json(double(q - prev))); prev = q; }
        return a;
    };
    Json o = Json::object();
    o.set("lat", delta(t.lat, 1e6));
    o.set("lng", delta(t.lng, 1e6));
    o.set("alt", delta(t.alt, 10));
    if (!t.hasEle) o.set("hasEle", false);
    if (!t.secs.empty()) o.set("time", delta(t.secs, 1));
    if (!t.hr.empty()) o.set("hr", delta(t.hr, 1));
    if (!t.cad.empty()) o.set("cad", delta(t.cad, 1));
    if (!t.pwr.empty()) o.set("pwr", delta(t.pwr, 1));
    return o;
}

std::vector<Track> decodeRuns(const Json& doc) {
    std::vector<Track> runs;
    for (const auto& r : doc["runs"].items()) {
        Track t = decodeTrack(r["track"]);
        t.id = r["id"].asString();
        t.label = r["day"].asString();
        t.sub = r["where"].asString();
        t.km = r["km"].asNumber();
        runs.push_back(std::move(t));
    }
    return runs;
}

Route resample(const std::vector<double>& lat, const std::vector<double>& lng, const std::vector<double>& alt) {
    std::vector<double> x, y;
    toMeters(lat, lng, x, y);
    std::vector<double> D{0}, X{x.empty() ? 0 : x[0]}, Y{y.empty() ? 0 : y[0]}, A{alt.empty() ? 0 : alt[0]};
    double total = 0;
    for (size_t i = 1; i < x.size(); ++i) {
        const double d = std::hypot(x[i] - x[i - 1], y[i] - y[i - 1]);
        total += d;
        if (d > 0) { D.push_back(total); X.push_back(x[i]); Y.push_back(y[i]); A.push_back(alt[i]); }  // drop stationary duplicates
    }
    if (D.size() < 2 || total < 50) throw std::runtime_error("This track is too short (under 50 m) to make a wavetable.");
    Route r;
    r.total = total;
    r.n = std::max(int(std::floor(total / 2.0)), kNumKeys * 64);
    r.u = linspace(0, total, r.n);
    r.X = interp(r.u, D, X);
    r.Y = interp(r.u, D, Y);
    r.A = interp(r.u, D, A);
    const auto gx = gradient(r.X), gy = gradient(r.Y);
    std::vector<double> raw(r.n);
    for (int i = 0; i < r.n; ++i) raw[i] = std::atan2(gy[i], gx[i]);
    r.heading = smooth(unwrap(raw), int(std::floor(20 / (total / r.n))));  // ~20 m, so GPS jitter isn't a corner
    return r;
}

std::vector<double> sideOf(const std::vector<double>& X, const std::vector<double>& Y, int a, int b) {
    const double cx = X[b - 1] - X[a], cy = Y[b - 1] - Y[a];
    double chord = std::hypot(cx, cy);
    if (chord == 0) chord = 1.0;
    std::vector<double> side(b - a);
    for (int i = a; i < b; ++i) side[i - a] = ((X[i] - X[a]) * cy - (Y[i] - Y[a]) * cx) / chord;
    return side;
}

std::vector<double> detrend(const double* v, int n) {
    std::vector<double> out(n);
    const double a = v[0], b = v[n - 1];
    for (int i = 0; i < n; ++i) out[i] = v[i] - (n > 1 ? a + (b - a) * i / (n - 1) : a);
    return out;
}

std::vector<double> wavTransform(const std::vector<double>& src, int n) {
    std::vector<double> idx(src.size());
    for (size_t i = 0; i < src.size(); ++i) idx[i] = double(i);
    auto out = interp(linspace(0, double(src.size()) - 1, n), idx, src);
    double mean = 0;
    for (int i = 0; i < n; ++i) mean += out[i];
    mean /= n;
    for (int i = 0; i < n; ++i) out[i] -= mean;
    const double peak = maxAbs(out);
    if (peak > 0) for (int i = 0; i < n; ++i) out[i] /= peak;
    return out;
}

BodyCurves bodyCurves(const Track& track, int n) {
    std::vector<double> x, y;
    toMeters(track.lat, track.lng, x, y);
    std::vector<double> D{0};
    for (size_t i = 1; i < x.size(); ++i) D.push_back(D[i - 1] + std::hypot(x[i] - x[i - 1], y[i] - y[i - 1]));
    double total = D.back();
    if (total == 0) total = 1;
    const auto grid = linspace(0, total, n);
    // Distance must strictly increase for interpolation: drop points where the runner stood still.
    std::vector<size_t> keep{0};
    for (size_t i = 1; i < D.size(); ++i) if (D[i] > D[keep.back()]) keep.push_back(i);
    std::vector<double> keepD;
    for (size_t i : keep) keepD.push_back(D[i]);
    auto at = [&](const std::vector<double>& arr) {
        std::vector<double> v;
        for (size_t i : keep) v.push_back(arr[i]);
        return interp(grid, keepD, v);
    };
    auto smoothW = [](const std::vector<double>& v, int w) {
        const int len = int(v.size());
        std::vector<double> out(len);
        for (int i = 0; i < len; ++i) {
            double s = 0;
            int c = 0;
            for (int j = std::max(0, i - w); j <= std::min(len - 1, i + w); ++j) { s += v[j]; ++c; }
            out[i] = s / c;
        }
        return out;
    };
    auto scale = [](const std::vector<double>& v) {
        double lo = std::numeric_limits<double>::infinity(), hi = -lo;
        for (double a : v) { if (a < lo) lo = a; if (a > hi) hi = a; }
        double sp = hi - lo;
        if (sp == 0) sp = 1;
        std::vector<double> out(v.size());
        for (size_t i = 0; i < v.size(); ++i) out[i] = (v[i] - lo) / sp;
        return out;
    };
    // JS Math.round: halves round up.
    auto jsRound = [](double v) { return std::floor(v + 0.5); };

    BodyCurves out;
    out.n = n;
    if (!track.secs.empty()) {
        // Moving time: gaps over 10 s with almost no distance (stops, pauses) don't count.
        std::vector<double> mv{0};
        for (size_t i = 1; i < track.secs.size(); ++i) {
            const double dt = track.secs[i] - track.secs[i - 1], dd = D[i] - D[i - 1];
            mv.push_back(mv[i - 1] + (dt > 10 && dd < dt * 0.5 ? 0 : std::max(0.0, dt)));
        }
        const auto tm = at(mv);
        double end = tm[n - 1];
        if (end == 0) end = 1;
        out.totalSecs = end;
        out.time.resize(n);
        for (int i = 0; i < n; ++i) out.time[i] = tm[i] / end;
        std::vector<double> speed(n);
        const int win = std::max(2, int(jsRound(n / 80.0)));
        for (int i = 0; i < n; ++i) {
            const int a = std::max(0, i - win), b = std::min(n - 1, i + win);
            speed[i] = (grid[b] - grid[a]) / std::max(1e-6, tm[b] - tm[a]);
        }
        out.pace = scale(smoothW(speed, win));
    }
    const int w = std::max(1, int(jsRound(n / 120.0)));
    if (!track.hr.empty()) out.hr = scale(smoothW(at(track.hr), w));
    if (!track.cad.empty()) out.cad = scale(smoothW(at(track.cad), w));
    if (!track.pwr.empty()) out.pwr = scale(smoothW(at(track.pwr), w));
    // Grade: the climb over a short window either side, per meter along (uphill high).
    if (track.hasEle && !track.alt.empty()) {
        const auto e = at(track.alt);
        const int gw = std::max(2, int(jsRound(n / 100.0)));
        std::vector<double> g(n);
        for (int i = 0; i < n; ++i) {
            const int a = std::max(0, i - gw), b = std::min(n - 1, i + gw);
            g[i] = (e[b] - e[a]) / std::max(1e-6, grid[b] - grid[a]);
        }
        out.grade = scale(smoothW(g, w));
    }
    return out;
}

}  // namespace wr
