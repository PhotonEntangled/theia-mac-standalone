#include "audio.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

#include "board.h"
#include "config.h"
#include "esp_heap_caps.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/ringbuf.h"
#include "freertos/task.h"

static const char *TAG = "audio";

#define BYTES_PER_MS      (SAMPLE_RATE * 2 / 1000)
#define CHUNK_BYTES       (20 * BYTES_PER_MS)
/* Absorbs Wi-Fi jitter. Playback starts once this much is queued, or sooner
 * when the sender has gone quiet (the end of a short phrase). */
#define PREBUFFER_BYTES   (150 * BYTES_PER_MS)
#define BUFFER_BYTES      (3000 * BYTES_PER_MS)
#define AMP_IDLE_OFF_US   (3 * 1000 * 1000)

static RingbufHandle_t s_rb;
static volatile int64_t s_last_push_us;
static volatile uint8_t s_level;
static volatile bool s_playing;

static size_t bytes_waiting(void)
{
    UBaseType_t waiting = 0;
    vRingbufferGetInfo(s_rb, NULL, NULL, NULL, NULL, &waiting);
    return waiting;
}

static uint8_t peak_of(const int16_t *samples, size_t count)
{
    int peak = 0;
    for (size_t i = 0; i < count; i++) {
        int v = abs(samples[i]);
        if (v > peak) peak = v;
    }
    return (uint8_t)(peak >> 7);
}

static void playback_task(void *arg)
{
    static uint8_t chunk[CHUNK_BYTES];
    bool amp_on = false;
    int64_t idle_since = 0;

    for (;;) {
        int64_t now = esp_timer_get_time();
        if (!s_playing) {
            size_t waiting = bytes_waiting();
            bool sender_quiet = now - s_last_push_us > 100 * 1000;
            if (waiting >= PREBUFFER_BYTES || (waiting > 0 && sender_quiet)) {
                s_playing = true;
                if (!amp_on) {
                    board_set_amp(true);
                    amp_on = true;
                }
            } else {
                if (amp_on && now - idle_since > AMP_IDLE_OFF_US) {
                    board_set_amp(false);
                    amp_on = false;
                }
                s_level = 0;
                vTaskDelay(pdMS_TO_TICKS(10));
                continue;
            }
        }

        size_t got = 0;
        while (got < CHUNK_BYTES) {
            size_t n = 0;
            void *item = xRingbufferReceiveUpTo(s_rb, &n, pdMS_TO_TICKS(got ? 5 : 40), CHUNK_BYTES - got);
            if (!item) break;
            memcpy(chunk + got, item, n);
            vRingbufferReturnItem(s_rb, item);
            got += n;
        }

        if (got == 0) {
            /* Underrun: wait for a fresh prebuffer instead of stuttering. */
            s_playing = false;
            idle_since = esp_timer_get_time();
            continue;
        }
        if (got < CHUNK_BYTES) memset(chunk + got, 0, CHUNK_BYTES - got);
        s_level = peak_of((const int16_t *)chunk, CHUNK_BYTES / 2);
        board_write(chunk, CHUNK_BYTES);
    }
}

esp_err_t audio_start(void)
{
    s_rb = xRingbufferCreateWithCaps(BUFFER_BYTES, RINGBUF_TYPE_BYTEBUF, MALLOC_CAP_SPIRAM);
    if (!s_rb) {
        ESP_LOGE(TAG, "no memory for the audio buffer");
        return ESP_ERR_NO_MEM;
    }
    xTaskCreatePinnedToCore(playback_task, "playback", 4096, NULL, 10, NULL, 1);
    return ESP_OK;
}

void audio_push(const uint8_t *pcm, size_t len)
{
    if (!s_rb || len == 0) return;
    xRingbufferSend(s_rb, pcm, len, 0);
    s_last_push_us = esp_timer_get_time();
}

static void append_tone(int16_t *out, size_t *pos, float freq, int ms, float gain)
{
    int count = SAMPLE_RATE * ms / 1000;
    for (int i = 0; i < count; i++) {
        float t = (float)i / SAMPLE_RATE;
        float attack = fminf(1.0f, i / (SAMPLE_RATE * 0.01f));
        float decay = expf(-4.0f * i / count);
        out[(*pos)++] = (int16_t)(gain * attack * decay * sinf(2.0f * (float)M_PI * freq * t) * 32767.0f);
    }
}

void audio_play_chime(void)
{
    const int total_ms = 140 + 320;
    int16_t *pcm = heap_caps_malloc(SAMPLE_RATE * total_ms / 1000 * sizeof(int16_t), MALLOC_CAP_SPIRAM);
    if (!pcm) return;
    size_t pos = 0;
    append_tone(pcm, &pos, 880.0f, 140, 0.35f);
    append_tone(pcm, &pos, 1318.5f, 320, 0.35f);
    audio_push((const uint8_t *)pcm, pos * sizeof(int16_t));
    free(pcm);
}

void audio_play_listen_tone(void)
{
    const int total_ms = 90 + 110;
    int16_t *pcm = heap_caps_malloc(SAMPLE_RATE * total_ms / 1000 * sizeof(int16_t), MALLOC_CAP_SPIRAM);
    if (!pcm) return;
    size_t pos = 0;
    append_tone(pcm, &pos, 1046.5f, 90, 0.25f);
    append_tone(pcm, &pos, 1568.0f, 110, 0.25f);
    audio_push((const uint8_t *)pcm, pos * sizeof(int16_t));
    free(pcm);
}

uint8_t audio_level(void)
{
    return s_level;
}

bool audio_playing(void)
{
    return s_playing;
}
