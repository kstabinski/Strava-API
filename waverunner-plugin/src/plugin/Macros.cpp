#include "Macros.h"

#include "ParamTable.h"

namespace wr {

namespace {
int indexOf(const juce::String& id) {
    const auto& defs = ParamTable::get().defs();
    for (size_t i = 0; i < defs.size(); ++i)
        if (defs[i].id == id) return int(i);
    return -1;
}
}  // namespace

void Macros::addParameters(juce::AudioProcessorValueTreeState::ParameterLayout& layout) {
    auto group = std::make_unique<juce::AudioProcessorParameterGroup>("macros", "Macros", " | ");
    for (int m = 0; m < kCount; ++m) {
        auto attrs = juce::AudioParameterFloatAttributes().withStringFromValueFunction(
            [](float v, int) { return juce::String(juce::roundToInt(v * 100)) + "%"; });
        group->addChild(std::make_unique<juce::AudioParameterFloat>(juce::ParameterID{paramId(m), 1}, "Macro " + juce::String(m + 1),
                                                                    juce::NormalisableRange<float>(0, 1), 0.0f, attrs));
    }
    layout.add(std::move(group));
}

Macros::Macros(juce::AudioProcessorValueTreeState& state) : defs_(ParamTable::get().defs().size()) {
    for (int m = 0; m < kCount; ++m) raw_[size_t(m)] = state.getRawParameterValue(paramId(m));
    amt_.reset(new std::atomic<float>[defs_ * kCount]);
    for (size_t i = 0; i < defs_ * kCount; ++i) amt_[i].store(0);
}

bool Macros::assignable(const juce::String& id) {
    const int i = indexOf(id);
    return i >= 0 && ParamTable::get().defs()[size_t(i)].kind == ParamDef::Kind::Float;
}

void Macros::setAmount(int m, const juce::String& id, float amount) {
    if (m < 0 || m >= kCount || !assignable(id) || !std::isfinite(amount)) return;
    amt_[size_t(indexOf(id)) * kCount + size_t(m)].store(juce::jlimit(-1.0f, 1.0f, amount));
    ++version_;
}

float Macros::amount(int m, const juce::String& id) const {
    const int i = indexOf(id);
    return (m < 0 || m >= kCount || i < 0) ? 0.0f : amt_[size_t(i) * kCount + size_t(m)].load();
}

void Macros::clear() {
    for (size_t i = 0; i < defs_ * kCount; ++i) amt_[i].store(0);
    ++version_;
}

void Macros::apply(Params& p) const {
    std::array<float, kCount> v{};
    for (size_t m = 0; m < kCount; ++m) v[m] = raw_[m]->load(std::memory_order_relaxed);
    apply(p, v);
}

void Macros::apply(Params& p, const std::array<float, kCount>& v) const {
    bool any = false;
    for (size_t m = 0; m < kCount; ++m) any = any || !juce::exactlyEqual(v[m], 0.0f);
    if (!any) return;
    const auto& table = ParamTable::get();
    const auto& defs = table.defs();
    for (size_t i = 0; i < defs_; ++i) {
        float sum = 0;
        for (size_t m = 0; m < kCount; ++m) sum += v[m] * amt_[i * kCount + m].load(std::memory_order_relaxed);
        if (juce::exactlyEqual(sum, 0.0f)) continue;   // no macro drives this one
        const auto& range = table.range(i);
        const float base = juce::jlimit(defs[i].min, defs[i].max, float(defs[i].get(p)));
        const float n = juce::jlimit(0.0f, 1.0f, range.convertTo0to1(base) + sum);
        defs[i].set(p, double(range.convertFrom0to1(n)));
    }
}

Json Macros::toJson() const {
    const auto& defs = ParamTable::get().defs();
    Json all = Json::array();
    for (size_t m = 0; m < kCount; ++m) {
        Json list = Json::array();
        for (size_t i = 0; i < defs_; ++i)
            if (const float a = amt_[i * kCount + m].load(); !juce::exactlyEqual(a, 0.0f)) {
                Json t = Json::object();
                t.set("id", defs[i].id.toStdString());
                t.set("amt", double(a));
                list.push(std::move(t));
            }
        all.push(std::move(list));
    }
    return all;
}

void Macros::fromJson(const Json& j) {
    clear();
    if (!j.isArray()) return;
    int m = 0;
    for (const auto& list : j.items()) {
        if (m >= kCount) break;
        if (list.isArray())
            for (const auto& t : list.items())
                if (t["id"].isString() && t["amt"].isNumber()) setAmount(m, juce::String(t["id"].asString()), float(t["amt"].asNumber()));
        ++m;
    }
}

void Macros::setNames(const std::array<juce::String, kCount>& names) {
    std::array<juce::String, kCount> clean;
    for (size_t m = 0; m < kCount; ++m) clean[m] = names[m].trim().substring(0, 24);
    if (clean == names_) return;
    names_ = clean;
    ++version_;
}

Json Macros::namesJson() const {
    Json all = Json::array();
    for (const auto& n : names_) all.push(Json(n.toStdString()));
    return all;
}

void Macros::namesFromJson(const Json& j) {
    std::array<juce::String, kCount> names;
    if (j.isArray())
        for (size_t m = 0; m < kCount && m < j.size(); ++m)
            if (j[m].isString()) names[m] = juce::String(j[m].asString());
    setNames(names);
}

}  // namespace wr
