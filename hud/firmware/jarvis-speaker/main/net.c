#include "net.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <unistd.h>

#include "audio.h"
#include "board.h"
#include "config.h"
#include "esp_event.h"
#include "esp_http_server.h"
#include "esp_log.h"
#include "esp_mac.h"
#include "esp_netif.h"
#include "esp_timer.h"
#include "esp_wifi.h"
#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "leds.h"
#include "mdns.h"
#include "mic.h"

static const char *TAG = "net";

#define BIT_CONNECTED BIT0
#define BIT_FAILED    BIT1
/* Routers often refuse a station that re-associates the instant it was
 * dropped, e.g. while they still hold its session from before a reflash. */
#define PROVISION_ATTEMPTS 5
#define PROVISION_RETRY_US (2 * 1000 * 1000)
/* Inside the desktop's 45 s wait for the result. */
#define PROVISION_WAIT_MS  38000
#define MAX_FRAME 4096

static speaker_settings_t s_settings;
static EventGroupHandle_t s_events;
static esp_timer_handle_t s_retry_timer;
static httpd_handle_t s_httpd;

static char s_id[8];
static char s_host[32];
static char s_ip[16];
static volatile bool s_connected;
static volatile bool s_provisioning;
static volatile bool s_hold_retries;
static volatile int s_failures;
static volatile int s_last_reason;
static volatile int s_client_fd = -1;
static bool s_mdns_started;

/* ── Wi-Fi ─────────────────────────────────────────────────────────── */

static void apply_wifi_config(const char *ssid, const char *password)
{
    wifi_config_t cfg = {0};
    strlcpy((char *)cfg.sta.ssid, ssid, sizeof(cfg.sta.ssid));
    strlcpy((char *)cfg.sta.password, password, sizeof(cfg.sta.password));
    cfg.sta.threshold.authmode = password[0] ? WIFI_AUTH_WPA_PSK : WIFI_AUTH_OPEN;
    cfg.sta.sae_pwe_h2e = WPA3_SAE_PWE_BOTH;
    cfg.sta.pmf_cfg.capable = true;
    cfg.sta.scan_method = WIFI_ALL_CHANNEL_SCAN;
    cfg.sta.sort_method = WIFI_CONNECT_AP_BY_SIGNAL;
    esp_wifi_set_config(WIFI_IF_STA, &cfg);
}

static void retry_cb(void *arg)
{
    if ((s_provisioning || !s_hold_retries) && !s_connected) esp_wifi_connect();
}

static const char *reason_to_error(int reason)
{
    switch (reason) {
    case WIFI_REASON_NO_AP_FOUND:
    case WIFI_REASON_NO_AP_FOUND_IN_RSSI_THRESHOLD:
        return "network_not_found";
    case WIFI_REASON_AUTH_FAIL:
    case WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT:
    case WIFI_REASON_HANDSHAKE_TIMEOUT:
    case WIFI_REASON_MIC_FAILURE:
    case WIFI_REASON_NO_AP_FOUND_W_COMPATIBLE_SECURITY:
    case WIFI_REASON_NO_AP_FOUND_IN_AUTHMODE_THRESHOLD:
        return "wrong_password";
    default:
        return "timeout";
    }
}

static void start_mdns(void)
{
    if (s_mdns_started) return;
    if (mdns_init() != ESP_OK) return;
    s_mdns_started = true;
    mdns_hostname_set(s_host);
    mdns_instance_name_set(s_settings.name);
    mdns_txt_item_t txt[] = {
        {"id", s_id},
        {"fw", JARVIS_FW_VERSION},
    };
    mdns_service_add(s_settings.name, "_jarvis-speaker", "_tcp", WS_PORT, txt, 2);
}

static void start_http(void);

