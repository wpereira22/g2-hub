// Phone-side page (shown inside the Even app): mirror of the glasses, transport, and the tab editor.
import { TabsApp, DEFAULT_HUB, SPEED_STEP } from './app.ts';
import type { Song } from './layout.ts';

const app = new TabsApp();
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const el = (tag: string, props: Record<string, unknown> = {}, ...kids: (Node | string)[]) => {
  const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n;
};
let editing: Song | null = null;
let songsKey = '';
let resultsKey = '';

function draw() {
  $('status').textContent = app.bridge ? 'Connected to the Even app' : 'Preview only - open this from the Even app to use the glasses';
  $('mirror').textContent = `${app.header}\n${app.cursorLine}\n${app.body}`;
  const inPlayer = app.screen === 'player';
  ($('play') as HTMLButtonElement).textContent = !inPlayer ? 'Open' : app.playing ? 'Pause' : app.ended ? 'Play again' : 'Play';
  $('tempo').textContent = inPlayer && app.scroll ? `${Math.round(app.speed * 100)}%${app.scroll.meta.hasBpm ? ` (${Math.round(app.scroll.meta.bpm * app.speed)} bpm)` : ''}` : '';
  $('pairState').textContent = app.token ? 'Connected to the Mac mini: hold on the glasses to search by voice.' : `Not connected to the Mac mini yet. ${app.pairNote || 'It connects by itself when Tailscale is on.'}`;
  $('pairForm').hidden = !!app.token;
  $('forget').hidden = !app.token;
  $('searchMsg').textContent = app.notice;
  const rkey = JSON.stringify(app.results.map((r) => r.id));
  if (rkey !== resultsKey) {
    resultsKey = rkey;
    $('results').replaceChildren(...app.results.map((r, i) => el('li', {},
      el('div', { className: 't', onclick: () => void app.loadResult(i) }, el('b', {}, `${r.title} - ${r.artist}`),
        el('span', {}, `${r.type}${r.rating ? `  ${r.rating}★` : ''}${r.votes ? `  ${r.votes} votes` : ''}`)))));
  }
  for (const id of ['slower', 'faster', 'back']) ($(id) as HTMLButtonElement).disabled = !inPlayer;
  const key = JSON.stringify([app.songs.map((s) => [s.id, s.title, s.artist]), app.song?.id]);
  if (key !== songsKey) {
    songsKey = key;
    $('songs').replaceChildren(...app.songs.map((s) => {
      const li = el('li', { className: app.song?.id === s.id ? 'on' : '' },
        el('div', { className: 't', onclick: () => app.open(s.id) }, el('b', {}, s.title), el('span', {}, s.artist || (s.builtin ? 'Built in' : 'My tab'))));
      li.append(el('button', { className: 'small', onclick: () => edit(s) }, s.builtin ? 'Copy' : 'Edit'));
      return li;
    }));
  }
  ($('oCount') as HTMLInputElement).checked = app.settings.countIn;
  ($('oLoop') as HTMLInputElement).checked = app.settings.loop;
  ($('oHead') as HTMLInputElement).checked = app.settings.playhead;
  ($('hub') as HTMLInputElement).placeholder = app.hub;
  ($('oKeep') as HTMLInputElement).checked = app.settings.keepAlive;
}

function edit(s: Song | null) {
  editing = s && !s.builtin ? s : null;
  $('edTitle').textContent = editing ? 'Edit tab' : 'New tab';
  ($('fTitle') as HTMLInputElement).value = s ? (s.builtin ? `${s.title} (copy)` : s.title) : '';
  ($('fArtist') as HTMLInputElement).value = s?.artist || '';
  ($('fText') as HTMLTextAreaElement).value = s?.text || '';
  $('del').hidden = !editing;
  $('editor').hidden = false;
  $('editor').scrollIntoView({ behavior: 'smooth' });
}

$('play').onclick = () => { if (app.screen === 'library') app.gesture('tap'); else app.toggle(); };
$('prev').onclick = () => app.nudge(-1);
$('next').onclick = () => app.nudge(1);
$('slower').onclick = () => app.setSpeed(app.speed - SPEED_STEP);
$('faster').onclick = () => app.setSpeed(app.speed + SPEED_STEP);
const pairErr = (e: unknown) => { $('pairErr').textContent = e instanceof Error ? e.message : String(e); };
($('hub') as HTMLInputElement).value = DEFAULT_HUB;
$('pair').onclick = async () => {
  pairErr(''); ($('pair') as HTMLButtonElement).disabled = true;
  if (await app.pairAuto()) { ($('pair') as HTMLButtonElement).disabled = false; return; } // no code needed when Tailscale is on
  try { await app.pairStart(($('hub') as HTMLInputElement).value); $('codeRow').hidden = false; ($('code') as HTMLInputElement).focus(); } catch (e) { pairErr(e); }
  ($('pair') as HTMLButtonElement).disabled = false;
};
$('finish').onclick = async () => {
  pairErr('');
  try { await app.pairFinish(($('code') as HTMLInputElement).value.replace(/\D/g, '')); $('codeRow').hidden = true; ($('code') as HTMLInputElement).value = ''; } catch (e) { pairErr(e); }
};
$('forget').onclick = () => { if (confirm('Forget the pairing? Voice search will need a new code.')) void app.forget(); };
const doSearch = () => { const q = ($('q') as HTMLInputElement).value.trim(); if (q) void app.search(q); };
$('go').onclick = doSearch;
($('q') as HTMLInputElement).onkeydown = (e) => { if (e.key === 'Enter') doSearch(); };
$('back').onclick = () => app.toLibrary();
$('new').onclick = () => edit(null);
$('cancel').onclick = () => { $('editor').hidden = true; };
$('save').onclick = () => {
  const text = ($('fText') as HTMLTextAreaElement).value;
  if (!text.trim()) return;
  const title = ($('fTitle') as HTMLInputElement).value.trim() || /^\s*title\s*[:=]\s*(.+)$/im.exec(text)?.[1]?.trim() || 'Untitled';
  const song: Song = { id: editing?.id || `u${Date.now().toString(36)}`, title: title.slice(0, 60), artist: ($('fArtist') as HTMLInputElement).value.trim().slice(0, 40), text: text.slice(0, 60000) };
  app.saveSong(song);
  $('editor').hidden = true;
  app.open(song.id);
};
$('del').onclick = () => { if (editing && confirm(`Delete "${editing.title}"?`)) { app.deleteSong(editing.id); $('editor').hidden = true; } };
$('oCount').onchange = (e) => { app.settings.countIn = (e.target as HTMLInputElement).checked; app.saveSettings(); };
$('oHead').onchange = (e) => { app.settings.playhead = (e.target as HTMLInputElement).checked; app.saveSettings(); app.render(); };
$('oLoop').onchange = (e) => { app.settings.loop = (e.target as HTMLInputElement).checked; app.saveSettings(); };
$('oKeep').onchange = (e) => { app.settings.keepAlive = (e.target as HTMLInputElement).checked; app.saveSettings(); };

app.onChange(draw);
draw();
void app.start();
// test hook for the simulator harness
(window as unknown as { tabsApp: TabsApp }).tabsApp = app;
// Dev server only (stripped from packaged builds): ?hub=...&token=...&q=... pre-pairs and searches in the simulator.
if (import.meta.env.DEV) {
  const q = new URLSearchParams(location.search);
  if (q.get('hub')) window.localStorage.setItem('tabs.hub', q.get('hub')!);
  if (q.get('token')) window.localStorage.setItem('tabs.token', q.get('token')!);
  if (q.get('q')) setTimeout(() => void app.search(q.get('q')!), 2500);
}
