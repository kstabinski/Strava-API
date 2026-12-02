#!/usr/bin/env bash
# Builds the engine for the website: ui/spice-engine.wasm, from src/core and src/wasm.
# Needs clang with the wasm32-wasi target and the WASI C and C++ libraries. On Ubuntu:
#   sudo apt install clang lld wasi-libc libc++-18-dev-wasm32 libc++abi-18-dev-wasm32 libclang-rt-18-dev-wasm32
# On a Mac: brew install llvm lld wasi-libc wasi-runtimes, then run with CXX=$(brew --prefix llvm)/bin/clang++
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
CXX="${CXX:-clang++}"
"$CXX" --target=wasm32-wasi -O3 -std=c++17 -fno-exceptions -ffp-contract=off \
  -I"$here/src" -mexec-model=reactor -Wl,--strip-all -Wl,--export=malloc -Wl,--export=free \
  -Wl,-z,stack-size=1048576 -Wl,--initial-memory=33554432 \
  "$here/src/core/Params.cpp" "$here/src/core/Voice.cpp" "$here/src/core/Fx.cpp" "$here/src/core/Kit.cpp" \
  "$here/src/wasm/api.cpp" "$here/src/wasm/new_delete.cpp" -o "$here/ui/spice-engine.wasm"
echo "ui/spice-engine.wasm: $(wc -c < "$here/ui/spice-engine.wasm") bytes"
