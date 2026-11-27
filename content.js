// Adds a save button to posts with video on X. It sits in the top-left corner of the post's video,
// over it, so it takes no room in X's own layout (X rearranges its action rows to fit, and a button
// there made a narrow row flip back and forth). It only shows while the pointer is on the post, or
// on the post's own page. Clicking it offers the formats;
// background.js does the saving.
(() => {
  'use strict';
  const ext = globalThis.browser ?? globalThis.chrome;
  const GIF_SECONDS = 30; // keep in step with convert.js
  const MP3_KBPS = 192; // keep in step with encode-worker.js
  const SETTINGS = globalThis.PMS_SETTINGS; // from settings.js

  // ---------- settings: where the button sits, and whether it waits for the pointer ----------

  function applySettings(saved) {
    const { corner, show } = SETTINGS.normalize(saved);
    document.documentElement.dataset.pmsCorner = corner;
    document.documentElement.dataset.pmsShow = show;
  }
  applySettings(null);

  // Focus only shows the button when it came from the keyboard. A page can also focus things itself
  // (as X may when a post opens), and a browser can then show that like keyboard focus.
  addEventListener('keydown', (e) => {
    if (e.key === 'Tab') document.documentElement.dataset.pmsKeyboard = '';
  }, true);
  addEventListener('pointerdown', () => delete document.documentElement.dataset.pmsKeyboard, true);
  ext.storage.sync.get(SETTINGS.KEY).then((stored) => applySettings(stored[SETTINGS.KEY]), () => {});
  ext.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes[SETTINGS.KEY]) applySettings(changes[SETTINGS.KEY].newValue);
  });

  // Post id -> { videos, quoted }, from what X itself loads (see page.js).
  const posts = new Map();
  const MAX_POSTS = 2000;

  // ---------- reading the media ----------

  // A video of a post as the menu needs it: its MP4s, largest first. Only X's own video server.
  function readVideo(m) {
    const mp4s = [];
    for (const v of m?.video_info?.variants ?? []) {
      if (v?.content_type !== 'video/mp4') continue;
      let url;
      try {
        url = new URL(v.url);
      } catch {
        continue;
      }
      if (url.protocol !== 'https:' || url.hostname !== 'video.twimg.com') continue;
      const size = url.pathname.match(/\/(\d{2,5})x(\d{2,5})\//);
      mp4s.push({
        url: url.href,
        bitrate: Number(v.bitrate) || 0,
        width: Number(size?.[1] ?? m.original_info?.width) || 0,
        height: Number(size?.[2] ?? m.original_info?.height) || 0,
      });
    }
    if (!mp4s.length) return null;
    mp4s.sort((a, b) => b.width * b.height - a.width * a.height || b.bitrate - a.bitrate);
    const seen = new Set();
    const unique = mp4s.filter((v) => {
      const key = `${v.width}x${v.height}`;
      if (v.width && seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const poster = String(m.poster ?? '');
    return {
      isGif: m.type === 'animated_gif',
      seconds: (Number(m.video_info.duration_millis) || 0) / 1000,
      poster: poster.startsWith('https://pbs.twimg.com/') ? poster : null,
      mp4s: unique,
    };
  }

  function remember(id, post) {
    if (!/^\d+$/.test(id)) return;
    const videos = (post?.videos ?? []).map(readVideo).filter(Boolean);
    const quoted = /^\d+$/.test(post?.quoted ?? '') ? post.quoted : null;
    posts.delete(id); // so it counts as recent
    posts.set(id, { videos, quoted });
    if (posts.size > MAX_POSTS) posts.delete(posts.keys().next().value);
  }

  window.addEventListener('message', (e) => {
    if (e.source !== window || e.origin !== location.origin || e.data?.postMediaSaver !== 'media') return;
    if (!Array.isArray(e.data.posts)) return;
    for (const [id, post] of e.data.posts) remember(String(id), post);
    schedule();
  });

  // A message to background.js. In a copy cut off from the extension (after an update, until the
  // page is reloaded) sending throws at once; that becomes a rejected promise, never a hang.
  const ask = (message) => Promise.resolve().then(() => ext.runtime.sendMessage(message));
  const cutOff = () => !ext.runtime?.id;

  // Posts X's JSON didn't bring (loaded before the extension started, or kept from earlier) are
  // asked of X's embed service, once each, as soon as the pointer reaches their video.
  const lookups = new Map(); // post id -> promise
  function lookUp(id) {
    if (videosOf(id).length) return Promise.resolve();
    if (!lookups.has(id)) {
      const asked = ask({ type: 'lookup', id }).then((answer) => {
        for (const [pid, post] of answer?.posts ?? []) remember(String(pid), post);
      });
      asked.catch(() => lookups.delete(id)); // so a later click asks again
      lookups.set(id, asked);
    }
    return lookups.get(id).catch(() => {});
  }

  // The post's own videos, then those of the post it quotes (shown inside it).
  function videosOf(id) {
    const post = posts.get(id);
    if (!post) return [];
    return [...post.videos, ...(post.quoted && posts.get(post.quoted)?.videos || [])];
  }

  // ---------- the button ----------

  const svg = (d, cls) => {
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    el.setAttribute('viewBox', '0 0 24 24');
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('class', cls);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', d);
    el.append(path);
    return el;
  };
  const ICONS = {
    save: 'M12 3.5v11.2M7.4 10.3l4.6 4.6 4.6-4.6M4 15.8v2.7A2 2 0 0 0 6 20.5h12a2 2 0 0 0 2-2v-2.7',
    done: 'M4.5 12.8l5 5 10-11',
    stop: 'M8 8h8v8H8z',
    film: 'M4.5 5h15A1.5 1.5 0 0 1 21 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5v-11A1.5 1.5 0 0 1 4.5 5zM10 9l5 3-5 3z',
    note: 'M9 18V6l11-2v12M9 18a2.8 2.8 0 1 1-5.6 0A2.8 2.8 0 0 1 9 18zm11-2a2.8 2.8 0 1 1-5.6 0A2.8 2.8 0 0 1 20 16z',
    loop: 'M4 11V9.5A3.5 3.5 0 0 1 7.5 6H20m0 0-3-3m3 3-3 3M20 13v1.5a3.5 3.5 0 0 1-3.5 3.5H4m0 0 3 3m-3-3 3-3',
  };

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  // The post's own link is the one around its time. A quoted post sits in a role="link" block.
  function identify(article) {
    const links = [...article.querySelectorAll('a[href*="/status/"]')].filter((a) => {
      const block = a.parentElement.closest('[role="link"]'); // X marks its links so, too: look outside
      return !block || !article.contains(block);
    });
    const link = links.find((a) => a.querySelector('time')) ?? links[0];
    const match = link?.getAttribute('href')?.match(/\/([A-Za-z0-9_]{1,20})\/status\/(\d+)/);
    return match ? { user: match[1] === 'i' ? 'post' : match[1], id: match[2] } : null;
  }

  function actionRow(article) {
    const rows = [...article.querySelectorAll('[role="group"]')];
    return (
      rows.filter((row) => row.querySelector('[data-testid="reply"]')).pop() ??
      // The actions have three buttons or more: reply, repost, like…
      rows.filter((row) => row.querySelectorAll('button, a[href], [role="button"]').length >= 3).pop() ??
      null
    );
  }

  // The video the button sits on: the post's own first one, or else the one of the post it quotes.
  function videoSpot(article) {
    return (
      article.querySelector('[data-testid="videoPlayer"]') ??
      article.querySelector('[data-testid="videoComponent"]') ??
      article.querySelector('video')?.parentElement ??
      null
    );
  }

  const buttons = new WeakMap(); // article -> { slot, button, id }
  const hovered = new WeakSet(); // videos that look their post up when the pointer arrives

  function update(article) {
    const post = identify(article);
    const spot = post && videoSpot(article);
    const known = buttons.get(article);
    const wanted = Boolean(spot);
    if (known && (!wanted || known.id !== post.id)) {
      if (known.busy && wanted) known.cancel?.();
      known.slot.remove();
      buttons.delete(article);
    }
    if (!wanted) return;
    let entry = buttons.get(article);
    if (!entry) {
      entry = makeButton(post);
      buttons.set(article, entry);
    }
    if (entry.slot.parentElement !== spot) {
      // The corner is the video's, so the video has to be the one the button is placed in.
      if (getComputedStyle(spot).position === 'static') spot.classList.add('pms-host');
      spot.classList.add('pms-spot'); // for showing the button while the pointer is on the video
      spot.append(entry.slot);
      if (!hovered.has(spot)) {
        hovered.add(spot);
        spot.addEventListener('pointerenter', () => {
          const id = buttons.get(article)?.id;
          if (id) lookUp(id);
        });
      }
    }
    const open = location.pathname.match(/\/status\/(\d+)/)?.[1];
    entry.slot.classList.toggle('pms-main', open === post.id);
    if (open === post.id) lookUp(post.id); // the post this page is about: no need to wait
  }

  function makeButton(post) {
    const slot = el('div', 'pms-slot');
    const button = el('button', 'pms-button');
    button.type = 'button';
    button.append(svg(ICONS.save, 'pms-icon pms-save'), svg(ICONS.done, 'pms-icon pms-done'), svg(ICONS.stop, 'pms-icon pms-stop'), el('span', 'pms-ring'));
    slot.append(button);
    const entry = { slot, button, id: post.id, post, busy: false, cancel: null };
    label(entry, 'Download video');
    // X opens the post on any click inside it, and has its own keyboard shortcuts.
    for (const type of ['mousedown', 'pointerdown', 'mouseup', 'pointerup', 'touchstart', 'touchend', 'dblclick', 'keydown', 'keyup']) {
      slot.addEventListener(type, (e) => e.stopPropagation());
    }
    button.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (entry.busy) entry.cancel?.();
      else if (menu?.entry === entry) closeMenu();
      else openMenu(entry);
    });
    return entry;
  }

  function label(entry, text) {
    entry.button.setAttribute('aria-label', text);
    entry.button.title = text;
  }

  function pageColour() {
    const colour = getComputedStyle(document.body).backgroundColor;
    return /^rgb\(/.test(colour) ? colour : 'rgb(255, 255, 255)'; // see-through until X has set one
  }

  function articles() {
    const known = document.querySelectorAll('article[data-testid="tweet"]');
    return [...(known.length ? known : document.querySelectorAll('article'))];
  }

  // ---------- the menu ----------

  let menu = null; // { entry, root }

  function isDark() {
    const [r, g, b] = (pageColour().match(/[\d.]+/g) ?? [255, 255, 255]).map(Number);
    return r * 0.299 + g * 0.587 + b * 0.114 < 128;
  }

  // X makes the MP4 in up to four sizes, largest first. "Original" is the largest X has: X doesn't keep
  // the uploaded file itself. With more than four, the largest, the next, the middle and the smallest.
  const NAMES = [[], ['Original'], ['Original', 'Low'], ['Original', 'Medium', 'Low'], ['Original', 'High', 'Medium', 'Low']];
  function sizes(video) {
    const list = video.mp4s;
    if (list.length <= 4) return list.map((v, i) => [NAMES[list.length][i], v]);
    return [0, 1, Math.floor(list.length / 2), list.length - 1].map((at, i) => [NAMES[4][i], list[at]]);
  }

  // ---------- file sizes ----------

  const fileSizes = new Map(); // MP4 address -> bytes, or null when X didn't say

  async function loadSizes(urls) {
    const needed = [...new Set(urls)].filter((url) => !fileSizes.has(url));
    if (!needed.length) return;
    const answer = await ask({ type: 'sizes', urls: needed }).catch(() => null);
    needed.forEach((url, i) => fileSizes.set(url, answer?.[i] ?? null));
  }

  function megabytes(bytes) {
    if (!bytes) return '';
    const mb = bytes / 1048576;
    if (mb >= 100) return `${Math.round(mb)} MB`;
    if (mb >= 1) return `${mb.toFixed(1)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  // Fills in the sizes in the open menu as they arrive.
  function showSizes() {
    for (const line of menu?.root.querySelectorAll('[data-size-of]') ?? []) {
      const known = fileSizes.get(line.dataset.sizeOf);
      line.textContent = known === undefined ? '…' : megabytes(known);
    }
  }

  async function openMenu(entry) {
    closeMenu();
    if (cutOff()) return toast('X/Twitter Media Downloader was updated. Reload the page to use it.');
    const root = el('div', `pms-menu${isDark() ? ' pms-dark' : ''}`);
    root.style.setProperty('--pms-page', pageColour());
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Download video');
    menu = { entry, root };
    entry.slot.classList.add('pms-open');
    entry.button.setAttribute('aria-expanded', 'true');
    for (const type of ['click', 'mousedown', 'pointerdown', 'keyup', 'keypress']) root.addEventListener(type, (e) => e.stopPropagation());
    document.body.append(root);

    if (!videosOf(entry.id).length) {
      // Usually already asked for while the pointer was on its way to the button.
      root.append(el('div', 'pms-note', 'Looking for the video…'));
      place();
      await lookUp(entry.id);
      if (menu?.root !== root) return;
      root.replaceChildren();
    }

    const videos = videosOf(entry.id);
    if (!videos.length) {
      root.append(el('div', 'pms-note', "Couldn't find a video to save. Reload the page and try again. Live videos can't be saved."));
      place();
      return;
    }
    showVideo(entry, videos, 0);
    root.querySelector('.pms-option')?.focus({ preventScroll: true, focusVisible: false });
    loadSizes(videos.flatMap((video) => sizes(video).map(([, v]) => v.url))).then(() => {
      if (menu?.root === root) showSizes();
    });
  }

  const clock = (seconds) => {
    const whole = Math.round(seconds);
    const two = (n) => String(n).padStart(2, '0');
    const [h, m] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60];
    return `${h ? `${h}:${two(m)}` : m}:${two(whole % 60)}`;
  };

  // The menu for one of the post's videos, with the others as thumbnails above.
  function showVideo(entry, videos, index) {
    const video = videos[index];
    const top = el('div', 'pms-top');
    const badge = el('span', 'pms-badge');
    badge.append(svg(ICONS.save, 'pms-icon'));
    top.append(badge, el('span', 'pms-top-title', video.isGif ? 'Download GIF' : 'Download video'));
    if (video.seconds) top.append(el('span', 'pms-time', clock(video.seconds)));
    const parts = [top];
    if (videos.length > 1) {
      const tabs = el('div', 'pms-tabs');
      videos.forEach((other, i) => {
        const tab = el('button', 'pms-tab');
        tab.type = 'button';
        tab.setAttribute('aria-pressed', String(i === index));
        tab.setAttribute('aria-label', `${other.isGif ? 'GIF' : 'Video'} ${i + 1} of ${videos.length}`);
        if (other.poster) {
          const img = el('img');
          img.src = other.poster;
          img.alt = '';
          img.addEventListener('error', () => img.remove());
          tab.append(img);
        }
        tab.append(el('span', 'pms-tab-number', String(i + 1)));
        tab.addEventListener('click', () => {
          showVideo(entry, videos, i);
          menu?.root.querySelectorAll('.pms-tab')[i]?.focus({ preventScroll: true });
        });
        tabs.append(tab);
      });
      parts.push(tabs);
    }
    parts.push(formats(entry, video, videos.length > 1 ? `-${index + 1}` : ''));
    menu.root.replaceChildren(...parts);
    showSizes();
    place();
  }

  function formats(entry, video, number) {
    const box = el('div', 'pms-section');
    const name = `${entry.post.user}-${entry.id}${number}`;
    const option = (row, title, detail, job, icon, size) => {
      const button = el('button', `pms-option${icon ? ' pms-with-icon' : ''}`);
      button.type = 'button';
      if (icon) button.append(svg(icon, 'pms-icon'));
      const text = el('span', 'pms-option-text');
      text.append(el('span', 'pms-option-title', title));
      if (detail) text.append(el('span', 'pms-option-detail', detail));
      if (size) text.append(size);
      button.append(text);
      button.addEventListener('click', () => {
        closeMenu();
        start(entry, job);
      });
      row.append(button);
      return button;
    };
    const row = (cls) => {
      const line = el('div', `pms-row ${cls}`);
      box.append(line);
      return line;
    };

    const heading = el('div', 'pms-label');
    heading.append(svg(ICONS.film, 'pms-icon'), el('span', '', 'MP4 video'));
    box.append(heading);
    const mp4 = row('pms-mp4');
    for (const [title, v] of sizes(video)) {
      const size = v.width && v.height ? `${v.width}×${v.height}` : '';
      const bytes = el('span', 'pms-option-size', '…');
      bytes.dataset.sizeOf = v.url;
      option(mp4, title, size, { kind: 'mp4', url: v.url, name: `${name}${size && video.mp4s.length > 1 ? `-${v.width}x${v.height}` : ''}.mp4` }, null, bytes);
    }
    mp4.firstChild.classList.add('pms-best');

    const more = row('pms-more');
    if (!video.isGif) {
      // The largest MP4 has the best sound.
      // Its size follows from its length: 192 kbps throughout.
      const about = video.seconds ? ` · ≈ ${megabytes((video.seconds * MP3_KBPS * 1000) / 8)}` : '';
      option(more, 'MP3', `Audio${about}`, { kind: 'mp3', url: video.mp4s[0].url, seconds: video.seconds, name: `${name}.mp3` }, ICONS.note);
    }
    // The smallest MP4 that's still sharp enough: GIFs get up to 480 pixels wide.
    const source = [...video.mp4s].reverse().find((v) => Math.max(v.width, v.height) >= 480) ?? video.mp4s[0];
    const long = video.seconds > GIF_SECONDS + 0.5;
    option(more, 'GIF', long ? `First ${GIF_SECONDS} s` : 'Animated', { kind: 'gif', url: source.url, smooth: video.isGif, name: `${name}.gif` }, ICONS.loop);
    return box;
  }

  function place() {
    if (!menu) return;
    const at = menu.entry.button.getBoundingClientRect();
    if (!menu.entry.button.isConnected || at.bottom < 0 || at.top > innerHeight) return closeMenu();
    const { offsetWidth: w, offsetHeight: h } = menu.root;
    const below = at.bottom + 6 + h <= innerHeight - 8;
    menu.root.style.left = `${Math.max(8, Math.min(at.left, innerWidth - w - 8))}px`; // from the button, rightwards
    menu.root.style.top = `${Math.max(8, below ? at.bottom + 6 : at.top - h - 6)}px`;
  }

  function closeMenu(focusButton = false) {
    if (!menu) return;
    const { entry, root } = menu;
    menu = null;
    root.remove();
    entry.slot.classList.remove('pms-open');
    entry.button.setAttribute('aria-expanded', 'false');
    if (focusButton) entry.button.focus({ preventScroll: true });
  }

  document.addEventListener('pointerdown', (e) => {
    if (menu && !menu.root.contains(e.target) && !menu.entry.slot.contains(e.target)) closeMenu();
  }, true);
  window.addEventListener('keydown', (e) => {
    if (!menu) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopImmediatePropagation();
      closeMenu(true);
    } else if (menu.root.contains(e.target)) {
      e.stopImmediatePropagation(); // X's shortcuts (L likes, R replies…) stay out of it
      if (e.key.startsWith('Arrow')) {
        const all = [...menu.root.querySelectorAll('button')];
        const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1;
        all[(all.indexOf(document.activeElement) + step + all.length) % all.length]?.focus();
        e.preventDefault();
      }
    }
  }, true);
  window.addEventListener('scroll', place, { passive: true, capture: true });
  window.addEventListener('resize', place);

  // ---------- saving ----------

  function start(entry, job) {
    let port;
    try {
      port = ext.runtime.connect({ name: 'save' });
    } catch {
      return toast('X/Twitter Media Downloader was updated. Reload the page to keep using it.');
    }
    const { slot, button } = entry;
    let over = false;
    const finish = (state) => {
      over = true;
      entry.busy = false;
      entry.cancel = null;
      slot.classList.remove('pms-busy', 'pms-waiting');
      label(entry, 'Download video');
      try {
        port.disconnect();
      } catch {
        // already gone
      }
      if (state === 'done') {
        slot.classList.add('pms-saved');
        setTimeout(() => slot.classList.remove('pms-saved'), 2500);
      }
    };
    entry.busy = true;
    entry.cancel = () => {
      if (over) return;
      try {
        port.postMessage({ type: 'cancel' });
      } catch {
        // already gone
      }
      finish('cancelled');
    };
    slot.classList.add('pms-busy', 'pms-waiting');
    label(entry, 'Downloading… Click to cancel');
    port.onMessage.addListener((msg) => {
      if (over) return;
      if (msg.type === 'progress') {
        const part = Math.max(0, Math.min(1, Number(msg.part) || 0));
        slot.classList.toggle('pms-waiting', part === 0);
        button.style.setProperty('--pms-part', String(part));
        label(entry, `${job.kind.toUpperCase()}: ${Math.round(part * 100)}%. Click to cancel`);
      } else if (msg.type === 'done') {
        finish('done');
      } else if (msg.type === 'error') {
        finish('error');
        toast(msg.message);
      } else if (msg.type === 'cancelled') {
        finish('cancelled');
      }
    });
    port.onDisconnect.addListener(() => {
      if (over) return;
      finish('error');
      toast('Saving stopped. Try again.');
    });
    port.postMessage({ type: 'start', job });
  }

  let toastTimer;
  function toast(text) {
    document.querySelector('.pms-toast')?.remove();
    const note = el('div', `pms-toast${isDark() ? ' pms-dark' : ''}`, text);
    note.setAttribute('role', 'status');
    document.body.append(note);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => note.remove(), 6000);
  }

  // ---------- for the popup ----------

  let lastError = '';
  const PLAYERS = '[data-testid="videoPlayer"], [data-testid="videoComponent"], video';

  // How X's page is built around the first video, as element names only: no text, names or numbers.
  function layout() {
    const all = (selector, root = document) => [...root.querySelectorAll(selector)];
    const name = (e) =>
      e.tagName.toLowerCase() +
      (e.dataset.testid ? `#${e.dataset.testid.replace(/UserAvatar.*/, 'UserAvatar').replace(/\d+/g, '0')}` : '') +
      (e.getAttribute('role') ? `@${e.getAttribute('role')}` : '');
    const players = all(PLAYERS);
    const around = [];
    for (let e = players[0]; e && e !== document.body && around.length < 40; e = e.parentElement) {
      if (e.dataset.testid || e.getAttribute('role') || e.tagName === 'ARTICLE') around.push(name(e));
    }
    const article = players[0]?.closest('article');
    return {
      articles: all('article').length,
      tweets: all('article[data-testid="tweet"]').length,
      videos: all('video').length,
      players: players.length,
      groups: all('[role="group"]').length,
      replyGroups: all('[role="group"]').filter((g) => g.querySelector('[data-testid="reply"]')).length,
      timeLinks: all('a[href*="/status/"] time').length,
      statusLinks: all('a[href*="/status/"]').length,
      identified: articles().filter((a) => identify(a)).length,
      withRow: articles().filter((a) => actionRow(a)).length,
      inArticle: Boolean(article),
      around,
      rows: article ? all('[role="group"]', article).map((g) => all('button, a', g).map(name)) : [],
    };
  }

  function pageScript() {
    return new Promise((resolve) => {
      const done = (value) => {
        window.removeEventListener('message', heard);
        resolve(value);
      };
      const heard = (e) => {
        if (e.source === window && e.data?.postMediaSaver === 'pong') done({ running: true, answers: Number(e.data.answers) || 0 });
      };
      window.addEventListener('message', heard);
      window.postMessage({ postMediaSaver: 'ping' }, location.origin);
      setTimeout(() => done({ running: false, answers: 0 }), 500);
    });
  }

  ext.runtime.onMessage.addListener((msg, sender, reply) => {
    if (msg?.type !== 'status') return undefined;
    pageScript().then((page) => {
      const buttons = document.querySelectorAll('.pms-button').length;
      const onPost = /\/status\/\d+/.test(location.pathname);
      reply({
        buttons,
        players: document.querySelectorAll(PLAYERS).length,
        details: {
          version: ext.runtime.getManifest().version,
          page: onPost ? 'post' : location.pathname === '/home' ? 'home' : 'other',
          pageScript: page,
          postsWithVideo: [...posts.values()].filter((p) => p.videos.length).length,
          buttons,
          lastError,
          settings: { corner: document.documentElement.dataset.pmsCorner, show: document.documentElement.dataset.pmsShow },
          keyboard: 'pmsKeyboard' in document.documentElement.dataset,
          // Why each button shows (or doesn't), for the first few: no names or text.
          states: [...document.querySelectorAll('.pms-slot')].slice(0, 6).map((slot) => {
            const button = slot.querySelector('.pms-button');
            return {
              shown: getComputedStyle(button).opacity,
              focused: document.activeElement === button,
              videoHovered: Boolean(slot.parentElement?.matches(':hover')),
              classes: slot.className.replace(/\bpms-/g, ''),
            };
          }),
          ...layout(),
        },
      });
    });
    return true;
  });

  // ---------- keeping up with the page ----------

  let scheduled = false;
  function schedule() {
    if (scheduled) return;
    scheduled = true;
    // A timer rather than requestAnimationFrame, which doesn't run in a background tab.
    setTimeout(() => {
      scheduled = false;
      if (!document.body) return;
      for (const article of articles()) {
        try {
          update(article);
        } catch (err) {
          lastError = String(err?.message ?? err); // one odd post shouldn't stop the others
        }
      }
      document.documentElement.classList.toggle('pms-on-dark', isDark());
      if (menu && !menu.entry.button.isConnected) closeMenu();
    }, 150);
  }
  const observer = new MutationObserver(schedule);
  observer.observe(document, { childList: true, subtree: true });

  // When the extension is updated, reloaded or switched off, the browser leaves this copy running in
  // open tabs, cut off from the extension (and a new copy only starts when the tab is reloaded). Then
  // this one takes its buttons away, so an old version doesn't linger on the page.
  const alive = setInterval(() => {
    if (ext.runtime?.id) return;
    clearInterval(alive);
    observer.disconnect();
    closeMenu();
    for (const leftover of document.querySelectorAll('.pms-slot')) leftover.remove();
  }, 2000);
  schedule();
})();
