#include "mic.h"

#include <string.h>

#include "audio.h"
#include "board.h"
#include "config.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "esp_wn_iface.h"
#include "esp_wn_models.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "leds.h"
#include "model_path.h"
#include "net.h"

static const char *TAG = "mic";

/* There is no echo canceller, so Jarvis's own voice from this speaker must not
 * reach him: while it plays, and briefly after for the room's echo, wake
 * detection pauses and the stream carries silence. */
#define ECHO_TAIL_US  (350 * 1000)
/* A conversation the desktop never ends still stops eventually. */
#define MAX_STREAM_US (10LL * 60 * 1000 * 1000)

static const esp_wn_iface_t *s_wn;
static model_iface_data_t *s_model;
static int s_chunk;
static volatile bool s_enabled = true;
static volatile bool s_streaming;
static bool s_ready;

static void mic_task(void *arg)
{
    int16_t *buf = heap_caps_malloc(s_chunk * sizeof(int16_t), MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT);
    if (!buf) {
        ESP_LOGE(TAG, "no memory for the mic buffer");
        vTaskDelete(NULL);
        return;
    }
    const size_t bytes = s_chunk * sizeof(int16_t);
    int64_t quiet_until = 0;
    int64_t stream_started = 0;

    for (;;) {
        if (board_read_mic(buf, s_chunk) != ESP_OK) {
            vTaskDelay(pdMS_TO_TICKS(50));
            continue;
        }
        int64_t now = esp_timer_get_time();
        if (audio_playing()) quiet_until = now + ECHO_TAIL_US;
        bool echo = now < quiet_until;

        if (s_streaming) {
            if (!net_linked() || now - stream_started > MAX_STREAM_US) {
                mic_listen();
                continue;
            }
            if (echo) memset(buf, 0, bytes);
            net_send_binary(buf, bytes);
            continue;
        }

        if (!s_enabled || !net_linked()) continue;
        /* WakeNet's clean() faults on this model, so Jarvis's own voice is
         * replaced with silence, which also flushes what came before it. */
        if (echo) memset(buf, 0, bytes);
        if (s_wn->detect(s_model, buf) > 0 && !echo) {
            ESP_LOGI(TAG, "heard \"Jarvis\"");
            if (net_send_text("{\"type\":\"wake\"}")) {
                stream_started = now;
                s_streaming = true;
                leds_set_listening(true);
                audio_play_listen_tone();
            } else {
                leds_flash_error();
            }
        }
    }
}

esp_err_t mic_start(void)
{
    if (!board_has_mic()) return ESP_ERR_NOT_SUPPORTED;

    srmodel_list_t *models = esp_srmodel_init("model");
    char *name = models ? esp_srmodel_filter(models, ESP_WN_PREFIX, "jarvis") : NULL;
    if (!name) {
        ESP_LOGE(TAG, "the Jarvis wake word model is missing from the model partition");
        return ESP_ERR_NOT_FOUND;
    }
    s_wn = esp_wn_handle_from_name(name);
    s_model = s_wn ? s_wn->create(name, DET_MODE_95) : NULL;
    if (!s_model) {
        ESP_LOGE(TAG, "could not load wake word model %s", name);
        return ESP_FAIL;
    }
    s_chunk = s_wn->get_samp_chunksize(s_model);
    if (s_wn->get_samp_rate(s_model) != SAMPLE_RATE || s_chunk <= 0) {
        ESP_LOGE(TAG, "wake word model expects %d Hz", s_wn->get_samp_rate(s_model));
        return ESP_ERR_INVALID_STATE;
    }

    s_ready = true;
    xTaskCreatePinnedToCore(mic_task, "mic", 8192, NULL, 8, NULL, 1);
    ESP_LOGI(TAG, "listening for \"Jarvis\" (%s, %d-sample chunks)", name, s_chunk);
    return ESP_OK;
}

void mic_set_enabled(bool enabled)
{
    s_enabled = enabled;
    if (!enabled) mic_listen();
}

void mic_listen(void)
{
    if (!s_streaming) return;
    s_streaming = false;
    leds_set_listening(false);
    ESP_LOGI(TAG, "conversation over; listening for \"Jarvis\" again");
}

bool mic_available(void)
{
    return s_ready;
}

bool mic_streaming(void)
{
    return s_streaming;
}
