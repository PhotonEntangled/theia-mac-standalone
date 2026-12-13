#include "settings.h"

#include <string.h>
#include "nvs.h"

#define NS "jarvis"

static void read_str(nvs_handle_t h, const char *key, char *out, size_t size)
{
    size_t len = size;
    if (nvs_get_str(h, key, out, &len) != ESP_OK) out[0] = '\0';
}

esp_err_t settings_load(speaker_settings_t *out)
{
    memset(out, 0, sizeof(*out));
    strcpy(out->name, "Jarvis Speaker");
    out->volume = 70;
    out->mic = true;

    nvs_handle_t h;
    esp_err_t err = nvs_open(NS, NVS_READONLY, &h);
    if (err != ESP_OK) return err == ESP_ERR_NVS_NOT_FOUND ? ESP_OK : err;

    read_str(h, "ssid", out->ssid, sizeof(out->ssid));
    read_str(h, "password", out->password, sizeof(out->password));
    read_str(h, "token", out->token, sizeof(out->token));
    char name[sizeof(out->name)];
    read_str(h, "name", name, sizeof(name));
    if (name[0]) strcpy(out->name, name);
    int32_t volume;
    if (nvs_get_i32(h, "volume", &volume) == ESP_OK) out->volume = volume;
    uint8_t mic;
    if (nvs_get_u8(h, "mic", &mic) == ESP_OK) out->mic = mic != 0;
    nvs_close(h);
    return ESP_OK;
}

esp_err_t settings_save(const speaker_settings_t *in)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open(NS, NVS_READWRITE, &h);
    if (err != ESP_OK) return err;
    nvs_set_str(h, "ssid", in->ssid);
    nvs_set_str(h, "password", in->password);
    nvs_set_str(h, "token", in->token);
    nvs_set_str(h, "name", in->name);
    nvs_set_i32(h, "volume", in->volume);
    nvs_set_u8(h, "mic", in->mic ? 1 : 0);
    err = nvs_commit(h);
    nvs_close(h);
    return err;
}

esp_err_t settings_erase(void)
{
    nvs_handle_t h;
    esp_err_t err = nvs_open(NS, NVS_READWRITE, &h);
    if (err != ESP_OK) return err;
    nvs_erase_all(h);
    err = nvs_commit(h);
    nvs_close(h);
    return err;
}

bool settings_provisioned(const speaker_settings_t *s)
{
    return s->ssid[0] && s->token[0];
}