static void on_wifi_event(void *arg, esp_event_base_t base, int32_t id, void *data)
{
    if (base == WIFI_EVENT && id == WIFI_EVENT_STA_START) {
        if (settings_provisioned(&s_settings)) {
            leds_set_state(LED_WIFI);
            esp_wifi_connect();
        } else {
            leds_set_state(LED_SETUP);
        }
    } else if (base == WIFI_EVENT && id == WIFI_EVENT_STA_DISCONNECTED) {
        wifi_event_sta_disconnected_t *ev = data;
        s_connected = false;
        s_ip[0] = '\0';
        s_last_reason = ev->reason;
        ESP_LOGW(TAG, "disconnected, reason %d", ev->reason);
        if (s_provisioning) {
            /* A wrong password will not get better with retries. */
            bool hopeless = !strcmp(reason_to_error(ev->reason), "wrong_password") && s_failures >= 1;
            if (++s_failures >= PROVISION_ATTEMPTS || hopeless) {
                xEventGroupSetBits(s_events, BIT_FAILED);
            } else {
                ESP_LOGI(TAG, "join attempt %d of %d failed; retrying", s_failures, PROVISION_ATTEMPTS);
                esp_timer_stop(s_retry_timer);
                esp_timer_start_once(s_retry_timer, PROVISION_RETRY_US);
            }
            return;
        }
        if (s_hold_retries) return;
        if (settings_provisioned(&s_settings)) {
            leds_set_state(LED_WIFI);
            esp_timer_stop(s_retry_timer);
            esp_timer_start_once(s_retry_timer, 2 * 1000 * 1000);
        }
    } else if (base == IP_EVENT && id == IP_EVENT_STA_GOT_IP) {
        ip_event_got_ip_t *ev = data;
        snprintf(s_ip, sizeof(s_ip), IPSTR, IP2STR(&ev->ip_info.ip));
        s_connected = true;
        ESP_LOGI(TAG, "online at %s (%s.local)", s_ip, s_host);
        leds_set_state(s_client_fd >= 0 ? LED_LINKED : LED_READY);
        xEventGroupSetBits(s_events, BIT_CONNECTED);
        start_mdns();
        start_http();
    }
}

/* ── WebSocket: the desktop streams audio here and sends commands ───── */

static void reply_status(httpd_req_t *req, const char *type)
{
    cJSON *obj = cJSON_CreateObject();
    cJSON_AddStringToObject(obj, "type", type);
    net_add_status(obj);
    char *text = cJSON_PrintUnformatted(obj);
    cJSON_Delete(obj);
    if (!text) return;
    httpd_ws_frame_t out = {
        .final = true,
        .type = HTTPD_WS_TYPE_TEXT,
        .payload = (uint8_t *)text,
        .len = strlen(text),
    };
    httpd_ws_send_frame(req, &out);
    cJSON_free(text);
}

static void handle_command(httpd_req_t *req, const char *text)
{
    cJSON *msg = cJSON_Parse(text);
    if (!msg) return;
    const cJSON *type = cJSON_GetObjectItem(msg, "type");
    const char *t = cJSON_IsString(type) ? type->valuestring : "";

    if (!strcmp(t, "volume")) {
        const cJSON *value = cJSON_GetObjectItem(msg, "value");
        if (cJSON_IsNumber(value)) {
            int v = value->valueint;
            s_settings.volume = v < 0 ? 0 : v > 100 ? 100 : v;
            board_set_volume(s_settings.volume);
            settings_save(&s_settings);
        }
        reply_status(req, "info");
    } else if (!strcmp(t, "listen")) {
        mic_listen();
        reply_status(req, "info");
    } else if (!strcmp(t, "mic")) {
        const cJSON *value = cJSON_GetObjectItem(msg, "value");
        if (cJSON_IsBool(value)) {
            s_settings.mic = cJSON_IsTrue(value);
            settings_save(&s_settings);
            mic_set_enabled(s_settings.mic);
        }
        reply_status(req, "info");
    } else if (!strcmp(t, "test")) {
        audio_play_chime();
        leds_flash_test();
        reply_status(req, "info");
    } else if (!strcmp(t, "name")) {
        const cJSON *value = cJSON_GetObjectItem(msg, "value");
        if (cJSON_IsString(value) && value->valuestring[0]) {
            strlcpy(s_settings.name, value->valuestring, sizeof(s_settings.name));
            settings_save(&s_settings);
            if (s_mdns_started) {
                mdns_instance_name_set(s_settings.name);
                mdns_service_instance_name_set("_jarvis-speaker", "_tcp", s_settings.name);
            }
        }
        reply_status(req, "info");
    } else {
        /* hello, ping, anything else: report status. */
        reply_status(req, "info");
    }
    cJSON_Delete(msg);
}

