#include "audio.h"
#include "board.h"
#include "esp_log.h"
#include "leds.h"
#include "mic.h"
#include "net.h"
#include "nvs_flash.h"
#include "serial.h"

static const char *TAG = "jarvis";

void app_main(void)
{
    esp_err_t err = nvs_flash_init();
    if (err == ESP_ERR_NVS_NO_FREE_PAGES || err == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        nvs_flash_erase();
        nvs_flash_init();
    }

    leds_start();
    leds_set_state(LED_BOOT);

    if (board_init() != ESP_OK) {
        ESP_LOGE(TAG, "audio hardware did not start; continuing so setup still works");
    }
    audio_start();
    net_start();
    serial_start();
    if (mic_start() != ESP_OK) ESP_LOGW(TAG, "wake word unavailable; the speaker still plays Jarvis");
    ESP_LOGI(TAG, "Jarvis Speaker ready");
}
