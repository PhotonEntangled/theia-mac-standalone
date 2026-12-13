#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"

/* I2C bus, TCA9555 expander, full-duplex I2S, the ES8311 speaker codec and the ES7210 mic ADC. */
esp_err_t board_init(void);
esp_err_t board_set_amp(bool on);
/* 0-100. */
esp_err_t board_set_volume(int volume);
/* Mono PCM. Blocks until it has been queued to I2S, which paces the caller. */
esp_err_t board_write(const void *pcm, size_t len);
/* False when the ES7210 did not start; playback works either way. */
bool board_has_mic(void);
/* Fills `samples` mono samples from MIC1. Blocks for their duration. */
esp_err_t board_read_mic(int16_t *mono, size_t samples);
