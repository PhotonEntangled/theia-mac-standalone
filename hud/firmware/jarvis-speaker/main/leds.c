#include "leds.h"

#include <math.h>

#include "audio.h"
#include "config.h"
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "led_strip.h"

static const char *TAG = "leds";

typedef enum { FLASH_NONE, FLASH_TEST, FLASH_OK, FLASH_ERROR } flash_t;

static led_strip_handle_t s_strip;
static volatile led_state_t s_state = LED_BOOT;
static volatile flash_t s_flash = FLASH_NONE;
static volatile bool s_listening;
static volatile int64_t s_flash_until;

static void fill(uint8_t r, uint8_t g, uint8_t b)
{
    for (int i = 0; i < LED_COUNT; i++) led_strip_set_pixel(s_strip, i, r, g, b);
}

static void hsv(float h, uint8_t v, uint8_t *r, uint8_t *g, uint8_t *b)
{
    float x = 1.0f - fabsf(fmodf(h / 60.0f, 2.0f) - 1.0f);
    float rf = 0, gf = 0, bf = 0;
    if (h < 60)       { rf = 1; gf = x; }
    else if (h < 120) { rf = x; gf = 1; }
    else if (h < 180) { gf = 1; bf = x; }
    else if (h < 240) { gf = x; bf = 1; }
    else if (h < 300) { rf = x; bf = 1; }
    else              { rf = 1; bf = x; }
    *r = (uint8_t)(rf * v);
    *g = (uint8_t)(gf * v);
    *b = (uint8_t)(bf * v);
}

static float breathe(float t, float period)
{
    return 0.5f - 0.5f * cosf(2.0f * (float)M_PI * t / period);
}

static void render(float t)
{
    if (s_flash != FLASH_NONE) {
        if (esp_timer_get_time() > s_flash_until) {
            s_flash = FLASH_NONE;
        } else {
            if (s_flash == FLASH_TEST) {
                for (int i = 0; i < LED_COUNT; i++) {
                    uint8_t r, g, b;
                    hsv(fmodf(t * 360.0f + i * (360.0f / LED_COUNT), 360.0f), 60, &r, &g, &b);
                    led_strip_set_pixel(s_strip, i, r, g, b);
                }
            } else if (s_flash == FLASH_OK) {
                fill(0, 50, 12);
            } else {
                fill(60, 0, 0);
            }
            return;
        }
    }

    if (audio_playing()) {
        /* Voice-reactive cyan while Jarvis speaks through this speaker. */
        uint8_t level = audio_level();
        uint8_t v = 6 + (uint8_t)(level * 0.35f);
        fill(0, v, v);
        return;
    }

    if (s_listening) {
        float head = fmodf(t * 1.6f, 1.0f) * LED_COUNT;
        for (int i = 0; i < LED_COUNT; i++) {
            float d = fmodf(head - i + LED_COUNT, (float)LED_COUNT);
            uint8_t v = (uint8_t)(6 + 34 * expf(-d * 0.9f));
            led_strip_set_pixel(s_strip, i, v, v, v);
        }
        return;
    }

    switch (s_state) {
    case LED_BOOT: {
        int head = (int)(t * 10) % LED_COUNT;
        fill(0, 0, 0);
        led_strip_set_pixel(s_strip, head, 40, 18, 0);
        break;
    }
    case LED_SETUP: {
        uint8_t v = (uint8_t)(4 + 36 * breathe(t, 2.5f));
        fill(0, 0, v);
        break;
    }
    case LED_WIFI: {
        uint8_t v = (uint8_t)(4 + 30 * breathe(t, 1.2f));
        fill(v, v / 2, 0);
        break;
    }
    case LED_READY:
        fill(0, 3, 3);
        break;
    case LED_LINKED:
        fill(0, 0, 0);
        led_strip_set_pixel(s_strip, 0, 0, 6, 6);
        break;
    }
}

static void led_task(void *arg)
{
    for (;;) {
        float t = esp_timer_get_time() / 1e6f;
        render(t);
        led_strip_refresh(s_strip);
        vTaskDelay(pdMS_TO_TICKS(33));
    }
}

esp_err_t leds_start(void)
{
    led_strip_config_t strip_cfg = {
        .strip_gpio_num = PIN_LED_RING,
        .max_leds = LED_COUNT,
        .led_pixel_format = LED_PIXEL_FORMAT_GRB,
        .led_model = LED_MODEL_WS2812,
        .flags.invert_out = false,
    };
    led_strip_rmt_config_t rmt_cfg = {
        .clk_src = RMT_CLK_SRC_DEFAULT,
        .resolution_hz = 10 * 1000 * 1000,
        .flags.with_dma = false,
    };
    esp_err_t err = led_strip_new_rmt_device(&strip_cfg, &rmt_cfg, &s_strip);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "led ring unavailable: %s", esp_err_to_name(err));
        return err;
    }
    led_strip_clear(s_strip);
    xTaskCreate(led_task, "leds", 3072, NULL, 3, NULL);
    return ESP_OK;
}

void leds_set_state(led_state_t state)
{
    s_state = state;
}

void leds_set_listening(bool listening)
{
    s_listening = listening;
}

static void flash(flash_t kind, int ms)
{
    s_flash_until = esp_timer_get_time() + (int64_t)ms * 1000;
    s_flash = kind;
}

void leds_flash_test(void)  { flash(FLASH_TEST, 1500); }
void leds_flash_ok(void)    { flash(FLASH_OK, 600); }
void leds_flash_error(void) { flash(FLASH_ERROR, 1200); }
