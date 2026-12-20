/* C99 test firmware. Diagnostics go to stderr only. */
#include <stdio.h>
#include "BlazeBench/blaze_aux.h"

static BzReceiver receiver;

static int observe(const BzImu *imu, float motors[4]) {
    (void)motors;
    BzSample *gps = &receiver.gps;
    fprintf(stderr, "%u %u %u %u %u %u %u %u %.9g %.9g %.9g %.9g\n",
            imu->sample_ms, receiver.compass.sample_ms, receiver.pressure.sample_ms,
            receiver.range.sample_ms, receiver.range.valid, gps->sample_ms, gps->valid,
            gps->satellites, receiver.compass.values[0], receiver.pressure.values[0],
            receiver.range.values[0], gps->values[0]);
    return imu->sample_ms >= 1000 ? BZ_END : BZ_IDLE;
}

int main(void) {
    uint8_t in[BZ_SIZE], out[BZ_SIZE];
    while (fread(in, 1, BZ_SIZE, stdin) == BZ_SIZE) {
        int action = bz_receive(&receiver, false, observe, in, out);
        if (action < 0 || !receiver.enabled) return 2;
        if (!action) continue;
        if (fwrite(out, 1, BZ_SIZE, stdout) != BZ_SIZE || fflush(stdout)) return 3;
        if (!receiver.session.ready) return 0;
    }
    return 1;
}
