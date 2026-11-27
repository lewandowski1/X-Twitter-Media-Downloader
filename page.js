// Runs in the page's own world. X loads posts as JSON; this reads the video addresses out of those
// answers and hands them to content.js. It changes nothing and sends nothing anywhere.
(() => {
  'use strict';
  if (window.__postMediaSaver) return;
  window.__postMediaSaver = true;

  // X's own servers. What isn't JSON about videos is skipped in read().
  function isApi(url) {
    try {
      return /(^|\.)(x|twitter)\.com$/.test(new URL(String(url), location.href).hostname);
    } catch {
      return false;
    }
  }

  let answers = 0; // JSON answers seen that mention videos, for the popup's details
  window.addEventListener('message', (e) => {
    if (e.source !== window || e.data?.postMediaSaver !== 'ping') return;
    window.postMessage({ postMediaSaver: 'pong', answers }, location.origin);
  });

  // Only what content.js needs of a post: whose it is, its videos and the post it quotes.
  function collect(json) {
    const found = new Map();
    const stack = [[json, null]];
    while (stack.length) {
      const [node, parent] = stack.pop();
      if (!node || typeof node !== 'object') continue;
      const media = node.extended_entities?.media;
      const id = node.id_str ?? parent?.rest_id;
      if (id && (Array.isArray(media) || node.quoted_status_id_str)) {
        const videos = (Array.isArray(media) ? media : [])
          .filter((m) => m?.video_info?.variants)
          .map((m) => ({
            type: m.type,
            poster: m.media_url_https,
            original_info: { width: m.original_info?.width, height: m.original_info?.height },
            video_info: { duration_millis: m.video_info.duration_millis, variants: m.video_info.variants },
          }));
        if (videos.length || node.quoted_status_id_str) found.set(id, { videos, quoted: node.quoted_status_id_str ?? null });
      }
      for (const child of Object.values(node)) if (child && typeof child === 'object') stack.push([child, node]);
    }
    if (found.size) window.postMessage({ postMediaSaver: 'media', posts: [...found] }, location.origin);
  }

  function read(text) {
    if (typeof text !== 'string' || !(text.includes('video_info') || text.includes('quoted_status_id_str'))) return;
    answers++;
    try {
      collect(JSON.parse(text));
    } catch {
      // not JSON after all
    }
  }

  const { open } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (method, url) {
    if (isApi(url)) {
      this.addEventListener('load', () => {
        try {
          if (this.responseType === '' || this.responseType === 'text') read(this.responseText);
          else if (this.responseType === 'json') collect(this.response);
        } catch {
          // never get in X's way
        }
      });
    }
    return open.apply(this, arguments);
  };

  const { fetch } = window;
  window.fetch = function (input) {
    const answer = fetch.apply(this, arguments);
    if (isApi(input?.url ?? input)) {
      answer
        .then((res) => (/json/.test(res.headers.get('content-type') ?? '') ? res.clone().text() : null))
        .then(read)
        .catch(() => {});
    }
    return answer;
  };
})();
