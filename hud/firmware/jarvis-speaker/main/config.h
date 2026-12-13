#pragma once

#define JARVIS_FW_VERSION "1.1.2"

/* Waveshare ESP32-S3-AUDIO-Board */
#define PIN_I2C_SCL   10
#define PIN_I2C_SDA   11
#define PIN_I2S_MCLK  12
#define PIN_I2S_BCLK  13
#define PIN_I2S_WS    14
#define PIN_I2S_DIN   15  /* ES7210 ASDOUT: the microphones */
#define PIN_I2S_DOUT  16  /* ES8311 DSDIN: the speaker */
#define PIN_LED_RING  38
#define LED_COUNT     7

#define TCA9555_ADDR  0x20
/* EXIO08, port 1 bit 0: the NS4150B speaker amplifier enable. */
#define TCA9555_REG_OUTPUT_P1  0x03
#define TCA9555_REG_CONFIG_P1  0x07

/* ES7210 analog gain for MIC1/MIC2. MIC3 carries the speaker loopback and is unused. */
#define MIC_GAIN_DB   30.0f

/* Both directions use 16 kHz, 16-bit, mono, little-endian PCM. */
#define SAMPLE_RATE   16000
#define WS_PORT       80
