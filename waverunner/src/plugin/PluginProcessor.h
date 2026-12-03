// Waverunner as a plugin: the host's parameters, MIDI and tempo in, the engine's audio out.
//
// Threads:
//   audio    reads the parameters into a patch every block, plays MIDI at the exact sample,
//            picks up new wavetables when they're ready. Never allocates, frees or waits
//            (except when the host is rendering offline, where it waits for tables).
//   builder  builds wavetables whenever the activity or Grain changes (50-80 ms each), and frees
//            whatever the engine has finished with.
//   message  the window, activities, presets, saving and restoring the plugin's state.
#pragma once

#include <array>
#include <atomic>
#include <memory>
#include <vector>

#include <juce_audio_processors/juce_audio_processors.h>

#include "Macros.h"
#include "ParamTable.h"
#include "core/Engine.h"
#include "core/Tables.h"
#include "core/Track.h"

namespace wr {

// The activity the oscillators are made from: one of the built-in ones (builtIn is its id), or
// your own (builtIn is empty; saved is its name among your activities, or empty if it isn't one).
struct Activity {
    std::shared_ptr<const Track> track;
    juce::String builtIn, saved;
    juce::String label() const { return saved.isNotEmpty() ? saved : track ? juce::String(track->label) : juce::String(); }
};

class WaverunnerProcessor : public juce::AudioProcessor {
public:
    WaverunnerProcessor();
    ~WaverunnerProcessor() override;

    // ---- AudioProcessor --------------------------------------------------------------------
    void prepareToPlay(double sampleRate, int maxBlock) override;
    void releaseResources() override {}
    bool isBusesLayoutSupported(const BusesLayout& layouts) const override;
    void processBlock(juce::AudioBuffer<float>&, juce::MidiBuffer&) override;
    using AudioProcessor::processBlock;

    juce::AudioProcessorEditor* createEditor() override;
    bool hasEditor() const override { return true; }
    const juce::String getName() const override { return "Waverunner"; }
    bool acceptsMidi() const override { return true; }
    bool producesMidi() const override { return false; }
    bool isMidiEffect() const override { return false; }
    double getTailLengthSeconds() const override { return 8.0; }

    // Presets live in the window's menu rather than as host programs, because some hosts select
    // program 0 after restoring a project, which would overwrite the saved sound.
    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram(int) override {}
    const juce::String getProgramName(int) override { return {}; }
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock&) override;
    void setStateInformation(const void* data, int size) override;

    // ---- message thread ---------------------------------------------------------------------
    juce::AudioProcessorValueTreeState& state() { return state_; }
    Macros& macros() { return macros_; }
    float macroNow(int m) const { return macroNow_[size_t(m)].load(std::memory_order_relaxed); }   // with LFOs / mod envelope
    // The window's size, as a scale of the synth's own (1 = 1400 x 900; 0 = not chosen yet).
    double uiScale() const { return uiScale_; }
    void setUiScale(double s) { uiScale_ = s > 0 ? juce::jlimit(0.5, 2.0, s) : 0.0; }
    // The preset the window's menu shows (its value, "b:Name" or "u:Name"; empty for none),
    // kept with the project so the menu shows it again when the window or the project reopens.
    juce::String presetShown() const { const juce::SpinLock::ScopedLockType l(presetLock_); return presetShown_; }
    void setPresetShown(const juce::String& v) { const juce::SpinLock::ScopedLockType l(presetLock_); presetShown_ = v.substring(0, 200); }

    // The factory presets (presets/*.waverunner, built in), in menu order: preset files as JSON.
    const std::vector<Json>& factoryPresets() const { return factory_; }
    // A preset file: its patch, its macros (none if it has none) and its activity.
    void applyPreset(const Json& preset);

