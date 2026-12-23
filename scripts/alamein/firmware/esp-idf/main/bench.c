// ESP-IDF 5.4.2. Isolated ESP32 UART1 bench only. No ESC, PWM or motor driver.
#include "driver/uart.h"
#include "esp_timer.h"
#include "probe.h"
#include "blaze_aux.h"
#ifdef BLAZE_EXAMPLE_CONTROLLER /* idf.py -D BLAZE_EXAMPLE_CONTROLLER=1 build */
#include "example_controller.h"
#define BENCH_STEP example_controller
#else
#define BENCH_STEP probe
#endif

void app_main(void) {
    const uart_port_t link = UART_NUM_1;
    const uart_config_t config = {
        .baud_rate = 921600,
        .data_bits = UART_DATA_8_BITS,
        .parity = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1,
        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
        .source_clk = UART_SCLK_DEFAULT,
    };
    ESP_ERROR_CHECK(uart_driver_install(link, 1024, 0, 0, NULL, 0));
    ESP_ERROR_CHECK(uart_param_config(link, &config));
    ESP_ERROR_CHECK(uart_set_pin(link, 17, 16, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE));
    ESP_ERROR_CHECK(uart_set_rx_full_threshold(link, BZ_SIZE));
    ESP_ERROR_CHECK(uart_set_rx_timeout(link, 2));
    BzReceiver receiver = {0};
    uint8_t rx[BZ_SIZE], tx[BZ_SIZE];
    size_t received = 0;
    int64_t last = 0;
    for (;;) {
        uint8_t chunk[BZ_SIZE];
        int n = uart_read_bytes(link, chunk, BZ_SIZE - received, pdMS_TO_TICKS(100));
        int64_t now = esp_timer_get_time();
        if (n <= 0 || now - last >= 100000) {
            receiver.session.ready = false;
            received = 0;
        }
        last = now;
        for (int i = 0; i < n; ++i) {
            if (!received && chunk[i] != 'B') continue;
            rx[received++] = chunk[i];
            if (received < BZ_SIZE) continue;
            received = 0;
            if (bz_receive(&receiver, true, BENCH_STEP, rx, tx) == 1
                && uart_write_bytes(link, tx, BZ_SIZE) != BZ_SIZE) {
                receiver.session.ready = false;
            }
        }
    }
}
