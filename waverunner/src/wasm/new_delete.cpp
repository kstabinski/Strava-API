// operator new and delete for the WebAssembly build, which has no exceptions: an allocation that
// fails stops the engine instead of throwing.
#include <cstdlib>
#include <new>

void* operator new(std::size_t n) { void* p = std::malloc(n ? n : 1); if (!p) __builtin_trap(); return p; }
void* operator new[](std::size_t n) { return operator new(n); }
void* operator new(std::size_t n, const std::nothrow_t&) noexcept { return std::malloc(n ? n : 1); }
void* operator new[](std::size_t n, const std::nothrow_t&) noexcept { return std::malloc(n ? n : 1); }
void operator delete(void* p) noexcept { std::free(p); }
void operator delete[](void* p) noexcept { std::free(p); }
void operator delete(void* p, std::size_t) noexcept { std::free(p); }
void operator delete[](void* p, std::size_t) noexcept { std::free(p); }

// The C++ library still refers to throwing (vector's length errors, for example). Without
// exceptions, any such error stops the engine.
extern "C" void* __cxa_allocate_exception(std::size_t) { __builtin_trap(); }
extern "C" void __cxa_throw(void*, void*, void (*)(void*)) { __builtin_trap(); }

// Each WebAssembly instance runs on one thread and is never torn down, so thread_local objects
// (Tables.cpp's FFT scratch) never need their destructors registered.
extern "C" int __cxa_thread_atexit(void (*)(void*), void*, void*) { return 0; }
