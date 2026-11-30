#include "PresetFiles.h"

namespace wr {

namespace {
constexpr const char* kExt = ".waverunner";
constexpr const char* kOldKey = "waverunner-user-presets";

juce::String cleanName(const juce::String& n) { return n.trim().substring(0, 40); }

// The extras a preset can have besides its patch, from a flat object (the window's old storage
// kept the patch's fields at the top level, with macros beside them).
Json fromFlat(const juce::String& name, const Json& flat) {
    Json p = Json::object();
    p.set("format", "waverunner-preset");
    p.set("version", 1);
    p.set("name", name.toStdString());
    Json patch = Json::object();
    for (const auto& [k, v] : flat.members()) {
        if (k == "macros" || k == "activity" || k == "author" || k == "category" || k == "notes") p.set(k, v);
        else patch.set(k, v);
    }
    p.set("patch", patch);
    return p;
}
}  // namespace

juce::File& PresetFiles::folderOverride() { static juce::File f; return f; }

juce::File PresetFiles::folder() {
    if (folderOverride() != juce::File()) return folderOverride();
    return juce::File::getSpecialLocation(juce::File::userDocumentsDirectory).getChildFile("Waverunner").getChildFile("Presets");
}

juce::File PresetFiles::fileFor(const juce::String& name) {
    return folder().getChildFile(juce::File::createLegalFileName(cleanName(name)) + kExt);
}

Json PresetFiles::all() {
    Json out = Json::object();
    for (const auto& f : folder().findChildFiles(juce::File::findFiles, false, juce::String("*") + kExt)) {
        try {
            Json p = Json::parse(f.loadFileAsString().toStdString());
            if (!valid(p)) continue;
            juce::String name = cleanName(juce::String(p["name"].asString()));
            if (name.isEmpty()) name = f.getFileNameWithoutExtension();
            p.set("name", name.toStdString());
            out.set(name.toStdString(), p);
        } catch (const std::exception&) {}   // not a preset: left alone
    }
    return out;
}

juce::String PresetFiles::save(const juce::String& rawName, const Json& preset) {
    const auto name = cleanName(rawName);
    if (name.isEmpty()) return "A preset needs a name.";
    if (!valid(preset)) return "That isn't a Waverunner preset.";
    Json p = preset;
    p.set("format", "waverunner-preset");
    p.set("version", 1);
    p.set("name", name.toStdString());
    const auto f = fileFor(name);
    if (!f.getParentDirectory().createDirectory()) return "Couldn't make the folder " + f.getParentDirectory().getFullPathName();
    if (!f.replaceWithText(juce::String(p.dump()))) return "Couldn't save " + f.getFullPathName();
    return {};
}

bool PresetFiles::remove(const juce::String& name) {
    const auto f = fileFor(name);
    if (!f.existsAsFile()) return false;
    return f.moveToTrash() || f.deleteFile();
}

juce::String PresetFiles::import(const juce::String& text, const juce::String& fileName, juce::String& name, Json& preset) {
    try { preset = Json::parse(text.toStdString()); } catch (const std::exception&) { return "That file isn't a Waverunner preset."; }
    if (!valid(preset)) return "That file isn't a Waverunner preset.";
    juce::String base = cleanName(juce::String(preset["name"].asString()));
    if (base.isEmpty()) base = cleanName(fileName);
    if (base.isEmpty()) base = "Imported";
    name = base;
    // A different preset already has that name: number this one.
    for (int n = 2; fileFor(name).existsAsFile(); ++n) {
        try {
            const Json there = Json::parse(fileFor(name).loadFileAsString().toStdString());
            // Its content, without the name and the file's own fields.
            auto content = [](const Json& j) { Json o = Json::object(); for (const auto& [k, v] : j.members()) if (k != "name" && k != "format" && k != "version") o.set(k, v); return o.dump(); };
            if (content(there) == content(preset)) break;   // the same preset: just load it
        } catch (const std::exception&) {}
        name = cleanName(base.substring(0, 36)) + " " + juce::String(n);
    }
    return save(name, preset);
}

int PresetFiles::migrate(Json& storage) {
    const Json& old = storage[kOldKey];
    if (!old.isString()) return 0;
    int n = 0;
    try {
        const Json map = Json::parse(old.asString());
        for (const auto& [k, v] : map.members()) {
            const juce::String name(k);
            if (!v.isObject() || fileFor(name).existsAsFile()) continue;
            if (save(name, fromFlat(name, v)).isEmpty()) ++n;
        }
    } catch (const std::exception&) {}
    // Kept as a backup under another key, out of the window's way.
    storage.set(std::string(kOldKey) + "-before-files", old);
    Json rest = Json::object();
    for (const auto& [k, v] : storage.members()) if (k != kOldKey) rest.set(k, v);
    storage = rest;
    return n;
}

}  // namespace wr