static esp_err_t ws_handler(httpd_req_t *req)
{
    static uint8_t frame_buf[MAX_FRAME + 1];

    if (req->method == HTTP_GET) {
        char query[160] = {0};
        char token[72] = {0};
        bool ok = s_settings.token[0] &&
                  httpd_req_get_url_query_str(req, query, sizeof(query)) == ESP_OK &&
                  httpd_query_key_value(query, "token", token, sizeof(token)) == ESP_OK &&
                  strcmp(token, s_settings.token) == 0;
        if (!ok) {
            ESP_LOGW(TAG, "rejected a connection with the wrong pairing token");
            return ESP_FAIL;
        }
        s_client_fd = httpd_req_to_sockfd(req);
        leds_set_state(LED_LINKED);
        leds_flash_ok();
        return ESP_OK;
    }

    httpd_ws_frame_t frame = {0};
    esp_err_t err = httpd_ws_recv_frame(req, &frame, 0);
    if (err != ESP_OK) return err;
    if (frame.len > MAX_FRAME) return ESP_FAIL;
    frame.payload = frame_buf;
    if (frame.len) {
        err = httpd_ws_recv_frame(req, &frame, frame.len);
        if (err != ESP_OK) return err;
    }

    if (frame.type == HTTPD_WS_TYPE_BINARY) {
        audio_push(frame_buf, frame.len);
    } else if (frame.type == HTTPD_WS_TYPE_TEXT) {
        frame_buf[frame.len] = '\0';
        handle_command(req, (const char *)frame_buf);
    }
    return ESP_OK;
}

static esp_err_t info_handler(httpd_req_t *req)
{
    cJSON *obj = cJSON_CreateObject();
    net_add_status(obj);
    char *text = cJSON_PrintUnformatted(obj);
    cJSON_Delete(obj);
    httpd_resp_set_type(req, "application/json");
    httpd_resp_sendstr(req, text ? text : "{}");
    cJSON_free(text);
    return ESP_OK;
}

static void on_close(httpd_handle_t hd, int sockfd)
{
    if (sockfd == s_client_fd) {
        s_client_fd = -1;
        mic_listen();
        if (s_connected) leds_set_state(LED_READY);
    }
    close(sockfd);
}

/* Frames from other tasks are sent from the server's own task, so they never
 * interleave with replies written by ws_handler. */
typedef struct {
    int fd;
    httpd_ws_type_t type;
    size_t len;
    uint8_t data[];
} outgoing_t;

static void send_outgoing(void *arg)
{
    outgoing_t *out = arg;
    if (out->fd == s_client_fd) {
        httpd_ws_frame_t frame = {
            .final = true,
            .type = out->type,
            .payload = out->data,
            .len = out->len,
        };
        httpd_ws_send_frame_async(s_httpd, out->fd, &frame);
    }
    free(out);
}

static bool queue_frame(httpd_ws_type_t type, const void *data, size_t len)
{
    int fd = s_client_fd;
    if (!s_httpd || fd < 0) return false;
    outgoing_t *out = malloc(sizeof(outgoing_t) + len);
    if (!out) return false;
    out->fd = fd;
    out->type = type;
    out->len = len;
    memcpy(out->data, data, len);
    if (httpd_queue_work(s_httpd, send_outgoing, out) != ESP_OK) {
        free(out);
        return false;
    }
    return true;
}

