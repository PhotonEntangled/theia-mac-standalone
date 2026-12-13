#include "serial.h"

#include <stdio.h>
#include <string.h>

#include "cJSON.h"
#include "driver/usb_serial_jtag.h"
#include "driver/usb_serial_jtag_vfs.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "net.h"

static const char *TAG = "serial";

static void emit(cJSON *obj)
{
    char *text = cJSON_PrintUnformatted(obj);
    if (text) {
        printf("JARVIS:%s\n", text);
        fflush(stdout);
        cJSON_free(text);
    }
}

static const char *str_field(const cJSON *msg, const char *key)
{
    const cJSON *item = cJSON_GetObjectItem(msg, key);
    return cJSON_IsString(item) ? item->valuestring : "";
}

static void handle_line(const char *line)
{
    cJSON *msg = cJSON_Parse(line);
    if (!msg) return;
    const char *cmd = str_field(msg, "cmd");
    cJSON *reply = cJSON_CreateObject();

    if (!strcmp(cmd, "provision")) {
        const char *ssid = str_field(msg, "ssid");
        const char *token = str_field(msg, "token");
        if (!ssid[0] || !token[0]) {
            cJSON_AddStringToObject(reply, "type", "provisioned");
            cJSON_AddBoolToObject(reply, "ok", false);
            cJSON_AddStringToObject(reply, "error", "missing_fields");
        } else {
            cJSON *progress = cJSON_CreateObject();
            cJSON_AddStringToObject(progress, "type", "joining");
            emit(progress);
            cJSON_Delete(progress);

            provision_result_t result;
            net_provision(ssid, str_field(msg, "password"), token, str_field(msg, "name"), &result);
            cJSON_AddStringToObject(reply, "type", "provisioned");
            cJSON_AddBoolToObject(reply, "ok", result.ok);
            if (!result.ok) cJSON_AddStringToObject(reply, "error", result.error);
            net_add_status(reply);
        }
    } else if (!strcmp(cmd, "scan")) {
        cJSON_AddStringToObject(reply, "type", "scan");
        net_scan(reply);
    } else if (!strcmp(cmd, "forget")) {
        net_forget();
        cJSON_AddStringToObject(reply, "type", "forgotten");
    } else {
        cJSON_AddStringToObject(reply, "type", "info");
        net_add_status(reply);
    }

    emit(reply);
    cJSON_Delete(reply);
    cJSON_Delete(msg);
}

static void serial_task(void *arg)
{
    static char line[640];
    for (;;) {
        if (!fgets(line, sizeof(line), stdin)) {
            vTaskDelay(pdMS_TO_TICKS(20));
            continue;
        }
        handle_line(line);
    }
}

esp_err_t serial_start(void)
{
    usb_serial_jtag_driver_config_t cfg = USB_SERIAL_JTAG_DRIVER_CONFIG_DEFAULT();
    esp_err_t err = usb_serial_jtag_driver_install(&cfg);
    if (err != ESP_OK) {
        ESP_LOGE(TAG, "usb serial driver: %s", esp_err_to_name(err));
        return err;
    }
    /* Blocking reads on stdin, and stdout through the same driver. */
    usb_serial_jtag_vfs_use_driver();
    setvbuf(stdin, NULL, _IONBF, 0);
    xTaskCreate(serial_task, "serial", 6144, NULL, 5, NULL);
    return ESP_OK;
}
