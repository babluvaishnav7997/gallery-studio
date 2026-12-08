import { sb, el, $, getProfile, signedUrls, fullUrl, renderLogin, header, toast, folderOf, folderList, folderLabel, sortPhotos, openViewer } from './common.js';

const app = $('#app');
const S = {
  profile: null, clients: [], galleries: [], counts: {},
  gallery: null, photos: [], selected: new Set(), urls: {},
  tab: 'all', folder: '*', busy: '', errors: [], looseFolder: '',
};

function shell(...content) {
  app.replaceChildren(header(S.profile), el('main', {}, ...content));
}

async function start() {
  const profile = await getProfile();
  if (!profile) return renderLogin(app, start);
  if (profile.role !== 'admin') return app.replaceChildren(el('main', {}, el('p', { class: 'error' }, 'This app is for the photographer only. Please use the client app.')));
  S.profile = profile;
  await loadLists();
  render();
}

async function loadLists() {
  const [c, g, s] = await Promise.all([
    sb.from('profiles').select('id,email').eq('role', 'client').order('email'),
    sb.from('galleries').select('*').order('created_at', { ascending: false }),
    sb.from('selections').select('gallery_id'),
  ]);
  S.clients = c.data || [];
  S.galleries = g.data || [];
  const counts = {};
  (s.data || []).forEach((r) => { counts[r.gallery_id] = (counts[r.gallery_id] || 0) + 1; });
  S.counts = counts;
}

async function openGallery(id, folder = '*') {
  S.gallery = S.galleries.find((g) => g.id === id) || null;
  S.photos = []; S.selected = new Set(); S.tab = 'all'; S.folder = folder; S.errors = [];
  if (S.gallery) {
    const [p, s] = await Promise.all([
      sb.from('photos').select('*').eq('gallery_id', id).order('name'),
      sb.from('selections').select('photo_id').eq('gallery_id', id),
    ]);
    S.photos = sortPhotos(p.data || []);
    S.selected = new Set((s.data || []).map((r) => r.photo_id));
    S.urls = await signedUrls(S.photos.map((x) => x.thumb_path));
  }
  render();
}

// ---------- create gallery ----------
async function createGallery(form) {
  const f = new FormData(form);
  const limit = parseInt(f.get('limit'), 10);
  const { data, error } = await sb.from('galleries').insert({
    title: f.get('title').trim(), client_id: f.get('client'), selection_limit: Number.isFinite(limit) && limit > 0 ? limit : null,
  }).select().single();
  if (error) return toast(error.message);
  await loadLists();
  await openGallery(data.id);
}

// ---------- upload ----------
async function resize(file, max, quality) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  canvas.getContext('2d').drawImage(bmp, 0, 0, w, h);
  if (bmp.close) bmp.close();
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not resize ' + file.name))), 'image/jpeg', quality));
}

const isImage = (f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name);