static void start_http(void)
{
    if (s_httpd) return;
    httpd_config_t cfg = HTTPD_DEFAULT_CONFIG();
    cfg.server_port = WS_PORT;
    cfg.stack_size = 8192;
    cfg.lru_purge_enable = true;
    cfg.close_fn = on_close;
    if (httpd_start(&s_httpd, &cfg) != ESP_OK) {
        ESP_LOGE(TAG, "http server failed to start");
        s_httpd = NULL;
        return;
    }
    httpd_uri_t ws = {
        .uri = "/ws",
        .method = HTTP_GET,
        .handler = ws_handler,
        .is_websocket = true,
    };
    httpd_uri_t info = {
        .uri = "/info",
        .method = HTTP_GET,
        .handler = info_handler,
    };
    httpd_register_uri_handler(s_httpd, &ws);
    httpd_register_uri_handler(s_httpd, &info);
}

/* ── Public ────────────────────────────────────────────────────────── */

esp_err_t net_start(void)
{
    settings_load(&s_settings);
    board_set_volume(s_settings.volume);
    mic_set_enabled(s_settings.mic);

    uint8_t mac[6];
    esp_read_mac(mac, ESP_MAC_WIFI_STA);
    snprintf(s_id, sizeof(s_id), "%02x%02x%02x", mac[3], mac[4], mac[5]);
    snprintf(s_host, sizeof(s_host), "jarvis-speaker-%s", s_id);

    s_events = xEventGroupCreate();
    esp_timer_create_args_t timer_args = {.callback = retry_cb, .name = "wifi_retry"};
    esp_timer_create(&timer_args, &s_retry_timer);

    ESP_ERROR_CHECK(esp_netif_init());
    ESP_ERROR_CHECK(esp_event_loop_create_default());
    esp_netif_t *netif = esp_netif_create_default_wifi_sta();
    esp_netif_set_hostname(netif, s_host);

    wifi_init_config_t init = WIFI_INIT_CONFIG_DEFAULT();
    ESP_ERROR_CHECK(esp_wifi_init(&init));
    esp_event_handler_register(WIFI_EVENT, ESP_EVENT_ANY_ID, on_wifi_event, NULL);
    esp_event_handler_register(IP_EVENT, IP_EVENT_STA_GOT_IP, on_wifi_event, NULL);
    esp_wifi_set_storage(WIFI_STORAGE_RAM);
    esp_wifi_set_mode(WIFI_MODE_STA);
    if (settings_provisioned(&s_settings)) apply_wifi_config(s_settings.ssid, s_settings.password);
    ESP_ERROR_CHECK(esp_wifi_start());
    /* Power save adds hundreds of ms of latency to an audio stream. */
    esp_wifi_set_ps(WIFI_PS_NONE);
    return ESP_OK;
}

void net_provision(const char *ssid, const char *password, const char *token, const char *name,
                   provision_result_t *out)
{
    memset(out, 0, sizeof(*out));
    speaker_settings_t previous = s_settings;

    s_hold_retries = true;
    esp_timer_stop(s_retry_timer);
    esp_wifi_disconnect();
    vTaskDelay(pdMS_TO_TICKS(300));

    strlcpy(s_settings.token, token, sizeof(s_settings.token));
    if (name && name[0]) strlcpy(s_settings.name, name, sizeof(s_settings.name));

    xEventGroupClearBits(s_events, BIT_CONNECTED | BIT_FAILED);
    s_failures = 0;
    s_provisioning = true;
    leds_set_state(LED_WIFI);
    apply_wifi_config(ssid, password);
    esp_wifi_connect();

    EventBits_t bits = xEventGroupWaitBits(s_events, BIT_CONNECTED | BIT_FAILED, pdFALSE, pdFALSE,
                                           pdMS_TO_TICKS(PROVISION_WAIT_MS));
    s_provisioning = false;
    esp_timer_stop(s_retry_timer);

    if (bits & BIT_CONNECTED) {
        strlcpy(s_settings.ssid, ssid, sizeof(s_settings.ssid));
        strlcpy(s_settings.password, password, sizeof(s_settings.password));
        if (settings_save(&s_settings) != ESP_OK) {
            strcpy(out->error, "storage");
        } else {
            out->ok = true;
            strlcpy(out->ip, s_ip, sizeof(out->ip));
            if (s_mdns_started) {
                mdns_instance_name_set(s_settings.name);
                mdns_service_instance_name_set("_jarvis-speaker", "_tcp", s_settings.name);
            }
        }
        s_hold_retries = false;
        return;
    }

    strlcpy(out->error, (bits & BIT_FAILED) ? reason_to_error(s_last_reason) : "timeout", sizeof(out->error));
    leds_flash_error();
    esp_wifi_disconnect();
    vTaskDelay(pdMS_TO_TICKS(200));
    s_settings = previous;
    s_hold_retries = false;
    if (settings_provisioned(&s_settings)) {
        apply_wifi_config(s_settings.ssid, s_settings.password);
        leds_set_state(LED_WIFI);
        esp_wifi_connect();
    } else {
        leds_set_state(LED_SETUP);
    }
}

