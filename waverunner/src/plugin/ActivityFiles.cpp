#include "ActivityFiles.h"

#include "Gpx.h"

namespace wr {

namespace {
constexpr const char* kExt = ".waverunner-activity";

bool sameName(const juce::String& a, const juce::String& b) { return a.equalsIgnoreCase(b); }
juce::File activityFile(const juce::String& name) {
    return ActivityFiles::folder().getChildFile(juce::File::createLegalFileName(ActivityFiles::cleanName(name)) + kExt);
}
}  // namespace

juce::File& ActivityFiles::folderOverride() { static juce::File f; return f; }

juce::File ActivityFiles::folder() {
    if (folderOverride() != juce::File()) return folderOverride();
    return juce::File::getSpecialLocation(juce::File::userDocumentsDirectory).getChildFile("Waverunner").getChildFile("Activities");
}

juce::StringArray ActivityFiles::names() {
    juce::StringArray out;
    for (const auto& f : folder().findChildFiles(juce::File::findFiles, false, "*"))
        if (f.hasFileExtension(kExt) || f.hasFileExtension(".gpx")) out.addIfNotAlreadyThere(f.getFileNameWithoutExtension(), true);
    out.sortNatural();
    return out;
}

juce::File ActivityFiles::fileFor(const juce::String& rawName) {
    const auto name = cleanName(rawName);
    if (name.isEmpty()) return {};
    for (const auto& f : folder().findChildFiles(juce::File::findFiles, false, "*"))
        if ((f.hasFileExtension(kExt) || f.hasFileExtension(".gpx")) && sameName(f.getFileNameWithoutExtension(), juce::File::createLegalFileName(name)))
            return f;
    return activityFile(name);
}

juce::String ActivityFiles::freeName(const juce::String& rawName) {
    const auto base = cleanName(rawName).isEmpty() ? juce::String("My activity") : cleanName(rawName);
    juce::String name = base;
    for (int n = 2; fileFor(name).existsAsFile(); ++n) name = base + " " + juce::String(n);
    return name;
}

juce::String ActivityFiles::save(const juce::String& rawName, const Track& track) {
    const auto name = cleanName(rawName);
    if (name.isEmpty()) return "An activity needs a name.";
    if (fileFor(name).existsAsFile()) return "You already have an activity called \"" + name + "\".";
    Json a = Json::object();
    a.set("format", "waverunner-activity");
    a.set("version", 1);
    a.set("name", name.toStdString());
    a.set("km", track.km);
    a.set("track", encodeTrack(track));
    const auto f = activityFile(name);
    if (!f.getParentDirectory().createDirectory()) return "Couldn't make the folder " + f.getParentDirectory().getFullPathName();
    if (!f.replaceWithText(juce::String(a.dump()))) return "Couldn't save " + f.getFullPathName();
    return {};
}

juce::String ActivityFiles::find(const Track& track) {
    const std::string want = encodeTrack(track).dump();
    for (const auto& f : folder().findChildFiles(juce::File::findFiles, false, juce::String("*") + kExt)) {
        try {
            const Json a = Json::parse(f.loadFileAsString().toStdString());
            if (a["track"].isObject() && a["track"].dump() == want) return f.getFileNameWithoutExtension();
        } catch (const std::exception&) {}
    }
    return {};
}

juce::String ActivityFiles::load(const juce::String& name, Track& out) {
    const auto f = fileFor(name);
    if (!f.existsAsFile()) return "There's no activity called \"" + name + "\" any more.";
    try {
        if (f.hasFileExtension(".gpx")) {
            if (f.getSize() > 64 * 1024 * 1024) return "That file is too big to be a GPX track.";
            Track t = parseGpx(f.loadFileAsString());
            const Route route = resample(t.lat, t.lng, t.alt);   // throws for tracks under 50 m
            out = decodeTrack(encodeTrack(t));
            out.km = std::round(route.total / 10) / 100;
        } else {
            const Json a = Json::parse(f.loadFileAsString().toStdString());
            if (!a["track"].isObject()) return "\"" + name + "\" isn't a Waverunner activity.";
            out = decodeTrack(a["track"]);
            out.km = a["km"].isNumber() ? a["km"].asNumber() : 0;
        }
    } catch (const std::exception& e) {
        return "\"" + name + "\" couldn't be read: " + juce::String(e.what());
    }
    out.id = "gpx";
    out.label = f.getFileNameWithoutExtension().toStdString();
    if (out.lat.size() < 2 || out.lat.size() != out.lng.size() || out.lat.size() != out.alt.size()) return "\"" + name + "\" has no track.";
    return {};
}

juce::String ActivityFiles::rename(const juce::String& from, const juce::String& rawTo) {
    const auto to = cleanName(rawTo);
    if (to.isEmpty()) return "An activity needs a name.";
    const auto f = fileFor(from);
    if (!f.existsAsFile()) return "There's no activity called \"" + from + "\" any more.";
    const auto target = f.getSiblingFile(juce::File::createLegalFileName(to) + f.getFileExtension());
    if (!sameName(juce::File::createLegalFileName(to), f.getFileNameWithoutExtension()) && fileFor(to).existsAsFile())
        return "You already have an activity called \"" + to + "\".";
    if (f.hasFileExtension(kExt)) {
        try {
            Json a = Json::parse(f.loadFileAsString().toStdString());
            a.set("name", to.toStdString());
            if (!f.replaceWithText(juce::String(a.dump()))) return "Couldn't rename " + f.getFullPathName();
        } catch (const std::exception&) {}
    }
    if (f.getFullPathName() == target.getFullPathName()) return {};
    // Only the capitals changing: on a Mac or Windows disk that's the same file (and JUCE says so),
    // so it goes by way of another name.
    if (f == target) {
        const auto step = f.getNonexistentSibling(false).getSiblingFile(f.getFileNameWithoutExtension() + " (renaming)" + f.getFileExtension());
        if (!f.moveFileTo(step) || !step.moveFileTo(target)) return "Couldn't rename " + f.getFullPathName();
        return {};
    }
    if (!f.moveFileTo(target)) return "Couldn't rename " + f.getFullPathName();
    return {};
}

bool ActivityFiles::remove(const juce::String& name) {
    const auto f = fileFor(name);
    if (!f.existsAsFile()) return false;
    return f.moveToTrash() || f.deleteFile();
}

}  // namespace wr
