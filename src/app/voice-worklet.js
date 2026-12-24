/* global AudioWorkletProcessor, registerProcessor */
/**
 * 마이크 소리를 모아 화면으로 넘긴다. 형식 변환은 src/lib/voice-audio.ts 가 한다.
 * AudioWorklet 은 따로 읽는 파일이라 번들에 넣지 않는다. CSP 가 막으므로 blob: 이나 data: 로도 만들지 않는다.
 */
const FRAMES = 2048;

class VoiceCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = new Float32Array(FRAMES);
    this.length = 0;
  }

  process([input]) {
    const channel = input && input[0];
    if (!channel) return true;
    for (let i = 0; i < channel.length; i += 1) {
      this.buffer[this.length] = channel[i];
      this.length += 1;
      if (this.length === FRAMES) {
        this.port.postMessage(this.buffer.slice());
        this.length = 0;
      }
    }
    return true;
  }
}

registerProcessor('voice-capture', VoiceCapture);
