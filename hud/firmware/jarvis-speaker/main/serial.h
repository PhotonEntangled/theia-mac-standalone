#pragma once

#include "esp_err.h"

/*
 * Line protocol on the native USB port, used by the desktop app during setup.
 * The host writes one JSON object per line: {"cmd":"info"}, {"cmd":"scan"},
 * {"cmd":"provision","ssid":..,"password":..,"token":..,"name":..} or
 * {"cmd":"forget"}. Every reply is one line prefixed "JARVIS:" so it can be
 * picked out of the regular log output.
 */
esp_err_t serial_start(void);
