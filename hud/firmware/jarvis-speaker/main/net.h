#pragma once

#include <stdbool.h>
#include <stddef.h>
#include "cJSON.h"
#include "esp_err.h"
#include "settings.h"

typedef struct {
    bool ok;
    /* "wrong_password", "network_not_found", "timeout" or "storage". */
    char error[24];
    char ip[16];
} provision_result_t;

/* Starts Wi-Fi with the saved settings, or waits for provisioning. */
esp_err_t net_start(void);

/* Joins the network and, only if that works, saves everything. Blocks up to ~25 s. */
void net_provision(const char *ssid, const char *password, const char *token, const char *name,
                   provision_result_t *out);

/* Adds "networks": [{ssid, rssi, secure}], strongest first, one entry per name. */
void net_scan(cJSON *obj);

/* Forgets Wi-Fi and the pairing token. */
void net_forget(void);

/* id, host, name, fw, ssid, ip, rssi, volume, provisioned, linked, mic, micOn, listening. */
void net_add_status(cJSON *obj);

/* The desktop app is connected over the WebSocket. */
bool net_linked(void);
/* Queue a frame to the desktop from any task. False when it is not connected. */
bool net_send_text(const char *text);
bool net_send_binary(const void *data, size_t len);
