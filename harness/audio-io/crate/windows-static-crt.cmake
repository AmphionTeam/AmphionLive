# Links the C runtime statically into C dependencies built with CMake (Opus), to match
# the sidecar's `-C target-feature=+crt-static` on Windows. scripts/stage-audio-platform.mjs
# passes this file as the CMake toolchain file for the MSVC target.
set(OPUS_STATIC_RUNTIME ON CACHE BOOL "" FORCE)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded" CACHE STRING "" FORCE)
