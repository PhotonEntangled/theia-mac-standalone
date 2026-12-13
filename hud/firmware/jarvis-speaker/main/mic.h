#pragma once

#include <stdbool.h>
#include "esp_err.h"

/*
 * Listens for "Jarvis" with ESP-SR WakeNet. On a hit it tells the desktop
 * ({"type":"wake"}) and streams the mics to it until the desktop sends
 * "listen", then goes back to listening for the wake word.
 */
esp_err_t mic_start(void);
/* The user's "Listen for Jarvis" switch. Safe to call before mic_start. */
void mic_set_enabled(bool enabled);
/* Ends a stream: the conversation is over, or the desktop declined it. */
void mic_listen(void);
/* Mics and wake word model both loaded. */
bool mic_available(void);
bool mic_streaming(void);
