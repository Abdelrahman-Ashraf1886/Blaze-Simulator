// Portable controller with stdin/stdout transport. The Python runner handles TCP.
#include "BlazeBench/probe.h"
#include <cstdio>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

int main() {
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
#endif
    BzSession session = {};
    unsigned char request[BZ_SIZE], response[BZ_SIZE];
    while (std::fread(request, 1, BZ_SIZE, stdin) == BZ_SIZE) {
        if (!bz_reply(&session, false, probe, request, response)) return 2;
        if (std::fwrite(response, 1, BZ_SIZE, stdout) != BZ_SIZE || std::fflush(stdout)) return 3;
        if (!session.ready) return 0;
    }
    return 1;
}
