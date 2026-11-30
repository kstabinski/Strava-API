// Waverunner as a plugin: the host's parameters, MIDI and tempo in, the engine's audio out.
//
// Threads:
//   audio    reads the parameters into a patch every block, plays MIDI at the exact sample,
//            picks up new wavetables when they're ready. Never allocates, frees or waits
//            (except when the host is rendering offline, where it waits for tables).
//   builder  builds wavetables whenever the race or Grain changes (50-80 ms each), and frees
//            whatever the engine has finished with.
//   message  the editor, loading races, presets, saving and restoring the plugin's state.
#pragma once

#include <array>
#include <atomic>
#include <memory>

#include <juce_audio_processors/juce_audio_processors.h>

#include "Macros.h"
#include "ParamTable.h"
#include "core/Engine.h"
#include "core/Tables.h"
#include "core/Track.h"

namespace wr {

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

    // Presets live in the editor's menu rather than as host programs, because some hosts
    // select program 0 after restoring a project, which would overwrite the saved sound.
    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram(int) override {}
    const juce::String getProgramName(int) override { return {}; }
    void changeProgramName(int, const juce::String&) override {}

    void getStateInformation(juce::MemoryBlock&) override;
    void setStateInformation(const void* data, int size) override;

    // ---- message thread ---------------------------------------------------------------------
    Macros& macros() { return macros_; }
    // The window's size, as a scale of the synth's own (1 = 1180 x 900; 0 = not chosen yet). Saved
    // with the project. Message thread.
    double uiScale() const { return uiScale_; }
    void setUiScale(double s) { uiScale_ = s > 0 ? juce::jlimit(0.5, 2.0, s) : 0.0; }
    float macroNow(int m) const { return macroNow_[size_t(m)].load(std::memory_order_relaxed); }   // with LFOs / mod envelope
    // What the engine played in the last block (the knobs plus the macros), for tests.
    const Params& playedParams() const { return params_; }
    juce::AudioProcessorValueTreeState& state() { return state_; }

    const std::vector<Track>& builtInRaces() const { return races_; }
    struct Preset { juce::String name; Json patch; };
    const std::vector<Preset>& presets() const { return presets_; }

    void selectRace(const juce::String& id);                    // one of the built-in races
    bool loadTrack(const Json& track, const std::string& label, double km);   // a GPX activity a preset or project carries
    // A GPX file: loaded, and saved to your activities (ActivityFiles) unless it's there already.
    juce::String loadGpx(const juce::File& file);               // empty on success, else why not
    juce::String loadGpxText(const juce::String& text, const juce::String& fallbackName);
    // Your saved activities (each "" on success, else why not).
    juce::String loadActivity(const juce::String& name);
    juce::String saveActivity(const juce::String& name);        // the GPX activity playing now
    juce::String renameActivity(const juce::String& from, const juce::String& to);
    juce::String deleteActivity(const juce::String& name);
    juce::String raceSaved() const;                             // the saved activity playing now, or ""
    juce::String raceKey() const;                               // "race:<id>" or "gpx"
    juce::String raceLabel() const;
    double raceKm() const;
    bool raceHasMetric(int which) const;                        // 0 heart rate, 1 cadence, 2 pace

    void applyPreset(int index);
    void applyPatch(const Params& p) { writeParams(state_, p); }
    juce::String shareLink() const;                             // a kevinstabinski.com link with this patch
    juce::String applyLink(const juce::String& text);           // a share link or patch JSON; empty on success

    juce::String status() const;                                // for the editor's status line
    juce::String lastError() const { const juce::ScopedLock l(raceLock_); return lastError_; }
    int raceVersion() const { return raceVersion_.load(); }     // changes whenever the race does
    std::shared_ptr<const Track> raceTrack() const { const juce::ScopedLock l(raceLock_); return race_.track; }

    // Notes and wheels from the interface (the on-screen and computer keyboards). Message thread
    // only; the audio thread plays them at the start of its next block.
    enum class UiEvent : uint8_t { NoteOn, NoteOff, AllOff, Bend, Wheel };
    void fromInterface(UiEvent type, int note = 0, float value = 0);
    EngineState engineState() const;                            // last block's position, voices, etc.
    bool keyDown(int note) const;                               // held, by a key or the sustain pedal (any thread)
    float keyVelocity(int note) const { return note >= 0 && note < 128 ? keyVel_[size_t(note)].load(std::memory_order_relaxed) / 127.0f : 0; }   // its last note-on

    // The output, for the window's level meter and spectrogram (any thread).
    static constexpr int kScopeSize = 4096;
    void readScope(float* out, int n) const;                    // the last n samples (L+R)/2, n <= kScopeSize
    std::pair<float, float> takePeaks();                        // highest |L| and |R| since the last call

    // For tests: make the engine's analog drift and noise repeatable, and see whether the
    // engine has the tables for the current race and Grain.
    void reseedForTests(uint32_t seed) { if (engine_) engine_->random().seed(seed); }
    bool tablesReady() const { return tablesCurrent(); }

private:
    struct Race { std::shared_ptr<const Track> track; juce::String key; juce::String saved; };   // saved: its name among your activities
    class Builder;

    void setRace(Race r);
    void adoptTables();                     // audio thread: take finished tables if there are any
    bool tablesCurrent() const;
    void handleMidi(const juce::MidiMessage& m);
    void playInterfaceEvents();
    void render(float* L, float* R, int n);

    juce::AudioProcessorValueTreeState state_;
    ParamReader reader_;
    Macros macros_{state_};
    double uiScale_ = 0;
    Params knobs_ = Params::init();   // the knobs as the host holds them, before the macros
    bool lfoDrivesMacros_ = false;
    std::array<std::atomic<float>, Macros::kCount> macroNow_{};   // the macros' values with their modulation (for the interface)
    void modulate();
    std::vector<Track> races_;
    std::vector<Preset> presets_;

    // The race (message and builder threads).
    mutable juce::CriticalSection raceLock_;
    Race race_;
    std::atomic<int> raceVersion_{0};
    std::atomic<float> grainNow_{0.05f};   // the audio thread's Grain, for the builder
    juce::String lastError_;

    // Finished tables waiting for the audio thread, and what it has finished with.
    juce::SpinLock handoff_;
    struct Pending {
        bool ready = false;
        TableSet tables;
        CurvesPtr curves;
        int raceVersion = -1;
        float grain = -1;
    } pending_;
    Engine::Retired graveyard_;
    juce::WaitableEvent published_;

    // Audio thread.
    std::unique_ptr<Engine> engine_;
    Params params_;
    std::atomic<int> engineRaceVersion_{-1};      // what the engine is playing (read by the editor too)
    std::atomic<float> engineGrain_{-1};
    VoiceMode lastVoices_ = VoiceMode::Poly8;
    bool sustain_ = false;
    std::array<bool, 128> down_{}, held_{};    // keys down; notes kept on by the sustain pedal
    std::array<std::atomic<uint64_t>, 2> keysShown_{};   // down_ | held_ as bits, for the interface
    std::array<std::atomic<uint8_t>, 128> keyVel_{};      // each key's last velocity (0..127), for the interface
    std::array<std::atomic<float>, kScopeSize> scope_{};
    std::atomic<uint32_t> scopeWrite_{0};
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
