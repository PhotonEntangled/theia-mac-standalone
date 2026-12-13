#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"

esp_err_t audio_start(void);
/* Queues streamed PCM. Drops the chunk when the buffer is full. */
void audio_push(const uint8_t *pcm, size_t len);
/* A short two-note chime, played through the same path as the stream. */
void audio_play_chime(void);
/* A quick rising blip: "I heard you, go ahead". */
void audio_play_listen_tone(void);
/* Peak of the chunk now playing, 0-255. Zero when idle. */
uint8_t audio_level(void);
bool audio_playing(void);
