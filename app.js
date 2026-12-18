import createMask from "./mask.js";

const AUDIO_RATE = 22050;
const canvas = document.getElementById("view");
const subEl = document.getElementById("sub");
const statusEl = document.getElementById("status");
const lineEl = document.getElementById("line");
const sayBtn = document.getElementById("say");
const faceBtn = document.getElementById("face");
const helpBtn = document.getElementById("helpbtn");
const helpEl = document.getElementById("help");
const gate = document.getElementById("gate");
const ctx2d = canvas.getContext("2d", { alpha: false });

const wasm = await createMask();
const api = {
  boot: wasm.cwrap("mask_boot", null, []),
  resize: wasm.cwrap("mask_resize", null, ["number", "number"]),
  frame: wasm.cwrap("mask_frame", null, ["number"]),
  key: wasm.cwrap("mask_key", null, ["number"]),
  say: wasm.cwrap("mask_say", null, ["string", "number"]),
  mouse: wasm.cwrap("mask_mouse", null, ["number", "number", "number"]),
  face: wasm.cwrap("mask_face", null, ["number"]),
  cells: wasm.cwrap("mask_cells", "number", []),
  width: wasm.cwrap("mask_width", "number", []),
  height: wasm.cwrap("mask_height", "number", []),
  status: wasm.cwrap("mask_status", "string", []),
  subtitle: wasm.cwrap("mask_subtitle", "string", []),
  subLen: wasm.cwrap("mask_sub_len", "number", []),
  subVis: wasm.cwrap("mask_sub_vis", "number", []),
  pcm: wasm.cwrap("mask_pcm", "number", []),
  pcmCount: wasm.cwrap("mask_pcm_count", "number", [])
};

api.boot();

let lain = false;
let audioCtx = null;
let pump = null;
let last = performance.now();
let cols = 72;
let rows = 36;
let pointerOn = false;

function clamp(v, lo, hi) {
  return v < lo ? lo : (v > hi ? hi : v);
}

function fit() {
  const rect = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.floor(rect.width * dpr));
  canvas.height = Math.max(1, Math.floor(rect.height * dpr));
  if (lain) {
    cols = clamp(Math.floor(rect.width / 10), 32, 72);
    rows = clamp(Math.floor(rect.height / 16), 18, 36);
  } else {
    // Один поток WASM держит череп около 30 кадров, если лучей примерно 18 рядов Брайля.
    cols = 32;
    rows = 18;
    const fitCols = Math.floor(rect.width / 6);
    const fitRows = Math.floor(rect.height / 10);
    if (fitCols < cols) cols = Math.max(24, fitCols);
    if (fitRows < rows) rows = Math.max(14, fitRows);
  }
  api.resize(cols, rows);
}

function cellMetrics() {
  const w = canvas.width;
  const h = canvas.height;
  const scale = Math.min(w / (cols * 9), h / (rows * 16));
  const cw = 9 * scale;
  const ch = 16 * scale;
  return {
    cw,
    ch,
    ox: (w - cw * cols) / 2,
    oy: (h - ch * rows) / 2
  };
}

function wrapStable(full, vis, width) {
  if (!full || vis <= 0) return "";
  const cols = Math.max(12, width);
  let brk = full.length;
  if (brk > cols) {
    brk = cols;
    while (brk > 0 && full[brk] !== " ") brk--;
    if (brk === 0) brk = cols;
  }
  const l1n = Math.min(vis, brk);
  const line1 = full.slice(0, l1n);
  let line2 = "";
  if (vis > brk) {
    let pos = brk;
    while (pos < full.length && full[pos] === " ") pos++;
    if (vis > pos) line2 = full.slice(pos, Math.min(vis, pos + cols));
  }
  const typing = vis < full.length;
  if (!line2) return line1 + (typing ? "_" : "");
  return line1 + "\n" + line2 + (typing ? "_" : "");
}

const CP437 = [
  0,
  [0b0100, 0, 0b0001, 0, 0b0100, 0, 0b0001, 0],
  [0b1010, 0b0101, 0b1010, 0b0101, 0b1010, 0b0101, 0b1010, 0b0101],
  [0b1110, 0b0111, 0b1101, 0b1011, 0b1110, 0b0111, 0b1101, 0b1011],
  [0b1111, 0b1111, 0b1111, 0b1111, 0b1111, 0b1111, 0b1111, 0b1111],
  [0b1111, 0b1111, 0b1111, 0b1111, 0, 0, 0, 0],
  [0, 0, 0, 0, 0b1111, 0b1111, 0b1111, 0b1111]
];

let glyphCanvas = null;
let glyphCtx = null;
let glyphImage = null;

