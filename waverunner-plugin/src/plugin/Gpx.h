// Reads a GPX file into a run, the same way the website does (waverunner-core.js parseGPX):
// track points (or route points), elevation, time, and the heart rate and cadence that watches
// write into extensions. Nothing leaves the machine.
#pragma once

#include <juce_core/juce_core.h>

#include "core/Track.h"

namespace wr {

// Throws std::runtime_error with a message fit to show the user.
Track parseGpx(const juce::String& text);

}  // namespace wr
