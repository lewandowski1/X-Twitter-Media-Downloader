// Saves the files. MP4s are downloaded straight from X's video server. MP3s and GIFs are made on this
// computer by convert.js, which needs a page: in Chrome an offscreen document (offscreen.html), in
// Firefox this script's own background page.
import { convert } from './convert.js';

const ext = globalThis.browser ?? globalThis.chrome;

// ---------- checking what the page asks for ----------

function readJob(job) {
  const url = new URL(job.url);
  if (url.protocol !== 'https:' || url.hostname !== 'video.twimg.com' || !url.pathname.endsWith('.mp4')) {
    throw new Error("That isn't a video on X.");
  }
  if (!['mp4', 'mp3', 'gif'].includes(job.kind)) throw new Error('Unknown format.');
  if (!/^[A-Za-z0-9_-]{1,120}\.(mp4|mp3|gif)$/.test(job.name) || !job.name.endsWith(`.${job.kind}`)) {
    throw new Error('Unknown file name.');
  }
  return { kind: job.kind, url: url.href, name: job.name, seconds: Number(job.seconds) || 0, smooth: Boolean(job.smooth) };
}

// ---------- downloading a file ----------

// Resolves when the file is on disk. `progress` gets 0 to 1 where the size is known.
function download(url, filename, signal, progress) {
  return new Promise((resolve, reject) => {
    let id = null;
    let timer = null;
    const end = (fn, value) => {
      clearInterval(timer);
      ext.downloads.onChanged.removeListener(changed);
      signal.removeEventListener('abort', abort);
      fn(value);
    };
    const changed = (delta) => {
      if (delta.id !== id || !delta.state) return;
      if (delta.state.current === 'complete') end(resolve);
      else if (delta.state.current === 'interrupted') {
        // Cancelled from the browser's own list, or in a Save As dialog, isn't a fault.
        if (/USER_(CANCELED|SHUTDOWN)/.test(delta.error?.current ?? '')) end(reject, cancelled());
        else end(reject, new Error(`The download failed${delta.error?.current ? ` (${delta.error.current})` : ''}.`));
      }
    };
    const abort = () => {
      if (id !== null) ext.downloads.cancel(id).catch(() => {});
      end(reject, cancelled());
    };
    if (signal.aborted) return reject(cancelled());
    signal.addEventListener('abort', abort);
    ext.downloads.onChanged.addListener(changed);
    ext.downloads.download({ url, filename, conflictAction: 'uniquify' }).then(
      (started) => {
        id = started;
        if (signal.aborted) return ext.downloads.cancel(id).catch(() => {});
        const look = async () => {
          const [item] = await ext.downloads.search({ id });
          if (!item) return;
          if (item.state === 'complete') end(resolve); // before the listener knew its id
          else if (item.totalBytes > 0) progress?.(item.bytesReceived / item.totalBytes);
        };
        timer = setInterval(look, 300);
        look();
      },
      (err) => end(reject, /cancel/i.test(err?.message ?? '') ? cancelled() : new Error(`The download failed (${err?.message ?? err}).`)),
    );
  });
}

const cancelled = () => Object.assign(new Error('Cancelled'), { name: 'AbortError' });

// ---------- converting ----------

const jobs = new Map(); // job id -> { progress, resolve, reject }, for the offscreen document
let nextJob = 1;
let opening = null;
let closing = null;

async function openOffscreen() {
  await closing;
  const open = await ext.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  if (open.length) return;
  opening ??= ext.offscreen
    .createDocument({ url: 'offscreen.html', reasons: ['BLOBS', 'WORKERS'], justification: 'Makes MP3s and GIFs from videos.' })
    .finally(() => (opening = null));
  await opening;
}

async function closeIfIdle() {
  if (jobs.size) return;
  closing ??= ext.offscreen.closeDocument().catch(() => {}).finally(() => (closing = null));
  await closing;
}

