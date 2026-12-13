#include "board.h"

#include "config.h"
#include "driver/i2c_master.h"
#include "driver/i2s_std.h"
#include "esp_check.h"
#include "esp_codec_dev.h"
#include "esp_codec_dev_defaults.h"
#include "esp_log.h"

static const char *TAG = "board";

/* Speaker and mics share one I2S port in full duplex. Both directions run as
 * 16-bit stereo, the only layout esp_codec_dev accepts for a shared port:
 * playback duplicates each mono sample, capture keeps MIC1 (the left slot). */
#define FRAME_CHUNK 512

static i2c_master_bus_handle_t s_i2c;
static i2c_master_dev_handle_t s_tca;
static i2s_chan_handle_t s_tx;
static i2s_chan_handle_t s_rx;
static const audio_codec_data_if_t *s_data_if;
static esp_codec_dev_handle_t s_codec;
static esp_codec_dev_handle_t s_mic;

static esp_err_t tca_write(uint8_t reg, uint8_t value)
{
    uint8_t buf[2] = {reg, value};
    return i2c_master_transmit(s_tca, buf, sizeof(buf), 100);
}

esp_err_t board_set_amp(bool on)
{
    if (!s_tca) return ESP_ERR_INVALID_STATE;
    return tca_write(TCA9555_REG_OUTPUT_P1, on ? 0x01 : 0x00);
}

static esp_err_t init_i2c(void)
{
    i2c_master_bus_config_t bus_cfg = {
        .i2c_port = I2C_NUM_0,
        .sda_io_num = PIN_I2C_SDA,
        .scl_io_num = PIN_I2C_SCL,
        .clk_source = I2C_CLK_SRC_DEFAULT,
        .glitch_ignore_cnt = 7,
        .flags.enable_internal_pullup = true,
    };
    ESP_RETURN_ON_ERROR(i2c_new_master_bus(&bus_cfg, &s_i2c), TAG, "i2c bus");

    i2c_device_config_t tca_cfg = {
        .dev_addr_length = I2C_ADDR_BIT_LEN_7,
        .device_address = TCA9555_ADDR,
        .scl_speed_hz = 100000,
    };
    ESP_RETURN_ON_ERROR(i2c_master_bus_add_device(s_i2c, &tca_cfg, &s_tca), TAG, "tca9555");

    /* Latch the amp off before its pin becomes an output; every other pin
     * (keys, LCD and camera lines) stays an input. */
    ESP_RETURN_ON_ERROR(tca_write(TCA9555_REG_OUTPUT_P1, 0x00), TAG, "tca output");
    ESP_RETURN_ON_ERROR(tca_write(TCA9555_REG_CONFIG_P1, 0xFE), TAG, "tca config");
    return ESP_OK;
}

static esp_err_t init_i2s(void)
{
    i2s_chan_config_t chan_cfg = I2S_CHANNEL_DEFAULT_CONFIG(I2S_NUM_0, I2S_ROLE_MASTER);
    chan_cfg.auto_clear = true;
    ESP_RETURN_ON_ERROR(i2s_new_channel(&chan_cfg, &s_tx, &s_rx), TAG, "i2s channels");

    i2s_std_config_t std_cfg = {
        .clk_cfg = I2S_STD_CLK_DEFAULT_CONFIG(SAMPLE_RATE),
        .slot_cfg = I2S_STD_PHILIPS_SLOT_DEFAULT_CONFIG(I2S_DATA_BIT_WIDTH_16BIT, I2S_SLOT_MODE_STEREO),
        .gpio_cfg = {
            .mclk = PIN_I2S_MCLK,
            .bclk = PIN_I2S_BCLK,
            .ws = PIN_I2S_WS,
            .dout = PIN_I2S_DOUT,
            .din = PIN_I2S_DIN,
        },
    };
    std_cfg.clk_cfg.mclk_multiple = I2S_MCLK_MULTIPLE_256;
    ESP_RETURN_ON_ERROR(i2s_channel_init_std_mode(s_tx, &std_cfg), TAG, "i2s tx");
    ESP_RETURN_ON_ERROR(i2s_channel_init_std_mode(s_rx, &std_cfg), TAG, "i2s rx");

    audio_codec_i2s_cfg_t i2s_cfg = {
        .port = I2S_NUM_0,
        .rx_handle = s_rx,
        .tx_handle = s_tx,
    };
    s_data_if = audio_codec_new_i2s_data(&i2s_cfg);
    ESP_RETURN_ON_FALSE(s_data_if, ESP_FAIL, TAG, "i2s data interface");
    return ESP_OK;
}

static const esp_codec_dev_sample_info_t STEREO_FS = {
    .bits_per_sample = 16,
    .channel = 2,
    .sample_rate = SAMPLE_RATE,
    .mclk_multiple = 256,
};

