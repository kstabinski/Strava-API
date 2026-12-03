// The patch's continuous knobs by their ids (the ids of ui/macro-targets.js: "cutoff", "env1A",
// "osc2Width", "lfo3Amt"...), and the four macros applied to a patch the way the window's knobs
// turn: each macro adds its value times its amount to the knob's position (0..1 on the knob's own
// curve), clamped to the knob's range. No JUCE, so the website's WebAssembly engine uses it too.
#pragma once

#include <array>
#include <string>
#include <vector>

#include "Params.h"

namespace wr {

// The field a knob id names in p, or nullptr for an unknown id.
double* patchField(Params& p, const std::string& id);
// Every id patchField knows, in a fixed order.
const std::vector<std::string>& patchFieldIds();

class MacroSet {
public:
    enum class Curve { Linear = 0, Log = 1, Squared = 2 };   // as macro-targets.js: [min, max, curve]
    struct Target { int field = -1; double lo = 0, hi = 1; Curve curve = Curve::Linear; std::array<double, 4> amts{}; };

    void clear() { targets_.clear(); }
    // Returns false (and adds nothing) for an id patchField doesn't know.
    bool add(const std::string& id, double lo, double hi, int curve, const std::array<double, 4>& amts);
    bool empty() const { return targets_.empty(); }
    // p = base with the macros at values v (each 0..1) applied.
    void apply(const Params& base, const std::array<double, 4>& v, Params& p) const;

    static double to01(double x, double lo, double hi, Curve c);
    static double from01(double n, double lo, double hi, Curve c);

private:
    std::vector<Target> targets_;
};

}  // namespace wr
