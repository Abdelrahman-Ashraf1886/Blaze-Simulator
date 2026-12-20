#ifndef BLAZE_AUX_H
#define BLAZE_AUX_H

#include "blaze_v1.h"

/* Optional v1 slow-sensor batches. Receiver time is the following IMU tick.
   Zero sample_ms means this sensor has never reported in the current session. */
typedef struct {
    uint32_t sample_ms;
    float values[6];
    uint8_t valid, satellites;
} BzSample;

typedef struct {
    BzSession session;
    BzSample compass, pressure, range, gps;
    uint8_t enabled, pending;
} BzReceiver;

static inline void bz_seal(uint8_t data[BZ_SIZE]) {
    uint16_t crc = bz_crc(data);
    data[42] = (uint8_t)crc;
    data[43] = (uint8_t)(crc >> 8);
}

/* Pass one complete packet at a time, with distinct input and output buffers.
   Return 1 to send a reply, 0 for an auxiliary packet, -1 to abort.
   The callback may read the receiver's samples during its IMU step. */
static inline int bz_receive(BzReceiver *r, bool bench, BzController step,
                             const uint8_t in[BZ_SIZE], uint8_t out[BZ_SIZE]) {
    const uint8_t kind = in[3];
    if (kind == 'H') memset(r, 0, sizeof(*r));
    bool ready = r->session.ready;
    r->session.ready = false;
    if (in[0] != 'B' || in[1] != 'Z' || in[2] != 1 ||
        bz_crc(in) != (in[42] | ((uint16_t)in[43] << 8))) return -1;

    if (kind != 'H' && (!ready || memcmp(in + 4, r->session.session, 8))) return -1;
    if (kind == 'H' || kind == 'I') {
        uint8_t plain[BZ_SIZE];
        memcpy(plain, in, BZ_SIZE);
        if (kind == 'H') {
            r->enabled = in[40] & 2u;
            plain[40] &= (uint8_t)~2u;
        } else {
            if (in[40] != r->pending) return -1;
            plain[40] = 0;
        }
        bz_seal(plain);
        r->session.ready = ready;
        if (!bz_reply(&r->session, bench, step, plain, out)) return -1;
        if (kind == 'H') {
            out[40] |= r->enabled;
            bz_seal(out);
        }
        r->pending = 0;
        return 1;
    }

    if (!r->enabled || in[40] > 1 || (kind != 'G' && in[41])) return -1;
    BzSample *slot;
    uint8_t bit;
    switch (kind) {
    case 'C': slot = &r->compass; bit = 1; break;
    case 'P': slot = &r->pressure; bit = 2; break;
    case 'D': slot = &r->range; bit = 4; break;
    case 'G': slot = &r->gps; bit = 8; break;
    default: return -1;
    }
    uint32_t sample = bz_word(in + 12);
    if ((r->pending & bit) || sample <= slot->sample_ms || sample > r->session.tick + 4u) return -1;
    for (int i = 0; i < 6; ++i) {
        uint32_t bits = bz_word(in + 16 + i*4);
        memcpy(&slot->values[i], &bits, 4);
        if (!isfinite(slot->values[i])) return -1;
    }
    slot->sample_ms = sample;
    slot->valid = in[40];
    slot->satellites = in[41];
    r->pending |= bit;
    r->session.ready = true;
    return 0;
}
#endif
