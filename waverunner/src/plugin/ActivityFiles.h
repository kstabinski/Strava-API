// Your own activities, one file each, beside the presets: Documents/Waverunner/Activities.
//
// A file is <name>.waverunner-activity, JSON: {"format": "waverunner-activity", "version": 1,
// "name", "km", "track": {...}} (the track as a project stores it, so it sounds the same every
// time). A GPX file put in the folder by hand is listed too, under its file's name. Loading a GPX
// saves it here; an activity a preset carries can be saved here; any can be renamed or deleted.
#pragma once

#include <juce_core/juce_core.h>

#include "core/Json.h"
#include "core/Track.h"

namespace wr {

struct ActivityFiles {
    static juce::File folder();
    static juce::File& folderOverride();   // tests point this somewhere temporary

    // Every activity in the folder, by name (sorted, case-insensitively).
    static juce::StringArray names();
    // Its file (an activity file, or a GPX file of that name), or a nonexistent one.
    static juce::File fileFor(const juce::String& name);
    // Saves a track under this name (an error if one of that name exists). Returns an error, or "".
    static juce::String save(const juce::String& name, const Track& track);
    // The name, or the first of "name 2", "name 3"... that isn't taken.
    static juce::String freeName(const juce::String& name);
    // The saved activity with exactly this track, or "".
    static juce::String find(const Track& track);
    // Reads one: an activity file's track, or a GPX file parsed (and stored at a project's
    // precision). Returns an error, or "".
    static juce::String load(const juce::String& name, Track& out);
    static juce::String rename(const juce::String& from, const juce::String& to);
    static bool remove(const juce::String& name);   // to the trash

    static juce::String cleanName(const juce::String& n) { return n.trim().substring(0, 60); }
};

}  // namespace wr