async function convertOffscreen(job, signal, progress) {
  const id = `${Date.now()}-${nextJob++}`;
  // Listed before anything is awaited, so another job that ends meanwhile keeps the document open.
  const result = new Promise((resolve, reject) => jobs.set(id, { progress, resolve, reject }));
  const abort = () => {
    ext.runtime.sendMessage({ target: 'offscreen', type: 'cancel', id }).catch(() => {});
    jobs.get(id)?.reject(cancelled());
  };
  signal.addEventListener('abort', abort);
  result.catch(() => {});
  try {
    if (signal.aborted) throw cancelled();
    await openOffscreen();
    if (signal.aborted) throw cancelled();
    await ext.runtime.sendMessage({ target: 'offscreen', type: 'start', id, job });
    return { url: await result, release: () => ext.runtime.sendMessage({ target: 'offscreen', type: 'release', id }).catch(() => {}), id };
  } catch (err) {
    jobs.delete(id);
    await closeIfIdle();
    throw err;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function convertHere(job, signal, progress) {
  const url = URL.createObjectURL(await convert(job, progress, signal));
  return { url, release: () => URL.revokeObjectURL(url) };
}

async function save(job, signal, progress) {
  if (job.kind === 'mp4') return download(job.url, job.name, signal, progress);
  const made = await (ext.offscreen ? convertOffscreen : convertHere)(job, signal, progress);
  try {
    await download(made.url, job.name, signal);
  } finally {
    await made.release();
    if (made.id) {
      jobs.delete(made.id);
      await closeIfIdle();
    }
  }
}

// ---------- messages ----------

ext.runtime.onConnect.addListener((port) => {
  if (port.name !== 'save') return;
  const control = new AbortController();
  const tell = (msg) => {
    try {
      port.postMessage(msg);
    } catch {
      // the tab is gone
    }
  };
  port.onDisconnect.addListener(() => control.abort());
  port.onMessage.addListener((msg) => {
    if (msg.type === 'cancel') return control.abort();
    if (msg.type !== 'start') return;
    Promise.resolve()
      .then(() => save(readJob(msg.job), control.signal, (part) => tell({ type: 'progress', part })))
      .then(
        () => tell({ type: 'done' }),
        (err) => tell(err?.name === 'AbortError' ? { type: 'cancelled' } : { type: 'error', message: err?.message || 'Something went wrong.' }),
      );
  });
});

ext.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.target === 'background') {
    const job = jobs.get(msg.id);
    if (msg.type === 'progress') job?.progress(msg.part);
    else if (msg.type === 'made') job?.resolve(msg.url);
    else if (msg.type === 'failed') job?.reject(Object.assign(new Error(msg.message), { name: msg.name }));
    return undefined;
  }
  if (msg?.type === 'sizes' && Array.isArray(msg.urls)) {
    Promise.all(msg.urls.slice(0, 24).map(sizeOf)).then(reply);
    return true;
  }
  if (msg?.type === 'lookup' && /^\d{1,25}$/.test(msg.id)) {
    lookup(msg.id).then((posts) => reply({ posts }), () => reply({ posts: [] }));
    return true;
  }
  return undefined;
});

// The size of each MP4, from X's video server, for the menu. Only X's own video addresses.
async function sizeOf(address) {
  try {
    const url = new URL(address);
    if (url.protocol !== 'https:' || url.hostname !== 'video.twimg.com' || !url.pathname.endsWith('.mp4')) return null;
    const res = await fetch(url, { method: 'HEAD', credentials: 'omit' });
    const bytes = Number(res.headers.get('content-length'));
    return res.ok && bytes > 0 ? bytes : null;
  } catch {
    return null;
  }
}

// X's embed service, for a post that was on the page before the extension was. Public posts only.
async function lookup(id) {
  const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
  const res = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&lang=en&token=${token}`, { credentials: 'omit' });
  if (!res.ok) return [];
  const tweet = await res.json();
  const videos = (t) =>
    (t?.mediaDetails ?? [])
      .filter((m) => m.video_info?.variants)
      .map((m) => ({ type: m.type, poster: m.media_url_https, original_info: m.original_info, video_info: m.video_info }));
  const quoted = tweet.quoted_tweet;
  return [
    [id, { videos: videos(tweet), quoted: quoted?.id_str ?? null }],
    ...(quoted?.id_str ? [[quoted.id_str, { videos: videos(quoted), quoted: null }]] : []),
  ];
}
