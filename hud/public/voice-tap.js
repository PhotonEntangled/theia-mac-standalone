/**
 * Taps the microphone for Jarvis's local voice.
 *
 * Runs on the audio thread. Converts whatever rate the microphone runs at to
 * 16 kHz, 16-bit mono (what the voice detector and speech-to-text expect) and
 * hands it to the page about ten times a second.
 */
class VoiceTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.out = new Int16Array(1536);   // 96 ms at 16 kHz
    this.filled = 0;
    this.sum = 0;
    this.count = 0;
    this.position = 0;
    this.step = sampleRate / 16000;    // input samples per output sample
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i++) {
      // Each output sample is the average of the input samples that fall into it.
      this.sum += channel[i];
      this.count += 1;
      this.position += 1;
      if (this.position < this.step) continue;
      this.position -= this.step;
      const value = Math.max(-1, Math.min(1, this.sum / this.count));
      this.sum = 0;
      this.count = 0;
      this.out[this.filled++] = value * 32767;
      if (this.filled === this.out.length) {
        this.port.postMessage(this.out.slice(0));
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('voice-tap', VoiceTap);
