#pragma once

#include <stdbool.h>
#include "esp_err.h"

typedef struct {
    char ssid[33];
    char password[65];
    /* Shared secret the desktop presents when it connects. */
    char token[65];
    char name[48];
    int volume;
    /* Listen for "Jarvis" on this speaker's microphones. */
    bool mic;
} speaker_settings_t;

esp_err_t settings_load(speaker_settings_t *out);
esp_err_t settings_save(const speaker_settings_t *in);
esp_err_t settings_erase(void);
bool settings_provisioned(const speaker_settings_t *s);