function paintBlocks(bytes, ox, oy, cw, ch) {
  const tw = cols * 4;
  const th = rows * 8;
  if (!glyphCanvas || glyphCanvas.width !== tw || glyphCanvas.height !== th) {
    glyphCanvas = document.createElement("canvas");
    glyphCanvas.width = tw;
    glyphCanvas.height = th;
    glyphCtx = glyphCanvas.getContext("2d", { alpha: true });
    glyphImage = glyphCtx.createImageData(tw, th);
  }
  const d = glyphImage.data;
  d.fill(0);
  for (let i = 0; i < cols * rows; i++) {
    const o = i * 8;
    if (bytes[o] !== 2) continue;
    const rowsMask = CP437[bytes[o + 1]] || CP437[4];
    const r = bytes[o + 2];
    const g = bytes[o + 3];
    const b = bytes[o + 4];
    const cx = (i % cols) * 4;
    const cy = (i / cols | 0) * 8;
    for (let py = 0; py < 8; py++) {
      const bits = rowsMask[py];
      if (!bits) continue;
      let p = ((cy + py) * tw + cx) * 4;
      for (let px = 0; px < 4; px++, p += 4) {
        if (bits & (1 << (3 - px))) {
          d[p] = r;
          d[p + 1] = g;
          d[p + 2] = b;
          d[p + 3] = 255;
        }
      }
    }
  }
  glyphCtx.putImageData(glyphImage, 0, 0);
  ctx2d.imageSmoothingEnabled = false;
  ctx2d.drawImage(glyphCanvas, ox, oy, cw * cols, ch * rows);
}

function drawDot(x, y, r) {
  ctx2d.beginPath();
  ctx2d.arc(x, y, r, 0, Math.PI * 2);
  ctx2d.fill();
}

function paint() {
  const w = canvas.width;
  const h = canvas.height;
  const { cw, ch, ox, oy } = cellMetrics();
  ctx2d.setTransform(1, 0, 0, 1, 0, 0);
  ctx2d.fillStyle = "#000";
  ctx2d.fillRect(0, 0, w, h);

  const ptr = api.cells();
  const bytes = new Uint8Array(wasm.HEAPU8.buffer, ptr, cols * rows * 8);
  if (lain) {
    paintBlocks(bytes, ox, oy, cw, ch);
    for (let i = 0; i < cols * rows; i++) {
      const o = i * 8;
      if (bytes[o] !== 3) continue;
      const x = ox + (i % cols) * cw;
      const y = oy + (i / cols | 0) * ch;
      ctx2d.fillStyle = `rgb(${bytes[o + 2]},${bytes[o + 3]},${bytes[o + 4]})`;
      ctx2d.font = `${Math.floor(ch * 0.8)}px ui-monospace, monospace`;
      ctx2d.textBaseline = "middle";
      ctx2d.fillText(String.fromCharCode(bytes[o + 1]), x + cw * 0.15, y + ch * 0.55);
    }
    return;
  }
  const braille = [
    [0.30, 0.14], [0.30, 0.36], [0.30, 0.58],
    [0.70, 0.14], [0.70, 0.36], [0.70, 0.58],
    [0.30, 0.80], [0.70, 0.80]
  ];

  for (let i = 0; i < cols * rows; i++) {
    const o = i * 8;
    const kind = bytes[o];
    if (!kind) continue;
    const x = ox + (i % cols) * cw;
    const y = oy + Math.floor(i / cols) * ch;
    const r = bytes[o + 2];
    const g = bytes[o + 3];
    const b = bytes[o + 4];
    const color = `rgb(${r},${g},${b})`;
    ctx2d.fillStyle = color;

    if (kind === 1) {
      const mask = bytes[o + 1];
      const rad = Math.max(1.2, Math.min(cw, ch) * (bytes[o + 5] ? 0.16 : 0.13));
      for (let bit = 0; bit < 8; bit++) {
        if (mask & (1 << bit)) {
          drawDot(x + braille[bit][0] * cw, y + braille[bit][1] * ch, rad);
        }
      }
    } else if (kind === 4) {
      const id = bytes[o + 1];
      const cx = x + cw * 0.5;
      const cy = y + ch * 0.5;
      if (id === 2 || id === 3) {
        ctx2d.beginPath();
        if (id === 2) {
          ctx2d.moveTo(cx, cy + ch * 0.28);
          ctx2d.lineTo(cx - cw * 0.28, cy - ch * 0.22);
          ctx2d.lineTo(cx + cw * 0.28, cy - ch * 0.22);
        } else {
          ctx2d.moveTo(cx, cy - ch * 0.28);
          ctx2d.lineTo(cx - cw * 0.28, cy + ch * 0.22);
          ctx2d.lineTo(cx + cw * 0.28, cy + ch * 0.22);
        }
        ctx2d.closePath();
        ctx2d.fill();
      } else {
        drawDot(cx, cy, Math.min(cw, ch) * (id === 5 ? 0.16 : id === 6 ? 0.28 : 0.22));
        if (id === 6) {
          ctx2d.strokeStyle = color;
          ctx2d.lineWidth = Math.max(1, cw * 0.08);
          ctx2d.beginPath();
          ctx2d.arc(cx, cy, Math.min(cw, ch) * 0.34, 0, Math.PI * 2);
          ctx2d.stroke();
        }
      }
    }
  }
}

