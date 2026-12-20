// Exercise the sketch on a Linux pseudoterminal. No ESP toolchain or board.
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <unistd.h>

uint32_t millis() {
    using namespace std::chrono;
    return (uint32_t)duration_cast<milliseconds>(steady_clock::now().time_since_epoch()).count();
}
struct SerialStub {
    void begin(int baud) { if (baud != 921600) _exit(2); }
    int available() { return 1; }
    int read() {
        uint8_t value;
        if (::read(0, &value, 1) != 1) _exit(3);
        return value;
    }
    void write(const uint8_t *bytes, size_t n) {
        if (::write(1, bytes, n) != (ssize_t)n) _exit(4);
        if (bytes[3] == 'M' && bytes[40] == 2) _exit(0);
    }
} Serial;
#include "BlazeBench/BlazeBench.ino"

int main() {
    setup();
    loop();
}
