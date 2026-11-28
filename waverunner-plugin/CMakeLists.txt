cmake_minimum_required(VERSION 3.22)
project(Waverunner VERSION 0.1.0 LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()

# The synth core: no dependencies, shared by the plugin and the tests.
add_library(waverunner_core STATIC
  src/core/Engine.cpp
  src/core/Json.cpp
  src/core/Params.cpp
  src/core/Tables.cpp
  src/core/Track.cpp)
target_include_directories(waverunner_core PUBLIC src)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(waverunner_core PRIVATE -Wall -Wextra)
  # Keep floating point as written (no fused multiply-add), so the parity test can hold the
  # C++ engine to the website's output sample for sample. Never build with -ffast-math.
  target_compile_options(waverunner_core PUBLIC -ffp-contract=off)
endif()

# Command-line renderer: plays a preset on a race into a WAV file.
add_executable(wr_render tools/render.cpp)
target_link_libraries(wr_render PRIVATE waverunner_core)

# Parity test against the website's engine (needs Node.js for the reference renders).
enable_testing()
add_executable(wr_parity tests/parity.cpp)
target_link_libraries(wr_parity PRIVATE waverunner_core)
find_program(NODE node)
if(NODE)
  add_test(NAME reference COMMAND ${NODE} ${CMAKE_SOURCE_DIR}/tests/reference.js ${CMAKE_BINARY_DIR}/ref)
  add_test(NAME parity COMMAND wr_parity ${CMAKE_SOURCE_DIR}/data ${CMAKE_BINARY_DIR}/ref)
  set_tests_properties(reference PROPERTIES FIXTURES_SETUP ref)
  set_tests_properties(parity PROPERTIES FIXTURES_REQUIRED ref)
endif()
