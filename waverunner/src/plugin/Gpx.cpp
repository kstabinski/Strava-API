#include "Gpx.h"

#include <cmath>
#include <cstdlib>
#include <limits>
#include <stdexcept>

namespace wr {

namespace {
constexpr double kNaN = std::numeric_limits<double>::quiet_NaN();

juce::String localName(const juce::XmlElement& e) { return e.getTagNameWithoutNamespace(); }

// Every element with this local name, in document order (getElementsByTagNameNS("*", name)).
void collect(const juce::XmlElement& e, const juce::String& name, std::vector<const juce::XmlElement*>& out) {
    for (auto* c : e.getChildIterator()) {
        if (localName(*c) == name) out.push_back(c);
        collect(*c, name, out);
    }
}

// The first descendant with this local name.
const juce::XmlElement* first(const juce::XmlElement& e, const juce::String& name) {
    for (auto* c : e.getChildIterator()) {
        if (localName(*c) == name) return c;
        if (auto* d = first(*c, name)) return d;
    }
    return nullptr;
}

juce::String kidText(const juce::XmlElement& e, const juce::String& name) {
    auto* k = first(e, name);
    return k ? k->getAllSubText().trim() : juce::String();
}

// JavaScript's parseFloat: the leading number, or NaN.
double parseFloat(const juce::String& s) {
    const auto t = s.trim();
    if (t.isEmpty()) return kNaN;
    const char* start = t.toRawUTF8();
    char* end = nullptr;
    const double v = std::strtod(start, &end);
    return end == start || !std::isfinite(v) ? kNaN : v;
}

double parseTimeMs(const juce::String& s) {
    if (s.isEmpty()) return kNaN;
    const auto t = juce::Time::fromISO8601(s);
    return t.toMilliseconds() == 0 ? kNaN : double(t.toMilliseconds());
}

// Keep a stream only if it's mostly there, filling gaps from the reading before (or the first one).
std::vector<double> mostlyFilled(const std::vector<double>& a) {
    size_t finite = 0;
    for (double v : a) finite += std::isfinite(v) ? 1u : 0u;
    if (double(finite) <= double(a.size()) * 0.5) return {};
    double last = kNaN;
    for (double v : a) if (std::isfinite(v)) { last = v; break; }
    std::vector<double> out(a.size());
    for (size_t i = 0; i < a.size(); ++i) { if (std::isfinite(a[i])) last = a[i]; out[i] = last; }
    return out;
}
}  // namespace

Track parseGpx(const juce::String& text) {
    juce::XmlDocument doc(text);
    const auto root = doc.getDocumentElement();
    if (!root) throw std::runtime_error("This file isn't valid GPX.");

    std::vector<const juce::XmlElement*> pts;
    if (localName(*root) == "trkpt") pts.push_back(root.get());
    collect(*root, "trkpt", pts);
    if (pts.empty()) collect(*root, "rtept", pts);

    Track t;
    std::vector<double> secs, hr, cad, pwr;
    bool hasEle = false;
    double t0 = kNaN;
    for (auto* p : pts) {
        const double la = parseFloat(p->getStringAttribute("lat")), lo = parseFloat(p->getStringAttribute("lon"));
        if (!std::isfinite(la) || !std::isfinite(lo)) continue;
        const double e = parseFloat(kidText(*p, "ele"));
        t.lat.push_back(la);
        t.lng.push_back(lo);
        t.alt.push_back(e);
        if (std::isfinite(e)) hasEle = true;
        const double ms = parseTimeMs(kidText(*p, "time"));
        if (std::isfinite(ms) && !std::isfinite(t0)) t0 = ms;
        secs.push_back(std::isfinite(ms) ? (ms - t0) / 1000 : kNaN);
        hr.push_back(parseFloat(kidText(*p, "hr")));
        cad.push_back(parseFloat(kidText(*p, "cad")));
        // Power: <power> (Strava, many apps), Garmin's PowerExtension <PowerInWatts>, or <Watts>.
        auto pw = kidText(*p, "power");
        if (pw.isEmpty()) pw = kidText(*p, "PowerInWatts");
        if (pw.isEmpty()) pw = kidText(*p, "Watts");
        pwr.push_back(parseFloat(pw));
    }
    if (t.lat.size() < 2) throw std::runtime_error("No track points found in this GPX file.");

    // Fill gaps in elevation from the nearest earlier reading (or 0 if the file has none).
    double last = kNaN, firstEle = kNaN;
    for (double v : t.alt) if (std::isfinite(v)) { firstEle = v; break; }
    for (auto& v : t.alt) { if (std::isfinite(v)) last = v; else v = last; }
    for (auto& v : t.alt) if (!std::isfinite(v)) v = std::isfinite(firstEle) ? firstEle : 0;
    t.hasEle = hasEle;
    t.secs = mostlyFilled(secs);
    t.hr = mostlyFilled(hr);
    t.cad = mostlyFilled(cad);
    t.pwr = mostlyFilled(pwr);

    juce::String name;
    if (auto* trk = first(*root, "trk")) name = kidText(*trk, "name");
    if (name.isEmpty()) if (auto* meta = first(*root, "metadata")) name = kidText(*meta, "name");
    if (name.isEmpty()) if (auto* rte = first(*root, "rte")) name = kidText(*rte, "name");   // route files
    t.label = name.toStdString();
    return t;
}

}  // namespace wr