static esp_err_t init_codec(void)
{
    audio_codec_i2c_cfg_t i2c_cfg = {
        .port = I2C_NUM_0,
        .addr = ES8311_CODEC_DEFAULT_ADDR,
        .bus_handle = s_i2c,
    };
    const audio_codec_ctrl_if_t *ctrl_if = audio_codec_new_i2c_ctrl(&i2c_cfg);
    const audio_codec_gpio_if_t *gpio_if = audio_codec_new_gpio();
    ESP_RETURN_ON_FALSE(ctrl_if && gpio_if, ESP_FAIL, TAG, "codec interfaces");

    es8311_codec_cfg_t es_cfg = {
        .ctrl_if = ctrl_if,
        .gpio_if = gpio_if,
        .codec_mode = ESP_CODEC_DEV_WORK_MODE_DAC,
        .pa_pin = -1, /* the amp sits behind the TCA9555, driven by board_set_amp */
        .use_mclk = true,
        .hw_gain = {
            .pa_voltage = 5.0,
            .codec_dac_voltage = 3.3,
        },
    };
    const audio_codec_if_t *codec_if = es8311_codec_new(&es_cfg);
    ESP_RETURN_ON_FALSE(codec_if, ESP_FAIL, TAG, "es8311");

    esp_codec_dev_cfg_t dev_cfg = {
        .dev_type = ESP_CODEC_DEV_TYPE_OUT,
        .codec_if = codec_if,
        .data_if = s_data_if,
    };
    s_codec = esp_codec_dev_new(&dev_cfg);
    ESP_RETURN_ON_FALSE(s_codec, ESP_FAIL, TAG, "codec device");

    esp_codec_dev_sample_info_t fs = STEREO_FS;
    ESP_RETURN_ON_FALSE(esp_codec_dev_open(s_codec, &fs) == ESP_CODEC_DEV_OK, ESP_FAIL, TAG, "codec open");
    return ESP_OK;
}

static esp_err_t init_mic(void)
{
    audio_codec_i2c_cfg_t i2c_cfg = {
        .port = I2C_NUM_0,
        .addr = ES7210_CODEC_DEFAULT_ADDR,
        .bus_handle = s_i2c,
    };
    const audio_codec_ctrl_if_t *ctrl_if = audio_codec_new_i2c_ctrl(&i2c_cfg);
    ESP_RETURN_ON_FALSE(ctrl_if, ESP_FAIL, TAG, "es7210 control");

    es7210_codec_cfg_t es_cfg = {
        .ctrl_if = ctrl_if,
        /* Two mics keep the ES7210 in plain I2S (MIC1 left, MIC2 right); a third would switch it to TDM. */
        .mic_selected = ES7210_SEL_MIC1 | ES7210_SEL_MIC2,
    };
    const audio_codec_if_t *codec_if = es7210_codec_new(&es_cfg);
    ESP_RETURN_ON_FALSE(codec_if, ESP_FAIL, TAG, "es7210");

    esp_codec_dev_cfg_t dev_cfg = {
        .dev_type = ESP_CODEC_DEV_TYPE_IN,
        .codec_if = codec_if,
        .data_if = s_data_if,
    };
    s_mic = esp_codec_dev_new(&dev_cfg);
    ESP_RETURN_ON_FALSE(s_mic, ESP_FAIL, TAG, "mic device");

    esp_codec_dev_sample_info_t fs = STEREO_FS;
    if (esp_codec_dev_open(s_mic, &fs) != ESP_CODEC_DEV_OK) {
        esp_codec_dev_delete(s_mic);
        s_mic = NULL;
        return ESP_FAIL;
    }
    esp_codec_dev_set_in_gain(s_mic, MIC_GAIN_DB);
    return ESP_OK;
}

esp_err_t board_init(void)
{
    ESP_RETURN_ON_ERROR(init_i2c(), TAG, "i2c");
    ESP_RETURN_ON_ERROR(init_i2s(), TAG, "i2s");
    ESP_RETURN_ON_ERROR(init_codec(), TAG, "codec");
    if (init_mic() != ESP_OK) ESP_LOGE(TAG, "microphones unavailable; playback still works");
    ESP_LOGI(TAG, "audio ready%s", s_mic ? " with microphones" : "");
    return ESP_OK;
}

bool board_has_mic(void)
{
    return s_mic != NULL;
}

esp_err_t board_read_mic(int16_t *mono, size_t samples)
{
    static int16_t frames[2 * FRAME_CHUNK];
    if (!s_mic) return ESP_ERR_INVALID_STATE;
    while (samples) {
        size_t n = samples > FRAME_CHUNK ? FRAME_CHUNK : samples;
        if (esp_codec_dev_read(s_mic, frames, (int)(n * 2 * sizeof(int16_t))) != ESP_CODEC_DEV_OK) return ESP_FAIL;
        for (size_t i = 0; i < n; i++) mono[i] = frames[2 * i];
        mono += n;
        samples -= n;
    }
    return ESP_OK;
}

esp_err_t board_set_volume(int volume)
{
    if (!s_codec) return ESP_ERR_INVALID_STATE;
    if (volume < 0) volume = 0;
    if (volume > 100) volume = 100;
    return esp_codec_dev_set_out_vol(s_codec, volume) == ESP_CODEC_DEV_OK ? ESP_OK : ESP_FAIL;
}

esp_err_t board_write(const void *pcm, size_t len)
{
    static int16_t frames[2 * FRAME_CHUNK];
    if (!s_codec) return ESP_ERR_INVALID_STATE;
    const int16_t *in = pcm;
    size_t samples = len / sizeof(int16_t);
    while (samples) {
        size_t n = samples > FRAME_CHUNK ? FRAME_CHUNK : samples;
        for (size_t i = 0; i < n; i++) frames[2 * i] = frames[2 * i + 1] = in[i];
        if (esp_codec_dev_write(s_codec, frames, (int)(n * 2 * sizeof(int16_t))) != ESP_CODEC_DEV_OK) return ESP_FAIL;
        in += n;
        samples -= n;
    }
    return ESP_OK;
}
