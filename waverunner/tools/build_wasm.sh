#!/usr/bin/env bash
# Builds the engine for the website: web/waverunner-engine.wasm, from the plugin's own C++ core
# (src/core) and its WebAssembly interface (src/wasm). The website plays this; there is no
# JavaScript copy of the engine.
# Needs clang with the wasm32-wasi target and the WASI C and C++ libraries. On Ubuntu:
#   sudo apt install clang lld wasi-libc libc++-18-dev-wasm32 libc++abi-18-dev-wasm32 libclang-rt-18-dev-wasm32
# On a Mac: brew install llvm lld wasi-libc wasi-runtimes, then run with CXX=$(brew --prefix llvm)/bin/clang++
# Or with the wasi-sdk sysroot: WASI_SYSROOT=/path/to/wasi-sysroot (and WASI_RESOURCE_DIR for its builtins).
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
CXX="${CXX:-clang++}"
extra=()
[ -n "${WASI_SYSROOT:-}" ] && extra+=("--sysroot=$WASI_SYSROOT")
[ -n "${WASI_RESOURCE_DIR:-}" ] && extra+=("-resource-dir=$WASI_RESOURCE_DIR")
"$CXX" --target=wasm32-wasi "${extra[@]}" -O3 -std=c++17 -fno-exceptions -ffp-contract=off \
  -I"$here/src" -mexec-model=reactor -Wl,--strip-all -Wl,--export=malloc -Wl,--export=free \
  -Wl,-z,stack-size=1048576 -Wl,--initial-memory=67108864 -Wl,--max-memory=268435456 -Wl,--growable-table \
  "$here/src/core/Json.cpp" "$here/src/core/Params.cpp" "$here/src/core/PatchFields.cpp" "$here/src/core/Track.cpp" \
  "$here/src/core/Tables.cpp" "$here/src/core/Engine.cpp" \
  "$here/src/wasm/api.cpp" "$here/src/wasm/new_delete.cpp" -o "$here/web/waverunner-engine.wasm"
echo "web/waverunner-engine.wasm: $(wc -c < "$here/web/waverunner-engine.wasm") bytes"
