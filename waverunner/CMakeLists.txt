cmake_minimum_required(VERSION 3.22)
# The version: raising it and pushing to main publishes a new release (.github/workflows/waverunner.yml).
project(Waverunner VERSION 1.1.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()
# Windows: the C++ runtime is built in, so the plugin needs no Visual C++ redistributable.
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")
# Symbols in a release build (CI turns this on, so a crash in the tests names its functions).
option(WR_DEBUG_INFO "Build release binaries with debug symbols" OFF)
if(WR_DEBUG_INFO AND MSVC)
  add_compile_options(/Zi)
  add_link_options(/DEBUG /OPT:REF /OPT:ICF)
endif()

# The synth core: no dependencies, shared by the plugin and the tests.
add_library(waverunner_core STATIC
  src/core/Engine.cpp
  src/core/Json.cpp
  src/core/Params.cpp
  src/core/PatchFields.cpp
  src/core/Tables.cpp
  src/core/Track.cpp)
target_include_directories(waverunner_core PUBLIC src)
set_target_properties(waverunner_core PROPERTIES POSITION_INDEPENDENT_CODE ON)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(waverunner_core PRIVATE -Wall -Wextra)
  # Keep floating point as written (no fused multiply-add), so the parity test can hold the
  # native build to the website's WebAssembly build sample for sample. Never build with -ffast-math.
  target_compile_options(waverunner_core PUBLIC -ffp-contract=off)
endif()

# Command-line renderer: plays a factory preset on an activity into a WAV file.
add_executable(wr_render tools/render.cpp)
target_link_libraries(wr_render PRIVATE waverunner_core)

# Parity test: this native core against the same core compiled to WebAssembly, which the website
# plays (web/waverunner-engine.wasm, from tools/build_wasm.sh; needs Node.js to run it).
enable_testing()
add_executable(wr_parity tests/parity.cpp)
target_link_libraries(wr_parity PRIVATE waverunner_core)
find_program(NODE node)
if(NODE)
  add_test(NAME reference COMMAND ${NODE} ${CMAKE_SOURCE_DIR}/tests/reference.js ${CMAKE_BINARY_DIR}/ref)
  add_test(NAME parity COMMAND wr_parity ${CMAKE_SOURCE_DIR}/data ${CMAKE_BINARY_DIR}/ref)
  set_tests_properties(reference PROPERTIES FIXTURES_SETUP ref)
  set_tests_properties(parity PROPERTIES FIXTURES_REQUIRED ref)
  # The plugin's interface page in a browser, with a stand-in for the plugin (needs Playwright).
  execute_process(COMMAND npm root -g OUTPUT_VARIABLE NPM_GLOBAL OUTPUT_STRIP_TRAILING_WHITESPACE ERROR_QUIET)
  execute_process(COMMAND ${CMAKE_COMMAND} -E env NODE_PATH=${NPM_GLOBAL} ${NODE} -e "require('playwright')"
                  RESULT_VARIABLE NO_PLAYWRIGHT OUTPUT_QUIET ERROR_QUIET)
  if(NO_PLAYWRIGHT EQUAL 0)
    add_test(NAME ui-page COMMAND ${NODE} ${CMAKE_SOURCE_DIR}/tests/ui/page_test.js)
    set_tests_properties(ui-page PROPERTIES ENVIRONMENT NODE_PATH=${NPM_GLOBAL})
  endif()
endif()

# ---- the plugin (JUCE) ---------------------------------------------------------------------
# JUCE is downloaded at a pinned version. To use a copy you already have:
#   cmake -S . -B build -DFETCHCONTENT_SOURCE_DIR_JUCE=/path/to/JUCE
option(WR_PLUGIN "Build the plugin (downloads JUCE)" ON)
if(WR_PLUGIN)
  include(FetchContent)
  FetchContent_Declare(JUCE
    GIT_REPOSITORY https://github.com/juce-framework/JUCE.git
    GIT_TAG 8.0.17-security
    GIT_SHALLOW TRUE)
  FetchContent_MakeAvailable(JUCE)

  set(WR_FORMATS VST3)
  if(APPLE)
    list(APPEND WR_FORMATS AU)
  endif()
  # On a Mac, the build copies the plugin into ~/Library/Audio/Plug-Ins so Ableton finds it.
  option(WR_COPY_PLUGIN "Copy the built plugin to the system plugin folder" ${APPLE})

  juce_add_plugin(Waverunner
    PRODUCT_NAME "Waverunner"
    VERSION ${PROJECT_VERSION}
    COMPANY_NAME "Kev's Kitchen"
    COMPANY_WEBSITE "https://kevinstabinski.com"
    BUNDLE_ID com.kevskitchen.waverunner
    PLUGIN_MANUFACTURER_CODE Kevk
    PLUGIN_CODE Wvrn
    FORMATS ${WR_FORMATS}
    IS_SYNTH TRUE
    NEEDS_MIDI_INPUT TRUE
    NEEDS_MIDI_OUTPUT FALSE
    IS_MIDI_EFFECT FALSE
    EDITOR_WANTS_KEYBOARD_FOCUS TRUE   # for typing names and values in the window
    NEEDS_WEB_BROWSER TRUE
    NEEDS_WEBVIEW2 TRUE                # Windows: Edge's WebView2, linked in (see the README)
    VST3_CATEGORIES Instrument Synth
    AU_MAIN_TYPE kAudioUnitType_MusicDevice
    COPY_PLUGIN_AFTER_BUILD ${WR_COPY_PLUGIN})

  # Built in: the activities, the factory presets, and the window: the plugin's page (ui/) and the
  # synth interface it shares with the website (web/). Every file needs a different name: the
  # page asks for them by name.
  file(GLOB WR_PRESETS CONFIGURE_DEPENDS ${CMAKE_SOURCE_DIR}/presets/*.waverunner)
  juce_add_binary_data(WaverunnerData SOURCES
    data/waverunner.json ${WR_PRESETS}
    ui/index.html ui/host.js ui/plugin.css ui/base.css ui/logo-font.css
    ui/explainer.js ui/macros.js ui/tooltips.js ui/route3d.js
    ui/fonts/figtree.woff2 ui/fonts/dm-serif-display.woff2 ui/fonts/OFL-Figtree.txt ui/fonts/OFL-DMSerifDisplay.txt
    web/waverunner.css web/synth-section.html web/explainer.html
    web/waverunner-core.js web/waverunner-synth-ui.js web/waverunner-tables.js
    web/waverunner-engine.js web/waverunner-engine.wasm)
  set_target_properties(WaverunnerData PROPERTIES POSITION_INDEPENDENT_CODE ON)

  target_sources(Waverunner PRIVATE
    src/plugin/ActivityFiles.cpp
    src/plugin/Gpx.cpp
    src/plugin/Macros.cpp
    src/plugin/ParamTable.cpp
    src/plugin/PluginProcessor.cpp
    src/plugin/PresetFiles.cpp
    src/plugin/UiBridge.cpp
    src/plugin/WebEditor.cpp)
  target_include_directories(Waverunner PRIVATE src/plugin)
  target_compile_definitions(Waverunner PUBLIC
    JUCE_WEB_BROWSER=1          # the window is a web view
    JUCE_USE_CURL=0
    JUCE_VST3_CAN_REPLACE_VST2=0
    JUCE_REPORT_APP_USAGE=0
    $<$<PLATFORM_ID:Windows>:JUCE_USE_WIN_WEBVIEW2_WITH_STATIC_LINKING=1>)
  target_link_libraries(Waverunner
    PRIVATE WaverunnerData waverunner_core juce::juce_audio_utils
    PUBLIC juce::juce_recommended_config_flags juce::juce_recommended_lto_flags juce::juce_recommended_warning_flags)

  # Tests of the plugin layer: parameters, MIDI timing, state, presets, activities, the bridge.
  # It links the plugin's shared code (JUCE already compiled in) and borrows its JUCE settings.
  add_executable(wr_plugin_tests tests/plugin_tests.cpp)
  target_include_directories(wr_plugin_tests PRIVATE src/plugin $<TARGET_PROPERTY:Waverunner,INCLUDE_DIRECTORIES>)
  target_compile_definitions(wr_plugin_tests PRIVATE $<TARGET_PROPERTY:Waverunner,COMPILE_DEFINITIONS>)
  target_link_libraries(wr_plugin_tests PRIVATE Waverunner WaverunnerData waverunner_core juce::juce_recommended_config_flags)
  if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
    juce_link_with_embedded_linux_subprocess(wr_plugin_tests)   # the web view's helper process, as in the plugin
  endif()
  add_test(NAME plugin COMMAND wr_plugin_tests)

  # A small host that loads the built plugin like a DAW does and checks it.
  # AU hosting goes through PLUGINHOST_AU, not a plain define, so that on a Mac it also links the
  # framework it needs (CoreAudioKit). VST3 hosting needs no extra frameworks.
  juce_add_console_app(wr_host_check PRODUCT_NAME "wr_host_check" PLUGINHOST_AU TRUE)
  target_sources(wr_host_check PRIVATE tests/host_check.cpp)
  target_compile_definitions(wr_host_check PRIVATE JUCE_PLUGINHOST_VST3=1 JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0 JUCE_MODAL_LOOPS_PERMITTED=1)
  target_link_libraries(wr_host_check PRIVATE juce::juce_audio_processors juce::juce_gui_basics juce::juce_recommended_config_flags)
  add_dependencies(wr_host_check Waverunner_VST3)
  add_test(NAME host-vst3 COMMAND wr_host_check "$<GENEX_EVAL:$<TARGET_PROPERTY:Waverunner_VST3,JUCE_PLUGIN_ARTEFACT_FILE>>")
  if(APPLE)
    add_dependencies(wr_host_check Waverunner_AU)
    add_test(NAME host-au COMMAND wr_host_check "$<GENEX_EVAL:$<TARGET_PROPERTY:Waverunner_AU,JUCE_PLUGIN_ARTEFACT_FILE>>")
  endif()
endif()