    // Activities. Each juce::String result is empty on success, else why not.
    const std::vector<Track>& builtInActivities() const { return builtIn_; }
    void selectBuiltIn(const juce::String& id);
    bool loadTrack(const Json& track, const std::string& label, double km);   // one a preset or project carries
    juce::String loadGpx(const juce::File& file);                              // and saves it to your activities
    juce::String loadGpxText(const juce::String& text, const juce::String& fallbackName);
    juce::String loadActivity(const juce::String& name);                       // your saved activities
    juce::String saveActivity(const juce::String& name);                       // the one playing (your own)
    juce::String renameActivity(const juce::String& from, const juce::String& to);
    juce::String deleteActivity(const juce::String& name);
    Activity activity() const { const juce::ScopedLock l(activityLock_); return activity_; }
    int activityVersion() const { return activityVersion_.load(); }   // changes whenever the activity does
    juce::String lastError() const { const juce::ScopedLock l(activityLock_); return lastError_; }

    // Notes and wheels from the window's keyboard. Message thread only; the audio thread plays them
    // at the start of its next block.
    enum class UiEvent : uint8_t { NoteOn, NoteOff, AllOff, Bend, Wheel };
    void fromInterface(UiEvent type, int note = 0, float value = 0);
    EngineState engineState() const;                            // last block's position, voices, etc.
    bool keyDown(int note) const;                               // held, by a key or the sustain pedal (any thread)
    float keyVelocity(int note) const { return note >= 0 && note < 128 ? keyVel_[size_t(note)].load(std::memory_order_relaxed) / 127.0f : 0; }   // its last note-on
    std::pair<float, float> takePeaks();                        // the output's highest |L| and |R| since the last call (any thread)

    // ---- for tests ---------------------------------------------------------------------------
    const Params& playedParams() const { return params_; }     // the knobs plus the macros, last block
    void reseedForTests(uint32_t seed) { if (engine_) engine_->random().seed(seed); }
    bool tablesReady() const { return tablesCurrent(); }

private:
    class Builder;

    void setActivity(Activity a);
    void adoptTables(bool currentOnly = false);   // audio thread: take finished tables if there are any
    bool tablesCurrent() const;
    void handleMidi(const juce::MidiMessage& m);
    void playInterfaceEvents();
    void modulate();
    void render(float* L, float* R, int n);

    juce::AudioProcessorValueTreeState state_;
    ParamReader reader_;
    Macros macros_{state_};
    double uiScale_ = 0;
    mutable juce::SpinLock presetLock_;
    juce::String presetShown_;
    Params knobs_ = Params::init();   // the knobs as the host holds them, before the macros
    bool lfoDrivesMacros_ = false;
    std::array<std::atomic<float>, Macros::kCount> macroNow_{};   // the macros' values with their modulation (for the window)
    std::vector<Track> builtIn_;
    std::vector<Json> factory_;

    // The activity (message and builder threads).
    mutable juce::CriticalSection activityLock_;
    Activity activity_;
    std::atomic<int> activityVersion_{0};
    std::atomic<float> grainNow_{0.05f};   // the audio thread's Grain, for the builder
    juce::String lastError_;

    // Finished tables waiting for the audio thread, and what it has finished with.
    juce::SpinLock handoff_;
    struct Pending {
        bool ready = false;
        TableSet tables;
        CurvesPtr curves;
        int activityVersion = -1;
        float grain = -1;
    } pending_;
    Engine::Retired graveyard_;
    juce::WaitableEvent published_;

    // Audio thread.
    std::unique_ptr<Engine> engine_;
    Params params_;
    std::atomic<int> engineActivityVersion_{-1};   // what the engine is playing
    std::atomic<float> engineGrain_{-1};
    VoiceMode lastVoices_ = VoiceMode::Poly8;
    bool sustain_ = false;
    std::array<bool, 128> down_{}, held_{};    // keys down; notes kept on by the sustain pedal
    std::array<std::atomic<uint64_t>, 2> keysShown_{};   // down_ | held_ as bits, for the window
    std::array<std::atomic<uint8_t>, 128> keyVel_{};      // each key's last velocity (0..127), for the window
    std::atomic<float> peakL_{0}, peakR_{0};
    mutable juce::SpinLock stateLock_;
    EngineState shown_;

    std::unique_ptr<Builder> builder_;

    struct Queued { UiEvent type; int note; float value; };
    juce::AbstractFifo uiFifo_{256};
    std::array<Queued, 256> uiQueue_{};

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR(WaverunnerProcessor)
};

}  // namespace wr
