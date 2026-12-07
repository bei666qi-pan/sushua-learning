class LivePcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.position = 0;
    this.output = [];
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel || !channel.length) return true;
    const step = sampleRate / 16000;
    while (this.position < channel.length) {
      const sample = Math.max(-1, Math.min(1, channel[Math.floor(this.position)]));
      this.output.push(sample < 0 ? sample * 32768 : sample * 32767);
      this.position += step;
    }
    this.position -= channel.length;
    if (this.output.length >= 1600) {
      const pcm = new Int16Array(this.output);
      this.output = [];
      this.port.postMessage(pcm, [pcm.buffer]);
    }
    return true;
  }
}

registerProcessor('live-pcm', LivePcmProcessor);
