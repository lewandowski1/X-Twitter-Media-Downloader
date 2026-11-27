// Chrome only: the page that convert.js runs in. background.js opens and closes it.
import { convert } from './convert.js';

const running = new Map(); // job id -> AbortController
const made = new Map(); // job id -> blob address

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.target !== 'offscreen') return;
  const { id } = msg;
  if (msg.type === 'start') start(id, msg.job);
  else if (msg.type === 'cancel') running.get(id)?.abort();
  else if (msg.type === 'release') {
    URL.revokeObjectURL(made.get(id));
    made.delete(id);
  }
});

async function start(id, job) {
  const tell = (message) => chrome.runtime.sendMessage({ target: 'background', id, ...message }).catch(() => {});
  const control = new AbortController();
  running.set(id, control);
  let last = 0;
  try {
    const blob = await convert(job, (part) => {
      if (Date.now() - last < 100) return;
      last = Date.now();
      tell({ type: 'progress', part });
    }, control.signal);
    const url = URL.createObjectURL(blob);
    made.set(id, url);
    await tell({ type: 'made', url });
  } catch (err) {
    await tell({ type: 'failed', name: err?.name, message: err?.message });
  } finally {
    running.delete(id);
  }
}
