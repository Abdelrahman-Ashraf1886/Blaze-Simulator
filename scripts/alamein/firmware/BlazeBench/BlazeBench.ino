// ESP32 Arduino bench sketch. Only a serial link to the simulator.
// No propellers, actuators, ESCs or propulsion power connected.
#include "probe.h"

BzSession session = {};
uint8_t request[BZ_SIZE], response[BZ_SIZE];
size_t received = 0;
uint32_t lastByte = 0;

void setup() {
    Serial.begin(921600);
}

void loop() {
    if ((uint32_t)(millis() - lastByte) > 100) {
        session.ready = false;
        received = 0;
    }
    while (Serial.available()) {
        int byteValue = Serial.read();
        if (byteValue < 0) break;
        lastByte = millis();
        if (received == 0 && byteValue != 'B') continue;
        request[received++] = (uint8_t)byteValue;
        if (received == BZ_SIZE) {
            received = 0;
            if (bz_reply(&session, true, probe, request, response))
                Serial.write(response, BZ_SIZE);
        }
    }
}
