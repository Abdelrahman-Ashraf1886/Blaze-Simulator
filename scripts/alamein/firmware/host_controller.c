/* Host build of the example controller: binary v1 frames on stdin and stdout.
   The same file builds as C99 and as C++11. Use connect.py to reach the engine. */
#include "BlazeBench/example_controller.h"
#include <stdio.h>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif

int main(void) {
#ifdef _WIN32
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
#endif
    BzSession session = {{0}, 0, false};
    unsigned char request[BZ_SIZE], response[BZ_SIZE];
    while (fread(request, 1, BZ_SIZE, stdin) == BZ_SIZE) {
        if (!bz_reply(&session, false, example_controller, request, response)) return 2;
        if (fwrite(response, 1, BZ_SIZE, stdout) != BZ_SIZE || fflush(stdout)) return 3;
        if (!session.ready) return 0;
    }
    return 1;
}
