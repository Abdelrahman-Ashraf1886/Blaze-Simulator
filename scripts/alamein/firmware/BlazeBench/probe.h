#ifndef BLAZE_PROBE_H
#define BLAZE_PROBE_H
#include "blaze_v1.h"

/* Short simulated response probe only. Replace with your controller callback.
   Reset its integrators and any estimator state on sample_ms == 4. */
static inline int probe(const BzImu *imu, float channels[4]) {
    if (imu->sample_ms == 4) return BZ_IDLE;
    if (imu->sample_ms >= 200) return BZ_END;
    float value = 0.34f - 0.015f * imu->accel_mps2[2];
    value = fmaxf(0.f, fminf(value, 0.5f));
    for (int i = 0; i < 4; ++i) channels[i] = value;
    return BZ_VIRTUAL;
}
#endif
