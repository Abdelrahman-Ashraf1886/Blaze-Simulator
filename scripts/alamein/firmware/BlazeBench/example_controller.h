#ifndef BLAZE_EXAMPLE_CONTROLLER_H
#define BLAZE_EXAMPLE_CONTROLLER_H
/* A small stabiliser for the v1 IMU link (C99 and C++11). Simulation only.
   It levels a tilted Quad X and holds a rough hover from the IMU samples alone.

   Start: resting and disarmed. It waits 1.5 s to settle, then until 2 s averages the accelerometer (which way is up)
   and the gyroscope (bias). In flight the accelerometer reads thrust, not gravity, so the
   up direction is then carried by the gyroscope only. That drifts: this is for short runs,
   not a full attitude estimator. There is no position, altitude or yaw-angle hold.

   Frames: body FLU. Channels: 1 rear right, 2 front right, 3 rear left, 4 front left, with the
   front right and rear left propellers counter-clockwise seen from above.
   The gains are assumptions for the 1 kg bench Quad X; retune them for anything else. */
#include "blaze_v1.h"

#ifndef BLAZE_FLIP_AXIS
#define BLAZE_FLIP_AXIS (-1) /* 0 roll, 1 pitch: deliberately wrong sign, for the scorer test */
#endif

#define EX_DT 0.004f
enum { EX_LEVEL_MS = 1500, EX_ARM_MS = 2000, EX_END_MS = 7000 };

static inline float ex_clamp(float x, float low, float high) {
    return fmaxf(low, fminf(x, high));
}

static inline int example_controller(const BzImu *imu, float channels[4]) {
    static float up[3], bias[3], gravity, climb, collective;
    static int samples;
    const float *a = imu->accel_mps2;
    if (imu->sample_ms == 4) {
        memset(up, 0, sizeof up);
        memset(bias, 0, sizeof bias);
        gravity = climb = 0.f;
        collective = 0.3f;
        samples = 0;
        return BZ_IDLE;
    }
    if (imu->sample_ms >= EX_END_MS) return BZ_END;
    if (imu->sample_ms < EX_ARM_MS) {
        if (imu->sample_ms >= EX_LEVEL_MS) {
            for (int i = 0; i < 3; ++i) {
                up[i] += a[i];
                bias[i] += imu->gyro_radps[i];
            }
            ++samples;
        }
        return BZ_IDLE;
    }
    if (samples) { /* first armed sample: finish the averages */
        gravity = sqrtf(up[0]*up[0] + up[1]*up[1] + up[2]*up[2]) / (float)samples;
        for (int i = 0; i < 3; ++i) {
            up[i] /= gravity * (float)samples;
            bias[i] /= (float)samples;
        }
        samples = 0;
    }

    float w[3];
    for (int i = 0; i < 3; ++i) w[i] = imu->gyro_radps[i] - bias[i];
    /* A world-fixed vector seen from the body turns as d(up)/dt = up x w. */
    const float next[3] = {
        up[0] + (up[1]*w[2] - up[2]*w[1]) * EX_DT,
        up[1] + (up[2]*w[0] - up[0]*w[2]) * EX_DT,
        up[2] + (up[0]*w[1] - up[1]*w[0]) * EX_DT,
    };
    const float length = sqrtf(next[0]*next[0] + next[1]*next[1] + next[2]*next[2]);
    for (int i = 0; i < 3; ++i) up[i] = next[i] / length;

    /* Attitude P gives a rate request, rate P gives a torque command in duty units. */
    float torque[3] = {
        0.025f * (ex_clamp(-6.f * up[1], -3.f, 3.f) - w[0]),
        0.025f * (ex_clamp(6.f * up[0], -3.f, 3.f) - w[1]),
        0.2f * (0.f - w[2]),
    };
    for (int i = 0; i < 3; ++i) torque[i] = ex_clamp(torque[i], -0.08f, 0.08f);
    if (BLAZE_FLIP_AXIS >= 0) torque[BLAZE_FLIP_AXIS % 3] = -torque[BLAZE_FLIP_AXIS % 3];

    /* Collective: integrate the vertical specific force towards a 1 m/s climb for 1 s, then 0. */
    const float vertical = a[0]*up[0] + a[1]*up[1] + a[2]*up[2];
    climb += (vertical - gravity) * EX_DT;
    const float wanted = imu->sample_ms < EX_ARM_MS + 1000 ? 1.f : 0.f;
    const float target = gravity + ex_clamp(3.f * (wanted - climb), -3.f, 3.f);
    collective = ex_clamp(collective + 0.2f * (target - vertical) * EX_DT, 0.15f, 0.55f);

    const float roll = torque[0], pitch = torque[1], yaw = torque[2];
    channels[0] = collective - roll + pitch + yaw; /* rear right, clockwise */
    channels[1] = collective - roll - pitch - yaw; /* front right, counter-clockwise */
    channels[2] = collective + roll + pitch - yaw; /* rear left, counter-clockwise */
    channels[3] = collective + roll - pitch + yaw; /* front left, clockwise */
    for (int i = 0; i < 4; ++i) channels[i] = ex_clamp(channels[i], 0.f, 1.f);
    return BZ_VIRTUAL;
}
#endif
