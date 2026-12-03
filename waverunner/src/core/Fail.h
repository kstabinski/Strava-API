// Reporting an error the caller can show: a std::runtime_error in the plugin and the tests. The
// WebAssembly build has no exceptions, so there it stops the engine instead; the page catches
// that and falls back (see web/waverunner-tables.js).
#pragma once

#include <stdexcept>
#include <string>

namespace wr {

[[noreturn]] inline void fail(const std::string& what) {
#if defined(__wasm__) && !defined(__cpp_exceptions)
    (void)what;
    __builtin_trap();
#else
    throw std::runtime_error(what);
#endif
}

}  // namespace wr
