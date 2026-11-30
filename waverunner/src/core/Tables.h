// Builds the six oscillators' wavetables from a run. Port of waverunner-tables.js.
//
// Ingredient oscillators (Wander, Heading, Hills): 256 frames. Frame f is the stretch of road that
// starts f/255 of the way along the route (minus the grain) and is `grain` of the route long:
// that stretch's ingredient, centered on 0 and squeezed into 2048 samples. Frames are scaled so
// the biggest frame in the run peaks at 1, and each also gets a gain that brings it to full level.
//
// Route oscillators (Longitude, Elevation, Latitude): one frame each, the whole run in one cycle.
//
// Every frame is stored at 9 band-limited sizes (2048 down to 8 samples, 1023 down to 3
// harmonics) so high notes don't alias: the engine picks the biggest one under Nyquist.
//
// Building takes tens of milliseconds: do it off the audio thread.
#pragma once

#include <array>
#include <memory>
#include <vector>

#include "Track.h"

namespace wr {

constexpr int kTableSize = 2048;
constexpr int kLevels = 9;
constexpr int kIngredientFrames = 256;
constexpr int kNumOscs = 6;

struct OscTable {
    int frames = 1;
    std::array<std::vector<float>, kLevels> levels;   // level l: frames * (2048 >> l) samples
    std::vector<float> gain;                           // per frame (1 for the route oscillators)
};
using OscTablePtr = std::shared_ptr<const OscTable>;
using TableSet = std::array<OscTablePtr, kNumOscs>;

// Keeps the resampled route and route tables for the current run, and the ingredient tables for
// the current grain, so changing only the grain doesn't redo the rest. Not thread-safe.
class TableBuilder {
public:
    // Throws std::runtime_error for unusable tracks (see resample()).
    TableSet build(const Track& track, const std::string& runId, double grain);

private:
    std::string id_;
    bool haveRun_ = false;
    Route route_;
    std::array<std::vector<float>, 3> axes_;            // Longitude, Elevation, Latitude frames
    double grain_ = -1;
    std::array<std::vector<float>, 3> ingFrames_;       // 256 * 2048 each
    std::array<std::vector<float>, 3> ingGain_;
};

}  // namespace wr
