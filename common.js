import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, APP_NAME } from './config.js';
import { el } from './ui.js';

export { el, natCmp, folderOf, folderList, folderLabel, sortPhotos, sectionList, orderPhotos, openViewer } from './ui.js';

export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
export const $ = (sel, root = document) => root.querySelector(sel);

// Lets the app be installed on PC / phone / laptop and open faster.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

export async function getProfile() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return null;
  const { data } = await sb.from('profiles').select('*').eq('id', session.user.id).single();
  return data;
}

// Private files need temporary signed links. Returns { path: url }.
export async function signedUrls(paths, seconds = 6 * 3600) {
  const map = {};
  for (let i = 0; i < paths.length; i += 100) {
    const { data, error } = await sb.storage.from('photos').createSignedUrls(paths.slice(i, i + 100), seconds);
    if (error) throw error;
    data.forEach((d) => { if (d.signedUrl) map[d.path] = d.signedUrl; });
  }
  return map;
}

// One big photo (for the viewer)
export async function fullUrl(path, seconds = 3600) {
  const { data } = await sb.storage.from('photos').createSignedUrl(path, seconds);
  return data ? data.signedUrl : '';
}

export function renderLogin(root, onSuccess) {
  const msg = el('p', { class: 'error' });
  const email = el('input', { type: 'email', placeholder: 'Email', required: true, autocomplete: 'username' });
  const pass = el('input', { type: 'password', placeholder: 'Password', required: true, autocomplete: 'current-password' });
  const form = el('form', { class: 'login', onsubmit: async (e) => {
    e.preventDefault();
    msg.textContent = '';
    const { data: login, error } = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pass.value });
    if (error) { msg.textContent = error.message; return; }
    // Check the profile right away so a problem is shown on screen instead of silently reloading.
    const { data: prof, error: pe } = await sb.from('profiles').select('id,role').eq('id', login.user.id).maybeSingle();
    if (pe) { msg.textContent = 'Login worked but database says: ' + pe.message; await sb.auth.signOut(); return; }
    if (!prof) { msg.textContent = 'Login worked but your profile row is missing. Run the profile SQL in Supabase.'; await sb.auth.signOut(); return; }
    onSuccess();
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
  let box = document.getElementById('toasts');
  if (!box) { box = el('div', { id: 'toasts' }); document.body.append(box); }
  const t = el('div', { class: 'toast' }, text);
  box.append(t);
  setTimeout(() => t.remove(), 4500);
}
