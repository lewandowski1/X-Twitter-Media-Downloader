// The MP3 and GIF encoding, off the page's own thread. Each message gets one answer.
import { GIFEncoder, quantize } from './vendor/gifenc.js';
import { Mp3Encoder } from './vendor/lamejs.js';

const KBPS = 192;
const BLOCK = 1152; // samples in an MP3 frame

const toInt16 = (samples) => {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.max(-1, Math.min(1, samples[i])) * 32767;
  return out;
};

function mp3({ channels, rate }) {
  const encoder = new Mp3Encoder(channels.length, rate, KBPS);
  const total = channels[0].length;
  const parts = [];
  for (let at = 0, block = 0; at < total; at += BLOCK, block++) {
    const [left, right] = channels.map((c) => toInt16(c.subarray(at, at + BLOCK)));
    const bytes = right ? encoder.encodeBuffer(left, right) : encoder.encodeBuffer(left);
    if (bytes.length) parts.push(new Uint8Array(bytes));
    if (block % 100 === 0) postMessage({ type: 'progress', part: at / total });
  }
  const last = encoder.flush();
  if (last.length) parts.push(new Uint8Array(last));
  return parts;
}

// Each pixel's nearest palette colour, remembered per colour at 6 bits a channel. (gifenc's own
// applyPalette compares at 5 bits, which turns near-whites visibly grey.)
function nearest(rgba, palette) {
  const size = rgba.length / 4;
  const out = new Uint8Array(size);
  const known = new Int16Array(1 << 18).fill(-1);
  const flat = Int32Array.from(palette.flat());
  for (let i = 0, p = 0; i < size; i++, p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const key = ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
    let at = known[key];
    if (at < 0) {
      let least = Infinity;
      for (let c = 0; c < flat.length; c += 3) {
        const dr = r - flat[c];
        const dg = g - flat[c + 1];
        const db = b - flat[c + 2];
        const distance = dr * dr + dg * dg + db * db;
        if (distance < least) {
          least = distance;
          at = c / 3;
        }
      }
      known[key] = at;
    }
    out[i] = at;
  }
  return out;
}

// Pixels that hardly change from what's already showing are left see-through, so the frame before
// shows there. That makes the file a good deal smaller.
const CLOSE = 6; // the largest change per colour channel that counts as none
const CLEAR = 255; // the see-through colour's place in the palette

let gif = null;

function gifStart({ width, height, delay }) {
  gif = { encoder: GIFEncoder(), width, height, delay, showing: null };
}

function gifFrame({ pixels }) {
  const { encoder, width, height, delay, showing } = gif;
  const now = new Uint8ClampedArray(pixels);
  if (!showing) {
    const palette = quantize(now, 256);
    encoder.writeFrame(nearest(now, palette), width, height, { palette, delay, repeat: 0, dispose: 1 });
    gif.showing = now;
    return;
  }
  const size = width * height;
  const changed = new Uint8ClampedArray(now.length);
  const same = new Uint8Array(size);
  let count = 0;
  for (let i = 0; i < size; i++) {
    const p = i * 4;
    same[i] =
      Math.abs(now[p] - showing[p]) <= CLOSE &&
      Math.abs(now[p + 1] - showing[p + 1]) <= CLOSE &&
      Math.abs(now[p + 2] - showing[p + 2]) <= CLOSE ? 1 : 0;
    if (same[i]) continue;
    changed.set(now.subarray(p, p + 4), count * 4);
    showing.set(now.subarray(p, p + 4), p);
    count++;
  }
  const index = new Uint8Array(size).fill(CLEAR);
  let palette = [[0, 0, 0]];
  if (count) {
    const used = changed.slice(0, count * 4); // a copy: quantize reads the whole buffer behind an array
    palette = quantize(used, CLEAR);
    const colours = nearest(used, palette);
    for (let i = 0, n = 0; i < size; i++) if (!same[i]) index[i] = colours[n++];
  }
  while (palette.length < 256) palette.push([0, 0, 0]);
  encoder.writeFrame(index, width, height, { palette, delay, transparent: true, transparentIndex: CLEAR, dispose: 1 });
}

function gifEnd() {
  gif.encoder.finish();
  const bytes = gif.encoder.bytes();
  gif = null;
  return bytes;
}

const DO = { mp3, 'gif-start': gifStart, 'gif-frame': gifFrame, 'gif-end': gifEnd };

onmessage = ({ data }) => {
  try {
    postMessage({ type: 'result', result: DO[data.type](data) });
  } catch (err) {
    postMessage({ type: 'error', message: `Encoding failed: ${err?.message ?? err}` });
  }
};
