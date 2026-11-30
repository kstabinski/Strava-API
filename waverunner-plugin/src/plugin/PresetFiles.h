// Your presets, one file each, as Serum and Vital keep them: Documents/Waverunner/Presets/<name>.waverunner.
//
// A file is JSON: {"format": "waverunner-preset", "version": 1, "name", "author", "category",
// "notes", "patch": {...}, "macros": {map, values, names}, "activity": {"id": "eugene"} or
// {"label", "km", "track": {...}}}. A preset made on your own GPX carries the track, so sending the
// file sends everything; dropping one on the window imports it into the folder.
#pragma once

#include <juce_core/juce_core.h>

#include "core/Json.h"

namespace wr {

struct PresetFiles {
    static juce::File folder();
    static juce::File& folderOverride();   // tests point this somewhere temporary

    // Every preset in the folder, as one JSON object {name: preset}.
    static Json all();
    // Writes (or replaces) the preset with this name. Returns an error, or "".
    static juce::String save(const juce::String& name, const Json& preset);
    // Moves its file to the trash (false if there's none).
    static bool remove(const juce::String& name);
    static juce::File fileFor(const juce::String& name);
    // A preset file's text (dropped on the window): checks it, saves it under its own name (or the
    // file's, with " 2", " 3"... if that's taken by a different preset) and gives back the name.
    static juce::String import(const juce::String& text, const juce::String& fileName, juce::String& name, Json& preset);
    // Presets saved before they were files (in the window's storage, under
    // "waverunner-user-presets"): written out as files once, then taken out of the storage.
    static int migrate(Json& storage);

    static bool valid(const Json& preset) { return preset.isObject() && preset["patch"].isObject(); }
};

}  // namespace wr
