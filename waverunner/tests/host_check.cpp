// Loads the built plugin the way a DAW does (through JUCE's VST3 or AU hosting) and checks it:
//
//   wr_host_check <path to Waverunner.vst3 or .component> [--show-editor SECONDS]
//
// --show-editor opens the plugin's window for that long (to look at it or take a screenshot),
// playing a chord. With WR_UI_READY_FILE set to a file path, it also checks the window's page
// loaded and reached the plugin: the plugin writes that file when the page says it's ready.
//
//   - it scans as an instrument with MIDI in, no audio in and stereo out
//   - every parameter has a name, a range and readable values
//   - it plays at 44.1, 48 and 96 kHz and at awkward block sizes (1 to 4096 samples), with
//     finite output, sound when a note plays, and silence once everything has rung out
//   - parameters can be changed from another thread while audio runs (as automation does)
//   - its state saved from one instance restores exactly into another
//   - it can be created and deleted many times without leaking or crashing
#include <atomic>
#include <cmath>
#include <cstdio>
#include <thread>

#include <juce_audio_processors/juce_audio_processors.h>

namespace {
int failures = 0, checks = 0;
#define CHECK(cond, ...)                                                   \
    do {                                                                   \
        ++checks;                                                          \
        if (!(cond)) { ++failures; std::printf("  FAIL line %d: ", __LINE__); std::printf(__VA_ARGS__); std::printf("\n"); } \
    } while (0)

struct Played { double peak = 0; bool finite = true; double tailPeak = 0; };

Played play(juce::AudioPluginInstance& p, double sr, int block) {
    p.setPlayConfigDetails(0, 2, sr, block);
    p.prepareToPlay(sr, block);
    juce::AudioBuffer<float> buf(2, block);
    Played r;
    const int total = int(sr * 4), noteOff = int(sr * 0.8);
    for (int t = 0; t < total; t += block) {
        juce::MidiBuffer midi;
        if (t == 0) { midi.addEvent(juce::MidiMessage::noteOn(1, 57, 0.9f), 0); midi.addEvent(juce::MidiMessage::noteOn(1, 64, 0.7f), 0); }
        if (noteOff >= t && noteOff < t + block) { midi.addEvent(juce::MidiMessage::noteOff(1, 57), noteOff - t); midi.addEvent(juce::MidiMessage::noteOff(1, 64), noteOff - t); }
        buf.clear();
        p.processBlock(buf, midi);
        for (int ch = 0; ch < 2; ++ch)
            for (int i = 0; i < block; ++i) {
                const float v = buf.getSample(ch, i);
                if (!std::isfinite(v)) r.finite = false;
                r.peak = std::max(r.peak, double(std::abs(v)));
                if (t + i > int(sr * 3.5)) r.tailPeak = std::max(r.tailPeak, double(std::abs(v)));
            }
    }
    p.releaseResources();
    return r;
}
}  // namespace

