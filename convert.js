// Makes an MP3 or a GIF from a video on X, on this computer. Runs in a page (see background.js); the
// heavy part is in encode-worker.js.
const GIF_SECONDS = 30; // longest GIF; keep in step with content.js
const GIF_WIDTH = 480;
const GIF_HEIGHT = 600;
const MP3_MINUTES = 20; // the whole sound is held in memory while it's encoded
const MP3_RATE = 44100;

export async function convert(job, progress, signal) {
  if (job.kind === 'mp3' && job.seconds > MP3_MINUTES * 60) {
    throw new Error(`MP3s can be made of videos up to ${MP3_MINUTES} minutes. Save the MP4 instead.`);
  }
  const video = await load(job.url, (part) => progress(part * 0.25), signal);
  const rest = (part) => progress(0.25 + part * 0.75);
  return job.kind === 'mp3' ? toMp3(video, rest, signal) : toGif(video, job.smooth, rest, signal);
}

async function load(url, progress, signal) {
  const res = await fetch(url, { signal, credentials: 'omit' });
  if (!res.ok) throw new Error(`X didn't hand over the video (${res.status}). Reload the page and try again.`);
  const total = Number(res.headers.get('content-length')) || 0;
  const parts = [];
  let got = 0;
  for (const reader = res.body.getReader(); ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    parts.push(value);
    got += value.length;
    if (total) progress(Math.min(1, got / total));
  }
  return new Blob(parts, { type: 'video/mp4' });
}

// A worker whose messages are answered one at a time.
function startWorker(signal) {
  const worker = new Worker(new URL('./encode-worker.js', import.meta.url), { type: 'module' });
  let waiting = null;
  const fail = (err) => {
    worker.terminate();
    waiting?.reject(err);
    waiting = null;
  };
  const abort = () => fail(new DOMException('Cancelled', 'AbortError'));
  signal.addEventListener('abort', abort);
  worker.onmessage = ({ data }) => {
    if (data.type === 'progress') return waiting?.progress?.(data.part);
    const { resolve, reject } = waiting ?? {};
    waiting = null;
    if (data.type === 'error') reject?.(new Error(data.message));
    else resolve?.(data.result);
  };
  worker.onerror = (e) => fail(new Error(e.message || 'The encoder stopped.'));
  return {
    ask(message, transfer = [], progress = null) {
      signal.throwIfAborted();
      return new Promise((resolve, reject) => {
        waiting = { resolve, reject, progress };
        worker.postMessage(message, transfer);
      });
    },
    stop() {
      signal.removeEventListener('abort', abort);
      worker.terminate();
    },
  };
}

// ---------- MP3 ----------

async function toMp3(video, progress, signal) {
  let sound;
  try {
    sound = await new OfflineAudioContext(2, 1, MP3_RATE).decodeAudioData(await video.arrayBuffer());
  } catch {
    throw new Error("This video has no sound, or it couldn't be read.");
  }
  signal.throwIfAborted();
  if (sound.length === 0) throw new Error('This video has no sound.');
  // Copies, so that they can be handed over to the worker.
  const channels = Array.from({ length: Math.min(2, sound.numberOfChannels) }, (_, i) => sound.getChannelData(i).slice());
  const worker = startWorker(signal);
  try {
    const parts = await worker.ask({ type: 'mp3', channels, rate: MP3_RATE }, channels.map((c) => c.buffer), progress);
    return new Blob(parts, { type: 'audio/mpeg' });
  } finally {
    worker.stop();
  }
}

// ---------- GIF ----------

const once = (target, name, signal) =>
  new Promise((resolve, reject) => {
    const stop = new AbortController();
    const end = (fn, value) => {
      stop.abort();
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => end(reject, new Error('The video took too long to read.')), 20000);
    target.addEventListener(name, () => end(resolve), { signal: stop.signal });
    target.addEventListener('error', () => end(reject, new Error("The video couldn't be read.")), { signal: stop.signal });
    signal.addEventListener('abort', () => end(reject, new DOMException('Cancelled', 'AbortError')), { signal: stop.signal });
  });

async function toGif(blob, smooth, progress, signal) {
  const url = URL.createObjectURL(blob);
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  const worker = startWorker(signal);
  try {
    const ready = once(video, 'loadeddata', signal);
    video.src = url;
    await ready;
    const scale = Math.min(1, GIF_WIDTH / video.videoWidth, GIF_HEIGHT / video.videoHeight);
    const width = Math.max(1, Math.round(video.videoWidth * scale));
    const height = Math.max(1, Math.round(video.videoHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true, alpha: false });
    context.imageSmoothingQuality = 'high';

    const seconds = Math.min(video.duration, GIF_SECONDS);
    // GIF times are whole hundredths of a second: 20 frames a second for X's own GIFs, 12.5 otherwise.
    const delay = smooth && seconds <= 15 ? 50 : 80;
    const count = Math.max(1, Math.floor((seconds * 1000) / delay));
    await worker.ask({ type: 'gif-start', width, height, delay });
    for (let i = 0; i < count; i++) {
      // The middle of the frame's time, and never past the end, where browsers differ.
      const at = Math.min(((i + 0.5) * delay) / 1000, Math.max(0, video.duration - 0.05));
      if (Math.abs(video.currentTime - at) > 0.001) {
        const sought = once(video, 'seeked', signal);
        video.currentTime = at;
        await sought;
      }
      context.drawImage(video, 0, 0, width, height);
      const { data } = context.getImageData(0, 0, width, height);
      await worker.ask({ type: 'gif-frame', pixels: data.buffer }, [data.buffer]);
      progress((i + 1) / count);
    }
    return new Blob([await worker.ask({ type: 'gif-end' })], { type: 'image/gif' });
  } finally {
    worker.stop();
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
}
