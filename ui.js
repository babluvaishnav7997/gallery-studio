// UI helpers with no database code (easy to test).

export function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) e.append(kid);
  return e;
}

// 2 < 10 (so IMG_2 comes before IMG_10)
export const natCmp = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });

// Which website folder does an uploaded file belong to?
//  - you pick "Wedding" that contains Haldi/ and Mehendi/  ->  folders "Haldi" and "Mehendi"
//  - you pick one folder with photos directly inside        ->  folder = that folder's name
export function folderOf(relPath) {
  const parts = String(relPath || '').split('/').filter(Boolean);
  if (parts.length > 2) return parts[1].trim();
  if (parts.length === 2) return parts[0].trim();
  return '';
}

export const folderLabel = (f) => f || 'Other';

export const sortPhotos = (list) =>
  [...list].sort((a, b) => natCmp(a.folder || '', b.folder || '') || natCmp(a.name, b.name));

// [{ name, count }] sorted by name
export function folderList(photos) {
  const m = new Map();
  photos.forEach((p) => m.set(p.folder || '', (m.get(p.folder || '') || 0) + 1));
  return [...m.entries()].sort((a, b) => natCmp(a[0], b[0])).map(([name, count]) => ({ name, count }));
}

// Full-screen photo viewer with previous / next buttons, keyboard arrows and swipe.
//   list        array of photo objects
//   start       index to open first
//   getUrl      (item) => url or Promise<url>   the big picture
//   placeholder (item) => url                   small picture shown while the big one loads
//   footer      (item, api) => node | [nodes]   shown under the photo (e.g. the Like button);
//                                               call api.refresh() after the item changes
export function openViewer({ list, start = 0, getUrl, placeholder, footer }) {
  if (!list.length) return null;
  let i = Math.min(Math.max(start, 0), list.length - 1);
  let token = 0;
  let closed = false;
  const cache = new Map();

  const img = el('img', { class: 'vimg', alt: '' });
  const spin = el('div', { class: 'vspin' }, 'Loading…');
  const count = el('div', { class: 'vcount' });
  const foot = el('div', { class: 'vfoot' });
  const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
  const prev = el('button', { class: 'vnav vprev', type: 'button', 'aria-label': 'Previous photo', onclick: stop(() => go(-1)) }, '‹');
  const next = el('button', { class: 'vnav vnext', type: 'button', 'aria-label': 'Next photo', onclick: stop(() => go(1)) }, '›');
  const closeBtn = el('button', { class: 'vclose', type: 'button', 'aria-label': 'Close', onclick: stop(() => destroy()) }, '✕');
  const stage = el('div', { class: 'vstage' }, img, spin);
  const box = el('div', {
    class: 'viewer', role: 'dialog', 'aria-modal': 'true', tabindex: '-1',
    onclick: (e) => { if (e.target === box || e.target === stage) destroy(); },
  }, closeBtn, prev, stage, next, el('div', { class: 'vbar' }, count, foot));
  prev.hidden = next.hidden = list.length < 2;

  function load(item) {
    if (!cache.has(item)) {
      const p = Promise.resolve().then(() => getUrl(item)).catch(() => '');
      cache.set(item, p);
      p.then((u) => { if (!u) cache.delete(item); });
    }
    return cache.get(item);
  }

  function renderFoot() {
    if (closed) return;
    const out = footer ? footer(list[i], api) : null;
    foot.replaceChildren(...[out].flat().filter((n) => n != null && n !== false));
  }

  async function show() {
    const item = list[i];
    const my = ++token;
    count.textContent = `${i + 1} / ${list.length}`;
    img.alt = item.name || '';
    img.classList.add('loading');
    spin.textContent = 'Loading…';
    spin.hidden = false;
    const ph = placeholder ? placeholder(item) : '';
    if (ph) img.src = ph;
    renderFoot();
    const u = await load(item);
    if (my !== token || closed) return;
    if (!u) { spin.textContent = 'Could not load this photo'; return; }
    await new Promise((r) => { const t = new Image(); t.onload = t.onerror = r; t.src = u; });
    if (my !== token || closed) return;
    img.src = u;
    img.classList.remove('loading');
    spin.hidden = true;
    // warm up the neighbours so the next click is instant
    [1, -1].forEach((d) => {
      const n = list[(i + d + list.length) % list.length];
      if (n !== item) load(n).then((nu) => { if (nu) new Image().src = nu; });
    });
  }

  function go(d) {
    if (list.length < 2) return;
    i = (i + d + list.length) % list.length;
    show();
  }

  function onKey(e) {
    if (e.key === 'Escape') destroy();
    else if (e.key === 'ArrowRight') go(1);
    else if (e.key === 'ArrowLeft') go(-1);
  }

  let x0 = null;
  box.addEventListener('touchstart', (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  box.addEventListener('touchend', (e) => {
    if (x0 == null) return;
    const dx = e.changedTouches[0].clientX - x0;
    x0 = null;
    if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
  }, { passive: true });

  function destroy() {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    document.body.style.overflow = prevOverflow;
    box.remove();
  }

  const prevOverflow = document.body.style.overflow;
  document.body.style.overflow = 'hidden';
  document.addEventListener('keydown', onKey);
  document.body.append(box);
  box.focus();
  const api = { refresh: renderFoot, close: destroy };
  show();
  return api;
}

// Sections (folders) in the order YOU created them, then any other folder names found on photos,
// then loose photos ("Other"). includeEmpty=true also lists sections that have no photos yet.
export function sectionList(folderRows, photos, includeEmpty = false) {
  const counts = new Map();
  photos.forEach((p) => counts.set(p.folder || '', (counts.get(p.folder || '') || 0) + 1));
  const out = [], seen = new Set();
  [...folderRows]
    .sort((a, b) => ((a.position || 0) - (b.position || 0)) || natCmp(a.created_at || '', b.created_at || ''))
    .forEach((r) => { if (!seen.has(r.name)) { seen.add(r.name); out.push({ name: r.name, count: counts.get(r.name) || 0 }); } });
  [...counts.keys()].filter((k) => k !== '' && !seen.has(k)).sort(natCmp)
    .forEach((k) => { seen.add(k); out.push({ name: k, count: counts.get(k) }); });
  if (counts.get('')) out.push({ name: '', count: counts.get('') });
  return includeEmpty ? out : out.filter((s) => s.count > 0);
}

// Photos ordered section by section; inside a section by file name (IMG_2 before IMG_10).
export function orderPhotos(photos, sections) {
  const idx = new Map(sections.map((s, i) => [s.name, i]));
  const at = (p) => (idx.has(p.folder || '') ? idx.get(p.folder || '') : 1e9);
  return [...photos].sort((a, b) => (at(a) - at(b)) || natCmp(a.name, b.name));
}