int main(int argc, char** argv) {
    std::setvbuf(stdout, nullptr, _IONBF, 0);
    if (argc < 2) { std::printf("usage: wr_host_check <plugin file> [--show-editor SECONDS]\n"); return 2; }
    const int showFor = argc >= 4 && juce::String(argv[2]) == "--show-editor" ? juce::String(argv[3]).getIntValue() : 0;
    juce::ScopedJuceInitialiser_GUI juce;
    juce::AudioPluginFormatManager formats;
    juce::addDefaultFormatsToManager(formats);
    const juce::String path = juce::File(juce::String(argv[1])).getFullPathName();

    juce::OwnedArray<juce::PluginDescription> found;
    for (auto* f : formats.getFormats()) if (f->fileMightContainThisPluginType(path)) f->findAllTypesForFile(found, path);
    CHECK(found.size() == 1, "found %d plugins in %s", found.size(), path.toRawUTF8());
    if (found.isEmpty()) return 1;
    const auto desc = *found[0];
    std::printf("%s %s by %s (%s)\n", desc.name.toRawUTF8(), desc.version.toRawUTF8(), desc.manufacturerName.toRawUTF8(), desc.pluginFormatName.toRawUTF8());
    CHECK(desc.isInstrument, "not listed as an instrument");

    juce::String error;
    auto make = [&](double sr = 48000, int block = 512) { return formats.createPluginInstance(desc, sr, block, error); };
    auto p = make();
    CHECK(p != nullptr, "couldn't create it: %s", error.toRawUTF8());
    if (!p) return 1;
    CHECK(p->acceptsMidi() && !p->producesMidi(), "MIDI in/out");
    CHECK(p->getTotalNumInputChannels() == 0 && p->getTotalNumOutputChannels() == 2, "channels: %d in, %d out",
          p->getTotalNumInputChannels(), p->getTotalNumOutputChannels());

    std::printf("Parameters\n");
    // JUCE's VST3 wrapper adds hidden, non-automatable parameters that carry MIDI controllers,
    // and a bypass switch. The synth's own are the automatable ones.
    juce::Array<juce::AudioProcessorParameter*> params;
    int hidden = 0;
    for (auto* q : p->getParameters()) { if (q->isAutomatable() && q->getName(64) != "Bypass") params.add(q); else ++hidden; }
    std::printf("  %d automatable, %d others (MIDI controllers and bypass)\n", params.size(), hidden);
    CHECK(params.size() == 204, "%d automatable parameters (the patch's 134, 4 macros, 4 effect slots, Warp's 18, the new effects' 24, the effect settings' 15, Pack and 4 LFO mirrors)", params.size());
    int unnamed = 0, badText = 0;
    for (auto* q : params) {
        if (q->getName(64).isEmpty()) ++unnamed;
        for (float v : {0.0f, 0.37f, 1.0f}) if (q->getText(v, 32).isEmpty()) ++badText;
    }
    CHECK(unnamed == 0 && badText == 0, "%d without names, %d values without text", unnamed, badText);

    std::printf("Playing at different rates and block sizes\n");
    for (double sr : {44100.0, 48000.0, 96000.0})
        for (int block : {1, 32, 441, 512, 4096}) {
            if (block == 1 && sr > 48000) continue;   // slow, and adds nothing
            const auto r = play(*p, sr, block);
            CHECK(r.finite && r.peak > 0.05 && r.peak < 1.0 && r.tailPeak < 1e-4, "%g Hz, %d samples: peak %g, tail %g, finite %d", sr, block, r.peak, r.tailPeak, r.finite);
        }

    std::printf("Parameters changed from another thread while it plays\n");
    {
        p->setPlayConfigDetails(0, 2, 48000, 256);
        p->prepareToPlay(48000, 256);
        std::atomic<bool> stop{false}, finite{true};
        std::thread audio([&] {
            juce::AudioBuffer<float> buf(2, 256);
            int n = 0;
            while (!stop) {
                juce::MidiBuffer midi;
                if (n % 40 == 0) midi.addEvent(juce::MidiMessage::noteOn(1, 48 + n % 24, 0.8f), 3);
                if (n % 40 == 20) midi.addEvent(juce::MidiMessage::allNotesOff(1), 0);
                p->processBlock(buf, midi);
                for (int i = 0; i < 256; ++i) if (!std::isfinite(buf.getSample(0, i))) finite = false;
                ++n;
            }
        });
        juce::Random rnd(7);
        const auto until = juce::Time::getMillisecondCounter() + 3000;
        while (juce::Time::getMillisecondCounter() < until) {
            auto* q = params[rnd.nextInt(params.size())];
            if (q->getName(64) == "Master") continue;
            q->setValueNotifyingHost(rnd.nextFloat());
            juce::Thread::sleep(1);
        }
        stop = true;
        audio.join();
        p->releaseResources();
        CHECK(finite, "non-finite output while parameters changed");
    }

    std::printf("Saving and restoring state\n");
    {
        juce::MemoryBlock saved;
        p->getStateInformation(saved);
        auto q = make();
        q->setStateInformation(saved.getData(), int(saved.getSize()));
        int different = 0;
        // Stepped controls (octave, voices, ...) can hold an in-between 0..1 value from automation;
        // what matters is the value they stand for, so compare the values as the host shows them.
        for (auto* a : params) {
            auto* r = q->getParameters()[a->getParameterIndex()];
            const bool same = a->getCurrentValueAsText() == r->getCurrentValueAsText();   // exactness: the byte check below
            if (!same && ++different <= 6) std::printf("    %s: %s vs %s\n", a->getName(40).toRawUTF8(), a->getCurrentValueAsText().toRawUTF8(), r->getCurrentValueAsText().toRawUTF8());
        }
        CHECK(different == 0, "%d parameters differ after restoring", different);
        juce::MemoryBlock again;
        q->getStateInformation(again);
        CHECK(again == saved, "saving the restored instance gave different data (%zu vs %zu bytes)", again.getSize(), saved.getSize());
    }

    std::printf("Creating and deleting it 20 times\n");
    {
        bool ok = true;
        for (int i = 0; i < 20 && ok; ++i) {
            auto q = make(44100 + i * 1000, 64 << (i % 4));
            ok = q != nullptr;
            if (q && i % 2) { q->prepareToPlay(44100 + i * 1000, 64 << (i % 4)); q->releaseResources(); }
        }
        CHECK(ok, "an instance failed: %s", error.toRawUTF8());
    }

    if (showFor > 0) {
        std::printf("Showing the plugin window for %d s\n", showFor);
        const auto readyFile = juce::SystemStats::getEnvironmentVariable("WR_UI_READY_FILE", {});
        if (readyFile.isNotEmpty()) juce::File(readyFile).deleteFile();
        p->setPlayConfigDetails(0, 2, 48000, 512);
        p->prepareToPlay(48000, 512);
        std::unique_ptr<juce::AudioProcessorEditor> ed(p->createEditorAndMakeActive());
        CHECK(ed != nullptr, "the plugin has no window");
        if (ed) std::printf("  the window opens at %d x %d\n", ed->getWidth(), ed->getHeight());
        if (ed) {
            juce::DocumentWindow w("Waverunner", juce::Colours::black, 0);
            w.setUsingNativeTitleBar(false);   // works without a window manager (CI, virtual displays)
            w.setContentNonOwned(ed.get(), true);
            w.setTopLeftPosition(0, 0);
            w.setVisible(true);
            // Keep the audio going with a chord held, so the displays move.
            std::atomic<bool> stop{false};
            std::thread audio([&] {
                juce::AudioBuffer<float> buf(2, 512);
                for (int n = 0; !stop; ++n) {
                    juce::MidiBuffer midi;
                    if (n == 20) for (int note : {50, 57, 62, 65}) midi.addEvent(juce::MidiMessage::noteOn(1, note, 0.8f), 0);
                    p->processBlock(buf, midi);
                    juce::Thread::sleep(10);
                }
            });
            auto snapshot = [&] { juce::String s; for (auto* q : params) s << q->getValue() << ","; return s; };
            const auto before = snapshot();
            juce::MessageManager::getInstance()->runDispatchLoopUntil(showFor * 1000);
            int changed = 0;
            const auto after = juce::StringArray::fromTokens(snapshot(), ",", ""), was = juce::StringArray::fromTokens(before, ",", "");
            for (int i = 0; i < after.size(); ++i) changed += after[i] != was[i] ? 1 : 0;
            std::printf("  %d parameters changed while the window was open\n", changed);
            if (readyFile.isNotEmpty())
                CHECK(juce::File(readyFile).existsAsFile(), "the window's page never loaded (no ready from it in %d s)", showFor);
            stop = true;
            audio.join();
            w.clearContentComponent();
            p->editorBeingDeleted(ed.get());
        }
        p->releaseResources();
    }

    p.reset();
    std::printf(failures ? "%d of %d checks failed\n" : "All %d checks passed\n", failures ? failures : checks, checks);
    return failures ? 1 : 0;
}
