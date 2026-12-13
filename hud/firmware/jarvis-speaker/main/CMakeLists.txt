idf_component_register(
    SRCS "main.c" "board.c" "audio.c" "leds.c" "mic.c" "net.c" "settings.c" "serial.c"
    INCLUDE_DIRS "."
    REQUIRES esp_wifi esp_netif esp_event nvs_flash esp_http_server esp_timer esp_ringbuf
             esp_driver_i2c esp_driver_i2s esp_driver_usb_serial_jtag json
)
