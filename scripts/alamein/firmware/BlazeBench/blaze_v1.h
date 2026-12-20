#ifndef BLAZE_V1_H
#define BLAZE_V1_H

/* Simulation-only C99 / C++11 adapter. No GPIO, timers, motor drivers or allocation.
   Call once per complete 44-byte request. Discard the session on any error. */
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include <math.h>
#include <float.h>

#if FLT_RADIX != 2 || FLT_MANT_DIG != 24 || FLT_MAX_EXP != 128
#error "Blaze v1 requires IEEE binary32 floats"
#endif
typedef char blaze_float_size_check[sizeof(float) == 4 ? 1 : -1];

enum { BZ_SIZE = 44, BZ_IDLE = 0, BZ_VIRTUAL = 1, BZ_END = 2 };
typedef struct {
    uint8_t session[8];
    uint32_t tick;
    bool ready;
} BzSession;

typedef struct {
    uint32_t sample_ms;
    float accel_mps2[3];
    float gyro_radps[3];
} BzImu;

typedef int (*BzController)(const BzImu *imu, float channels[4]);

static inline uint16_t bz_crc(const uint8_t *p) {
    uint16_t c = 0xffff;
    for (int i = 0; i < 42; ++i) {
        c ^= (uint16_t)p[i] << 8;
        for (int j = 0; j < 8; ++j)
            c = (uint16_t)((c << 1) ^ ((c & 0x8000) ? 0x1021 : 0));
    }
    return c;
}

static inline uint32_t bz_word(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static inline bool bz_reply(BzSession *s, bool bench, BzController step,
                            const uint8_t in[BZ_SIZE], uint8_t out[BZ_SIZE]) {
    bool ready = s->ready;
    s->ready = false;
    if (in[0] != 'B' || in[1] != 'Z' || in[2] != 1 || in[41] ||
        bz_crc(in) != (in[42] | ((uint16_t)in[43] << 8))) return false;
    const uint32_t tick = bz_word(in + 12);
    memcpy(out, in, 16);
    memset(out + 16, 0, BZ_SIZE - 16);
    if (in[3] == 'H') {
        if (tick || in[40] != (uint8_t)bench) return false;
        for (int i = 16; i < 40; ++i) if (in[i]) return false;
        memcpy(s->session, in + 4, 8);
        out[3] = 'R';
        out[40] = 0x80u | (uint8_t)bench;
        s->ready = true;
    } else {
        if (in[3] != 'I' || !ready || in[40] || !tick || tick != s->tick + 4u ||
            memcmp(s->session, in + 4, 8)) return false;
        BzImu imu;
        imu.sample_ms = tick;
        for (int i = 0; i < 6; ++i) {
            uint32_t bits = bz_word(in + 16 + 4*i);
            float value;
            memcpy(&value, &bits, 4);
            if (!isfinite(value)) return false;
            if (i < 3) imu.accel_mps2[i] = value;
            else imu.gyro_radps[i - 3] = value;
        }
        float channels[4] = {0};
        const int state = step(&imu, channels);
        if (state < BZ_IDLE || state > BZ_END || (tick == 4 && state != BZ_IDLE)) return false;
        out[3] = 'M';
        out[40] = (uint8_t)state;
        for (int i = 0; i < 4; ++i) {
            float x = channels[i];
            if (!(x >= 0.f && x <= 1.f) || (state != BZ_VIRTUAL && x != 0.f)) return false;
            uint32_t bits;
            memcpy(&bits, &x, 4);
            for (int j = 0; j < 4; ++j) out[16 + 4*i + j] = (uint8_t)(bits >> (8*j));
        }
        s->ready = state != BZ_END;
    }
    s->tick = tick;
    uint16_t crc = bz_crc(out);
    out[42] = (uint8_t)crc;
    out[43] = (uint8_t)(crc >> 8);
    return true;
}
#endif
