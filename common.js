import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, APP_NAME } from './config.js';

export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
export const $ = (sel, root = document) => root.querySelector(sel);

// Lets the app be installed on PC / phone / laptop and open faster.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// Tiny DOM helper. Text is always inserted as text (never HTML), so it is safe.
export function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid != null) e.append(kid);
  return e;
}

export async function getProfile() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return null;
  const { data } = await sb.from('profiles').select('*').eq('id', session.user.id).single();
  return data;
}

// Private files need temporary signed links. Returns { path: url }.
export async function signedUrls(paths, seconds = 6 * 3600) {
  const map = {};
  if (!paths.length) return map;
  const { data, error } = await sb.storage.from('photos').createSignedUrls(paths, seconds);
  if (error) throw error;
  data.forEach((d) => { if (d.signedUrl) map[d.path] = d.signedUrl; });
  return map;
}

export function renderLogin(root, onSuccess) {
  const msg = el('p', { class: 'error' });
  const email = el('input', { type: 'email', placeholder: 'Email', required: true, autocomplete: 'username' });
  const pass = el('input', { type: 'password', placeholder: 'Password', required: true, autocomplete: 'current-password' });
  const form = el('form', { class: 'login', onsubmit: async (e) => {
    e.preventDefault();
    msg.textContent = '';
    const { error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pass.value });
    if (error) msg.textContent = error.message; else onSuccess();
  } }, el('h1', {}, APP_NAME), el('p', { class: 'muted' }, 'Sign in to continue'), email, pass, el('button', { type: 'submit' }, 'Log in'), msg);
  root.replaceChildren(form);
}

export function header(profile, extra = []) {
  return el('header', {},
    el('strong', {}, APP_NAME),
    el('span', { class: 'spacer' }),
    ...extra,
    el('span', { class: 'muted' }, profile.email),
    el('button', { class: 'ghost', onclick: async () => { await sb.auth.signOut(); location.reload(); } }, 'Log out'));
}

export function toast(text) {
  const t = el('div', { class: 'toast' }, text);
  document.body.append(t);
  setTimeout(() => t.remove(), 3500);
}

export function openLightbox(url) {
  const box = el('div', { class: 'lightbox', onclick: () => box.remove() }, el('img', { src: url }));
  document.body.append(box);
}
