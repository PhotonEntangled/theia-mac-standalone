#pragma once

#include <stdbool.h>
#include "esp_err.h"

typedef enum {
    LED_BOOT,      /* amber spinner */
    LED_SETUP,     /* blue breathing: waiting for the desktop app over USB */
    LED_WIFI,      /* amber breathing: joining Wi-Fi */
    LED_READY,     /* dim cyan: online, Jarvis not connected */
    LED_LINKED,    /* faint cyan: Jarvis connected */
} led_state_t;

esp_err_t leds_start(void);
void leds_set_state(led_state_t state);
/* A spinning white ring while the mics stream to Jarvis. Jarvis's voice takes priority. */
void leds_set_listening(bool listening);
/* A rainbow sweep for the desktop's Test button. */
void leds_flash_test(void);
/* A one-off green pulse, e.g. when Jarvis connects. */
void leds_flash_ok(void);
/* A one-off red pulse, e.g. a wrong Wi-Fi password. */
void leds_flash_error(void);