function pushAudio() {
  if (!pump) return;
  const n = api.pcmCount();
  if (n <= 0) return;
  const ptr = api.pcm();
  const src = new Float32Array(wasm.HEAPF32.buffer, ptr, n);
  const dstRate = audioCtx.sampleRate;
  const outN = Math.max(1, Math.round(n * dstRate / AUDIO_RATE));
  const out = new Float32Array(outN);
  const ratio = AUDIO_RATE / dstRate;
  for (let i = 0; i < outN; i++) {
    const x = i * ratio;
    const i0 = Math.floor(x);
    const f = x - i0;
    const a = src[i0] || 0;
    const b = src[Math.min(n - 1, i0 + 1)] || a;
    out[i] = a + (b - a) * f;
  }
  pump.port.postMessage(out);
}

async function armAudio() {
  if (audioCtx) {
    if (audioCtx.state === "suspended") await audioCtx.resume();
    return;
  }
  audioCtx = new AudioContext();
  await audioCtx.audioWorklet.addModule("./audio-worklet.js");
  pump = new AudioWorkletNode(audioCtx, "mask-pump");
  pump.connect(audioCtx.destination);
  if (audioCtx.state === "suspended") await audioCtx.resume();
}

function dismissGate() {
  gate.hidden = true;
  armAudio().catch(() => {});
}

function toggleFace() {
  dismissGate();
  lain = !lain;
  api.face(lain ? 1 : 0);
  faceBtn.textContent = lain ? "лэйн" : "череп";
  fit();
}

function runSayCommand(text) {
  const cmd = text.trim().toLowerCase();
  if (cmd === "-help" || cmd === "-h" || cmd === "--help") {
    helpEl.hidden = false;
    return true;
  }
  if (cmd === "-f") {
    toggleFace();
    return true;
  }
  const key = {
    "-v": "v",
    "-d": "d",
    "-m": "m",
    "-z": "z",
    "-a": "a",
    "-r": "r"
  }[cmd];
  if (!key) return false;
  dismissGate();
  api.key(key.charCodeAt(0));
  return true;
}

function say() {
  const text = lineEl.value.trim();
  if (!text) return;
  if (runSayCommand(text)) {
    lineEl.value = "";
    return;
  }
  dismissGate();
  api.say(text, 10);
  lineEl.value = "";
}

function frame(now) {
  const dt = Math.min(0.1, Math.max(0.001, (now - last) / 1000));
  last = now;
  api.frame(dt);
  paint();
  pushAudio();
  const full = api.subtitle() || "";
  subEl.textContent = wrapStable(full, api.subVis(), Math.max(24, cols - 4));
  statusEl.textContent = api.status() || "";
  requestAnimationFrame(frame);
}

faceBtn.addEventListener("click", toggleFace);
sayBtn.addEventListener("click", say);
lineEl.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    say();
  }
});
function toggleHelp() {
  helpEl.hidden = !helpEl.hidden;
}

document.getElementById("arm").addEventListener("click", dismissGate);
helpBtn.addEventListener("click", toggleHelp);

window.addEventListener("keydown", (event) => {
  if (event.target === lineEl) return;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  const key = event.key.length === 1 ? event.key : "";
  if (!key) return;
  if (key === "h" || key === "H" || key === "?") {
    event.preventDefault();
    toggleHelp();
    return;
  }
  if (key === "f" || key === "F") {
    event.preventDefault();
    toggleFace();
    return;
  }
  if ("vdmzavrVDMZAR".includes(key)) {
    event.preventDefault();
    dismissGate();
    api.key(key.charCodeAt(0));
  }
});

canvas.addEventListener("pointerdown", dismissGate);
canvas.addEventListener("pointermove", (event) => {
  const rect = canvas.getBoundingClientRect();
  const x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  const y = 1 - ((event.clientY - rect.top) / rect.height) * 2;
  pointerOn = true;
  api.mouse(x, y, 1);
});
canvas.addEventListener("pointerleave", () => {
  pointerOn = false;
  api.mouse(0, 0, 0);
});

window.addEventListener("resize", fit);
fit();
requestAnimationFrame(frame);

void pointerOn;
