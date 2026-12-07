import { sb, el, $, getProfile, signedUrls, renderLogin, header, toast, openLightbox } from './common.js';

const app = $('#app');
const S = { profile: null, clients: [], galleries: [], gallery: null, photos: [], selected: new Set(), urls: {}, tab: 'all', busy: '' };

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

async function openGallery(id) {
  S.gallery = S.galleries.find((g) => g.id === id) || null;
  S.photos = []; S.selected = new Set(); S.tab = 'all';
  if (S.gallery) {
    const [p, s] = await Promise.all([
      sb.from('photos').select('*').eq('gallery_id', id).order('name'),
      sb.from('selections').select('photo_id').eq('gallery_id', id),
    ]);
    S.photos = p.data || [];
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
  bmp.close?.();
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not resize ' + file.name))), 'image/jpeg', quality));
}

async function upload(files) {
  const g = S.gallery;
  const list = [...files].filter((f) => f.type.startsWith('image/'));
  let done = 0, failed = 0;
  for (const file of list) {
    S.busy = `Uploading ${done + 1} of ${list.length}…`;
    render();
    try {
      const id = crypto.randomUUID();
      const path = `${g.id}/${id}.jpg`, thumb = `${g.id}/${id}_t.jpg`;
      const [web, small] = [await resize(file, 1600, 0.82), await resize(file, 400, 0.75)];
      const opts = { contentType: 'image/jpeg', cacheControl: '31536000' };
      const a = await sb.storage.from('photos').upload(path, web, opts);
      if (a.error) throw a.error;
      const b = await sb.storage.from('photos').upload(thumb, small, opts);
      if (b.error) throw b.error;
      const r = await sb.from('photos').insert({ gallery_id: g.id, path, thumb_path: thumb, name: file.name });
      if (r.error) throw r.error;
    } catch (e) { failed++; console.error(e); toast(`${file.name}: ${e.message}`); }
    done++;
  }
  S.busy = '';
  await openGallery(g.id);
  toast(failed ? `Done, ${failed} failed.` : 'Upload complete.');
}

async function removePhoto(p) {
  if (!confirm(`Delete ${p.name}?`)) return;
  await sb.storage.from('photos').remove([p.path, p.thumb_path]);
  const { error } = await sb.from('photos').delete().eq('id', p.id);
  if (error) return toast(error.message);
  await openGallery(S.gallery.id);
}

async function deleteGallery() {
  const g = S.gallery;
  if (!confirm(`Delete the whole gallery "${g.title}" and all its photos?`)) return;
  const paths = S.photos.flatMap((p) => [p.path, p.thumb_path]);
  for (let i = 0; i < paths.length; i += 100) await sb.storage.from('photos').remove(paths.slice(i, i + 100));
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
  await openGallery(S.gallery.id);
}

// ---------- rendering ----------
function card(p) {
  const on = S.selected.has(p.id);
  const img = el('img', { src: S.urls[p.thumb_path] || '', alt: p.name, loading: 'lazy', onclick: async () => {
    const { data } = await sb.storage.from('photos').createSignedUrl(p.path, 3600);
    if (data) openLightbox(data.signedUrl);
  } });
  return el('div', { class: 'card' + (on ? ' sel' : '') }, img,
    on ? el('button', { class: 'pick on', disabled: true }, '♥') : null,
    el('div', { class: 'name' }, p.name),
    el('div', { style: 'padding:0 8px 8px' }, el('button', { class: 'ghost', onclick: () => removePhoto(p) }, 'Delete')));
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
    const shown = S.tab === 'all' ? S.photos : S.photos.filter((p) => S.selected.has(p.id));
    const names = S.photos.filter((p) => S.selected.has(p.id)).map((p) => p.name).join('\n');
    const tabBtn = (id, label) => el('button', { class: S.tab === id ? 'on' : '', onclick: () => { S.tab = id; render(); } }, label);
    detail = el('div', {},
      el('div', { class: 'panel' },
        el('h2', {}, g.title),
        el('p', { class: 'muted' }, `Client: ${clientEmail(g.client_id)} · ${S.photos.length} photos · ${S.selected.size} selected${g.selection_limit ? ' (limit ' + g.selection_limit + ')' : ''} · ${g.submitted ? 'Client has SUBMITTED' : 'Not submitted yet'}`),
        el('div', { class: 'row' },
          el('input', { type: 'file', accept: 'image/*', multiple: true, disabled: !!S.busy, onchange: (e) => e.target.files.length && upload(e.target.files) }),
          S.busy ? el('span', {}, S.busy) : null,
          el('span', { class: 'spacer' }),
          g.submitted ? el('button', { class: 'ghost', onclick: () => setSubmitted(false) }, 'Reopen for client') : null,
          el('button', { class: 'ghost', onclick: deleteGallery }, 'Delete gallery'))),
      el('div', { class: 'tabs' }, tabBtn('all', `All photos (${S.photos.length})`), tabBtn('sel', `Selected by client (${S.selected.size})`)),
      S.tab === 'sel' && S.selected.size
        ? el('div', { class: 'panel' }, el('h2', {}, 'Selected file names'),
            el('p', { class: 'muted' }, 'Use these to find the full-resolution originals.'),
            el('textarea', { readonly: true }, names),
            el('button', { onclick: () => navigator.clipboard.writeText(names).then(() => toast('Copied')) }, 'Copy list'))
        : null,
      shown.length ? el('div', { class: 'grid' }, shown.map(card)) : el('p', { class: 'muted' }, S.tab === 'all' ? 'Upload photos above.' : 'The client has not selected anything yet.'));
  }
  shell(newForm, picker, detail);
}

start();
