#include "Tables.h"

#include <algorithm>
#include <cmath>
#include <map>

namespace wr {

namespace {
constexpr double kPi = 3.14159265358979323846;
constexpr double kMaxNormGain = 20;

// In-place radix-2 FFT, same butterfly order as the JS so results match to the last bit or so.
void fft(std::vector<double>& re, std::vector<double>& im, bool inverse) {
    const int n = int(re.size());
    for (int i = 1, j = 0; i < n; ++i) {
        int bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) { std::swap(re[i], re[j]); std::swap(im[i], im[j]); }
    }
    static thread_local std::map<int, std::pair<std::vector<double>, std::vector<double>>> twiddles;
    auto& tw = twiddles[n];
    if (tw.first.empty()) {
        tw.first.resize(n / 2);
        tw.second.resize(n / 2);
        for (int k = 0; k < n / 2; ++k) { tw.first[k] = std::cos(2 * kPi * k / n); tw.second[k] = std::sin(2 * kPi * k / n); }
    }
    const double sign = inverse ? 1 : -1;
    for (int len = 2; len <= n; len <<= 1) {
        const int half = len >> 1, step = n / len;
        for (int i = 0; i < n; i += len) {
            for (int k = 0; k < half; ++k) {
                const double c = tw.first[k * step], s = sign * tw.second[k * step];
                const int a = i + k, b = a + half;
                const double xr = re[b] * c - im[b] * s, xi = re[b] * s + im[b] * c;
                re[b] = re[a] - xr; im[b] = im[a] - xi; re[a] += xr; im[a] += xi;
            }
        }
    }
}

// Band-limited copies of one 2048-sample frame into frame f of each level.
void mipFrame(const float* frame, int f, OscTable& t) {
    std::copy(frame, frame + kTableSize, t.levels[0].begin() + size_t(f) * kTableSize);
    std::vector<double> specRe(frame, frame + kTableSize), specIm(kTableSize, 0.0);
    fft(specRe, specIm, false);
    for (int l = 1; l < kLevels; ++l) {
        const int n = kTableSize >> l, H = n / 2 - 1;
        const double scale = double(n) / kTableSize;
        std::vector<double> re(n, 0.0), im(n, 0.0);
        re[0] = specRe[0] * scale;
        for (int k = 1; k <= H; ++k) {
            re[k] = specRe[k] * scale; im[k] = specIm[k] * scale;
            re[n - k] = re[k]; im[n - k] = -im[k];
        }
        fft(re, im, true);
        float* out = t.levels[l].data() + size_t(f) * n;
        for (int i = 0; i < n; ++i) out[i] = float(re[i] / n);
    }
}

std::shared_ptr<OscTable> newTable(int frames) {
    auto t = std::make_shared<OscTable>();
    t->frames = frames;
    for (int l = 0; l < kLevels; ++l) t->levels[l].assign(size_t(frames) * (kTableSize >> l), 0.0f);
    return t;
}

// Resample a stretch to 2048 samples and center it on 0; returns its peak.
double shape(const std::vector<double>& v, double* out) {
    const int n = int(v.size());
    std::vector<double> grid(kTableSize);
    for (int i = 0; i < kTableSize; ++i) {
        const double x = double(i) * (n - 1) / (kTableSize - 1);
        const int j = std::min(int(std::floor(x)), n - 2);
        const double t = x - j;
        grid[i] = v[j] + t * (v[j + 1] - v[j]);
    }
    double mean = 0;
    for (int i = 0; i < kTableSize; ++i) mean += grid[i];
    mean /= kTableSize;
    double peak = 0;
    for (int i = 0; i < kTableSize; ++i) { const double s = grid[i] - mean; out[i] = s; const double a = std::abs(s); if (a > peak) peak = a; }
    return peak;
}
}  // namespace

TableSet TableBuilder::build(const Track& track, const std::string& runId, double grain) {
    if (!haveRun_ || id_ != runId) {
        route_ = resample(track.lat, track.lng, track.alt);
        const std::vector<double>* src[3] = {&track.lng, &track.alt, &track.lat};
        for (int k = 0; k < 3; ++k) {
            const auto w = wavTransform(*src[k]);
            axes_[k].assign(w.begin(), w.end());
        }
        id_ = runId;
        haveRun_ = true;
        grain_ = -1;
    }
    if (grain_ != grain) {
        const Route& r = route_;
        const int n = r.n;
        const double w = std::min(std::max(grain, 8.0 / n), 1.0);
        std::array<std::vector<double>, 3> peaks;
        for (int k = 0; k < 3; ++k) { ingFrames_[k].assign(size_t(kIngredientFrames) * kTableSize, 0.0f); peaks[k].assign(kIngredientFrames, 0.0); }
        std::vector<double> tmp(kTableSize);
        for (int f = 0; f < kIngredientFrames; ++f) {
            const double s = (double(f) / (kIngredientFrames - 1)) * (1 - w);
            int a = int(std::floor(s * n)), b = std::min(int(std::floor((s + w) * n)), n);
            if (b - a < 4) { b = std::min(n, a + 4); a = b - 4; }
            const std::vector<double> parts[3] = {sideOf(r.X, r.Y, a, b), detrend(r.heading.data() + a, b - a), detrend(r.A.data() + a, b - a)};
            for (int k = 0; k < 3; ++k) {
                peaks[k][f] = shape(parts[k], tmp.data());
                std::copy(tmp.begin(), tmp.end(), ingFrames_[k].begin() + size_t(f) * kTableSize);   // float, like the JS Float32Array
            }
        }
        for (int k = 0; k < 3; ++k) {
            auto& frames = ingFrames_[k];
            // Keep each frame the same way up as the one before, so moving the position doesn't flip the wave.
            for (int f = 1; f < kIngredientFrames; ++f) {
                double dot = 0;
                const size_t o = size_t(f) * kTableSize, p = o - kTableSize;
                for (int i = 0; i < kTableSize; ++i) dot += double(frames[o + i]) * double(frames[p + i]);
                if (dot < 0) for (int i = 0; i < kTableSize; ++i) frames[o + i] = -frames[o + i];
            }
            double big = *std::max_element(peaks[k].begin(), peaks[k].end());
            if (big == 0) big = 1;
            for (auto& x : frames) x = float(double(x) / big);
            ingGain_[k].resize(kIngredientFrames);
            for (int f = 0; f < kIngredientFrames; ++f) ingGain_[k][f] = float(std::min(kMaxNormGain, big / std::max(peaks[k][f], 1e-9)));
        }
        grain_ = grain;
    }

    TableSet out;
    for (int k = 0; k < kNumOscs; ++k) {
        const int frames = k < 3 ? kIngredientFrames : 1;
        auto t = newTable(frames);
        for (int f = 0; f < frames; ++f) {
            const float* src = k < 3 ? ingFrames_[k].data() + size_t(f) * kTableSize : axes_[k - 3].data();
            mipFrame(src, f, *t);
        }
        t->gain = k < 3 ? ingGain_[k] : std::vector<float>{1.0f};
        out[k] = t;
    }
    return out;
}

}  // namespace wr