// items = [{ file, folder }]
async function upload(items) {
  const g = S.gallery;
  const have = new Set(S.photos.map((p) => `${p.folder || ''}/${p.name}`));
  const todo = items.filter((x) => !have.has(`${x.folder}/${x.file.name}`));
  const skipped = items.length - todo.length;
  if (!todo.length) return toast(skipped ? `All ${skipped} photos were already uploaded.` : 'No photos found.');

  let next = 0, done = 0;
  const errors = [];
  const progress = () => {
    const p = document.getElementById('prog');
    if (p) p.textContent = `Uploading ${done} of ${todo.length}… keep this page open`;
  };
  const warn = (e) => { e.preventDefault(); e.returnValue = ''; };
  window.addEventListener('beforeunload', warn);
  S.busy = 'Starting…';
  S.errors = [];
  render();
  progress();

  async function worker() {
    while (next < todo.length) {
      const { file, folder } = todo[next++];
      try {
        const id = crypto.randomUUID();
        const path = `${g.id}/${id}.jpg`, thumb = `${g.id}/${id}_t.jpg`;
        const web = await resize(file, 1600, 0.82);
        const small = await resize(file, 400, 0.75);
        const opts = { contentType: 'image/jpeg', cacheControl: '31536000' };
        const a = await sb.storage.from('photos').upload(path, web, opts);
        if (a.error) throw a.error;
        const b = await sb.storage.from('photos').upload(thumb, small, opts);
        if (b.error) { await sb.storage.from('photos').remove([path]); throw b.error; }
        const r = await sb.from('photos').insert({ gallery_id: g.id, path, thumb_path: thumb, name: file.name, folder });
        if (r.error) { await sb.storage.from('photos').remove([path, thumb]); throw r.error; }
      } catch (e) {
        console.error(e);
        errors.push(`${folder ? folder + '/' : ''}${file.name}: ${e.message || e}`);
      }
      done++;
      progress();
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  window.removeEventListener('beforeunload', warn);
  S.busy = '';
  await openGallery(g.id, S.folder);
  S.errors = errors;
  render();
  const ok = todo.length - errors.length;
  toast(`${ok} uploaded${skipped ? `, ${skipped} already there` : ''}${errors.length ? `, ${errors.length} failed (see list below)` : ''}.`);
}

function pickFolder(e) {
  const files = [...e.target.files].filter(isImage);
  e.target.value = '';
  if (!files.length) return toast('No photos found in that folder.');
  upload(files.map((file) => ({ file, folder: folderOf(file.webkitRelativePath) })));
}

function pickFiles(e) {
  const files = [...e.target.files].filter(isImage);
  e.target.value = '';
  if (!files.length) return;
  const folder = S.looseFolder.trim();
  upload(files.map((file) => ({ file, folder })));
}

// ---------- manage ----------
const chunks = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

async function removePhoto(p) {
  if (!confirm(`Delete ${p.name}?`)) return;
  await sb.storage.from('photos').remove([p.path, p.thumb_path]);
  const { error } = await sb.from('photos').delete().eq('id', p.id);
  if (error) return toast(error.message);
  await openGallery(S.gallery.id, S.folder);
}

async function renameFolder(old) {
  const input = prompt('New folder name', old);
  if (input == null) return;
  const name = input.trim();
  if (name === old) return;
  const { error } = await sb.from('photos').update({ folder: name }).eq('gallery_id', S.gallery.id).eq('folder', old);
  if (error) return toast(error.message);
  await openGallery(S.gallery.id, name === '' ? '*' : name);
}

async function deleteFolder(name) {
  const list = S.photos.filter((p) => (p.folder || '') === name);
  if (!confirm(`Delete the folder "${folderLabel(name)}" and its ${list.length} photos?`)) return;
  for (const part of chunks(list.flatMap((p) => [p.path, p.thumb_path]), 100)) await sb.storage.from('photos').remove(part);
  for (const part of chunks(list.map((p) => p.id), 100)) {
    const { error } = await sb.from('photos').delete().in('id', part);
    if (error) return toast(error.message);
  }
  await openGallery(S.gallery.id);
}

async function deleteGallery() {
  const g = S.gallery;
  if (!confirm(`Delete the whole gallery "${g.title}" and all its photos?`)) return;
  for (const part of chunks(S.photos.flatMap((p) => [p.path, p.thumb_path]), 100)) await sb.storage.from('photos').remove(part);
  const { error } = await sb.from('galleries').delete().eq('id', g.id);
  if (error) return toast(error.message);
  S.gallery = null;
  await loadLists();
  render();
}

async function setSubmitted(v) {
  const { error } = await sb.from('galleries').update({ submitted: v, submitted_at: v ? new Date().toISOString() : null }).eq('id', S.gallery.id);
  if (error) return toast(error.message);
  await loadLists();
  await openGallery(S.gallery.id, S.folder);
}

// ---------- rendering ----------
const base = () => (S.tab === 'all' ? S.photos : S.photos.filter((p) => S.selected.has(p.id)));
const visible = () => (S.folder === '*' ? base() : base().filter((p) => (p.folder || '') === S.folder));

function openAt(p) {
  const list = visible();
  openViewer({
    list, start: list.indexOf(p),
    getUrl: (x) => fullUrl(x.path),
    placeholder: (x) => S.urls[x.thumb_path],
    footer: (x) => [
      el('span', { class: 'vsel' }, `${x.folder ? x.folder + ' / ' : ''}${x.name}`),
      el('span', { class: 'vsel' }, S.selected.has(x.id) ? '♥ Liked by client' : 'Not liked by client'),
    ],
  });
}

function card(p) {
  const on = S.selected.has(p.id);
  const img = el('img', { src: S.urls[p.thumb_path] || '', alt: p.name, loading: 'lazy', onclick: () => openAt(p) });
  return el('div', { class: 'card' + (on ? ' sel' : '') }, img,
    on ? el('button', { class: 'pick on', disabled: true }, '♥') : null,
    el('div', { class: 'name' }, p.name),
    el('div', { style: 'padding:0 8px 8px' }, el('button', { class: 'ghost', onclick: () => removePhoto(p) }, 'Delete')));
}

function chipRow() {
  const all = folderList(S.photos);
  if (all.length < 2 && S.folder === '*') return null;
  const b = base();
  const chip = (value, label, n) => el('button', { class: 'chip' + (S.folder === value ? ' on' : ''), type: 'button',
    onclick: () => { S.folder = value; render(); } }, label, el('small', {}, String(n)));
  return el('div', { class: 'chips' },
    chip('*', 'All', b.length),
    all.map((f) => chip(f.name, folderLabel(f.name), b.filter((p) => (p.folder || '') === f.name).length)));
}

function render() {
  const g = S.gallery;
  const newForm = el('form', { class: 'panel', onsubmit: (e) => { e.preventDefault(); createGallery(e.target); } },
    el('h2', {}, 'New gallery'),
    el('p', { class: 'muted' }, S.clients.length ? 'Pick the client this gallery belongs to. Only that client will be able to see it.' : 'No clients yet. Create client logins in Supabase (Authentication > Users) first, then reload this page.'),
    el('div', { class: 'row' },
      el('input', { name: 'title', placeholder: 'Gallery title, e.g. Sharma Wedding', required: true }),
      el('select', { name: 'client', required: true }, S.clients.map((c) => el('option', { value: c.id }, c.email))),
      el('input', { name: 'limit', type: 'number', min: 1, placeholder: 'Max photos (optional)', style: 'width:190px' }),
      el('button', { type: 'submit', disabled: !S.clients.length }, 'Create')));

  const clientEmail = (id) => S.clients.find((c) => c.id === id)?.email || '';
  const picker = el('div', { class: 'panel' },
    el('h2', {}, 'Galleries'),
    S.galleries.length
      ? el('select', { onchange: (e) => (e.target.value ? openGallery(e.target.value) : (S.gallery = null, render())) },
          el('option', { value: '' }, '— choose a gallery —'),
          S.galleries.map((x) => el('option', { value: x.id, selected: g?.id === x.id },
            `${x.title} · ${clientEmail(x.client_id)} · ${S.counts[x.id] || 0} selected${x.submitted ? ' · SUBMITTED' : ''}`)))
      : el('p', { class: 'muted' }, 'No galleries yet.'));

  let detail = null;
  if (g) {
    const shown = visible();
    const names = S.photos.filter((p) => S.selected.has(p.id)).map((p) => `${p.folder ? p.folder + '/' : ''}${p.name}`).join('\n');
    const tabBtn = (id, label) => el('button', { class: S.tab === id ? 'on' : '', onclick: () => { S.tab = id; render(); } }, label);
    const inTab = folderList(shown);
    const grouped = S.folder === '*' && inTab.length > 1;
    let body;
    if (!shown.length) body = el('p', { class: 'muted' }, S.tab === 'all' ? 'Upload photos above.' : 'The client has not selected anything here yet.');
    else if (grouped) {
      body = inTab.map((f) => el('section', { class: 'group' },
        el('h3', {}, folderLabel(f.name), ' ', el('span', { class: 'muted' }, `(${f.count})`)),
        el('div', { class: 'grid' }, shown.filter((p) => (p.folder || '') === f.name).map(card))));
    } else body = el('div', { class: 'grid' }, shown.map(card));

    const dis = !!S.busy;
    detail = el('div', {},
      el('div', { class: 'panel' },
        el('h2', {}, g.title),
        el('p', { class: 'muted' }, `Client: ${clientEmail(g.client_id)} · ${S.photos.length} photos · ${S.selected.size} liked${g.selection_limit ? ' (limit ' + g.selection_limit + ')' : ''} · ${g.submitted ? 'Client has SUBMITTED' : 'Not submitted yet'}`),
        el('div', { class: 'row' },
          el('label', { class: 'btn' + (dis ? ' disabled' : '') }, 'Upload folder(s)',
            el('input', { type: 'file', webkitdirectory: true, multiple: true, disabled: dis, onchange: pickFolder })),
          el('span', { class: 'muted' }, 'or'),
          el('input', { placeholder: 'Folder name (optional)', value: S.looseFolder, style: 'width:190px', oninput: (e) => { S.looseFolder = e.target.value; } }),
          el('label', { class: 'btn ghost' + (dis ? ' disabled' : '') }, 'Upload photos',
            el('input', { type: 'file', accept: 'image/*', multiple: true, disabled: dis, onchange: pickFiles }))),
        el('p', { class: 'muted' }, 'Upload folder(s): pick a folder with photos inside, or a main folder that contains many folders. Each folder becomes a folder on the website. Chrome will ask to confirm, press Upload.'),
        S.busy ? el('p', { id: 'prog', class: 'banner' }, S.busy) : null,
        el('div', { class: 'row' },
          el('span', { class: 'spacer' }),
          g.submitted ? el('button', { class: 'ghost', onclick: () => setSubmitted(false) }, 'Reopen for client') : null,
          el('button', { class: 'ghost', onclick: deleteGallery }, 'Delete gallery'))),
      S.errors.length
        ? el('div', { class: 'panel' }, el('h2', {}, `${S.errors.length} photos could not be uploaded`),
            el('textarea', { readonly: true }, S.errors.join('\n')),
            el('button', { class: 'ghost', onclick: () => { S.errors = []; render(); } }, 'Close'))
        : null,
      el('div', { class: 'tabs' }, tabBtn('all', `All photos (${S.photos.length})`), tabBtn('sel', `Liked by client (${S.selected.size})`)),
      chipRow(),
      S.folder !== '*'
        ? el('div', { class: 'row', style: 'margin-bottom:10px' },
            el('button', { class: 'ghost', onclick: () => renameFolder(S.folder) }, 'Rename this folder'),
            el('button', { class: 'ghost', onclick: () => deleteFolder(S.folder) }, 'Delete this folder'))
        : null,
      S.tab === 'sel' && S.selected.size
        ? el('div', { class: 'panel' }, el('h2', {}, 'Selected file names'),
            el('p', { class: 'muted' }, 'Use these to find the full-resolution originals in your folders.'),
            el('textarea', { readonly: true }, names),
            el('button', { onclick: () => navigator.clipboard.writeText(names).then(() => toast('Copied')) }, 'Copy list'))
        : null,
      body);
  }
  shell(newForm, picker, detail);
}

start();
