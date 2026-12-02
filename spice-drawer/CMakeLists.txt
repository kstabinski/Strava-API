cmake_minimum_required(VERSION 3.22)
project(SpiceDrawer VERSION 0.0.1 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
  set(CMAKE_BUILD_TYPE Release)
endif()

# The engine: no dependencies, shared by the plugin, the tests and the website (tools/build_wasm.sh).
add_library(spice_core STATIC
  src/core/Fx.cpp
  src/core/Kit.cpp
  src/core/Params.cpp
  src/core/Voice.cpp)
target_include_directories(spice_core PUBLIC src)
set_target_properties(spice_core PROPERTIES POSITION_INDEPENDENT_CODE ON)
if(CMAKE_CXX_COMPILER_ID MATCHES "GNU|Clang")
  target_compile_options(spice_core PRIVATE -Wall -Wextra)
  target_compile_options(spice_core PUBLIC -ffp-contract=off)
endif()

enable_testing()
add_executable(sd_core_tests tests/core_tests.cpp)
target_link_libraries(sd_core_tests PRIVATE spice_core)
add_test(NAME core COMMAND sd_core_tests)

# The window's engine in WebAssembly, and the window itself in Chromium (needs Node, Playwright
# and a WebAssembly build of the engine: tools/build_wasm.sh).
find_program(NODE node)
if(NODE)
  add_test(NAME kits COMMAND ${NODE} ${CMAKE_SOURCE_DIR}/tests/kits_test.js)
  execute_process(COMMAND npm root -g OUTPUT_VARIABLE NPM_GLOBAL OUTPUT_STRIP_TRAILING_WHITESPACE ERROR_QUIET)
  execute_process(COMMAND ${CMAKE_COMMAND} -E env NODE_PATH=${NPM_GLOBAL} ${NODE} -e "require('playwright')"
                  RESULT_VARIABLE NO_PLAYWRIGHT OUTPUT_QUIET ERROR_QUIET)
  if(NO_PLAYWRIGHT EQUAL 0)
    add_test(NAME ui-page COMMAND ${NODE} ${CMAKE_SOURCE_DIR}/tests/ui/page_test.js)
    set_tests_properties(ui-page PROPERTIES ENVIRONMENT NODE_PATH=${NPM_GLOBAL})
  endif()
endif()