void net_scan(cJSON *obj)
{
    cJSON *list = cJSON_AddArrayToObject(obj, "networks");
    bool was_connected = s_connected;

    /* A scan cannot run while the station is mid-connect. */
    s_hold_retries = true;
    esp_timer_stop(s_retry_timer);
    if (!was_connected) {
        esp_wifi_disconnect();
        vTaskDelay(pdMS_TO_TICKS(200));
    }

    if (esp_wifi_scan_start(NULL, true) == ESP_OK) {
        uint16_t count = 32;
        wifi_ap_record_t *records = calloc(count, sizeof(wifi_ap_record_t));
        if (records && esp_wifi_scan_get_ap_records(&count, records) == ESP_OK) {
            /* Records arrive strongest first; keep the first of each name. */
            for (int i = 0; i < count; i++) {
                const char *ssid = (const char *)records[i].ssid;
                if (!ssid[0]) continue;
                bool seen = false;
                for (int j = 0; j < i && !seen; j++) seen = !strcmp(ssid, (const char *)records[j].ssid);
                if (seen) continue;
                cJSON *item = cJSON_CreateObject();
                cJSON_AddStringToObject(item, "ssid", ssid);
                cJSON_AddNumberToObject(item, "rssi", records[i].rssi);
                cJSON_AddBoolToObject(item, "secure", records[i].authmode != WIFI_AUTH_OPEN);
                cJSON_AddItemToArray(list, item);
            }
        }
        free(records);
    }

    s_hold_retries = false;
    if (!was_connected && settings_provisioned(&s_settings)) esp_wifi_connect();
}

void net_forget(void)
{
    s_hold_retries = true;
    esp_wifi_disconnect();
    settings_erase();
    settings_load(&s_settings);
    s_hold_retries = false;
    leds_set_state(LED_SETUP);
}

void net_add_status(cJSON *obj)
{
    cJSON_AddStringToObject(obj, "id", s_id);
    cJSON_AddStringToObject(obj, "host", s_host);
    cJSON_AddStringToObject(obj, "name", s_settings.name);
    cJSON_AddStringToObject(obj, "fw", JARVIS_FW_VERSION);
    cJSON_AddStringToObject(obj, "ssid", s_settings.ssid);
    cJSON_AddStringToObject(obj, "ip", s_ip);
    cJSON_AddNumberToObject(obj, "volume", s_settings.volume);
    cJSON_AddBoolToObject(obj, "provisioned", settings_provisioned(&s_settings));
    cJSON_AddBoolToObject(obj, "linked", s_client_fd >= 0);
    cJSON_AddBoolToObject(obj, "mic", mic_available());
    cJSON_AddBoolToObject(obj, "micOn", s_settings.mic);
    cJSON_AddBoolToObject(obj, "listening", mic_streaming());
    wifi_ap_record_t ap;
    if (s_connected && esp_wifi_sta_get_ap_info(&ap) == ESP_OK) {
        cJSON_AddNumberToObject(obj, "rssi", ap.rssi);
    }
}

bool net_linked(void)
{
    return s_client_fd >= 0;
}

bool net_send_text(const char *text)
{
    return queue_frame(HTTPD_WS_TYPE_TEXT, text, strlen(text));
}

bool net_send_binary(const void *data, size_t len)
{
    return queue_frame(HTTPD_WS_TYPE_BINARY, data, len);
}
