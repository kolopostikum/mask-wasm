class MaskPump extends AudioWorkletProcessor {
  constructor() {
    super();
    this.queue = [];
    this.offset = 0;
    this.port.onmessage = (event) => {
      if (event.data) this.queue.push(event.data);
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0][0];
    let i = 0;
    while (i < out.length) {
      if (this.queue.length === 0) {
        out.fill(0, i);
        break;
      }
      const block = this.queue[0];
      const n = Math.min(out.length - i, block.length - this.offset);
      out.set(block.subarray(this.offset, this.offset + n), i);
      this.offset += n;
      i += n;
      if (this.offset >= block.length) {
        this.queue.shift();
        this.offset = 0;
      }
    }
    if (this.queue.length > 12) this.queue.splice(0, this.queue.length - 6);
    return true;
  }
}

registerProcessor("mask-pump", MaskPump);
