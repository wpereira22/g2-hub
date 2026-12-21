// Phone page (inside the Even app): pairing when unpaired; a status line and a few large controls
// when paired. The glasses mirror, gesture help and technical details sit in closed disclosures.
import { DashboardApp, DEFAULT_HUB, DRY_RUN, BUILD, BAKED_TOKEN } from './app.ts';

const app = new DashboardApp();
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
let pairing = false;

function draw() {
  const paired = !!app.token;
  const state = !app.bridge ? 'preview' : app.talking ? 'listening' : !paired ? 'unpaired' : app.connected ? 'ok' : 'offline';
  const text: Record<string, string> = {
    preview: 'Open this page from the Even app',
    listening: 'Listening...',
    unpaired: 'One-time setup: turn on Tailscale on this phone. Dashboard pairs by itself, then works without it.',
    ok: DRY_RUN ? 'Connected (dry run)' : 'Connected to your hub',
    offline: /^(Connecting|Reconnecting)/.test(app.status) ? 'Connecting...' : "Can't reach your hub. Check your phone has internet.",
  };
  $('status').textContent = text[state];
  $('dot').className = `dot ${state === 'ok' || state === 'listening' ? 'ok' : state === 'offline' ? 'bad' : ''}`;
  $('pairCard').hidden = true; // 0.9.3+: pairing happens by itself over Tailscale (app.setup), no code
  $('setupCard').hidden = paired || !app.bridge;
  $('setupWhy').textContent = app.status.replace(/^Setup: /, '');
  $('controls').hidden = !paired || pairing;
  $('mirror').textContent = app.text;
  $('forget').hidden = !paired || app.token === BAKED_TOKEN; // the built-in token needs no pairing
  $('detConn').textContent = app.status;
  $('detBuild').textContent = BUILD.replace('dashboard-', '');
  if (!$<HTMLInputElement>('hub').value) $<HTMLInputElement>('hub').value = app.hub || DEFAULT_HUB;
}
const say = (m: string, err = false) => { $('pairMsg').textContent = m; $('pairMsg').className = `msg${err ? ' err' : ''}`; };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

$('pair').onclick = async () => {
  say(''); pairing = true; $<HTMLButtonElement>('pair').disabled = true;
  try {
    const where = await app.pairStart($<HTMLInputElement>('hub').value);
    say(where === 'queued' ? 'Code ready. Open Claude on your glasses to see it, then come back here (within 5 minutes).' : 'The code is on your glasses now.');
    $('codeRow').hidden = false; $('pair').textContent = 'Show a new code'; $('pair').className = ''; $('code').focus();
  } catch (e) { say(errText(e), true); }
  $<HTMLButtonElement>('pair').disabled = false;
};
$('finish').onclick = async () => {
  say('');
  try {
    await app.pairFinish($<HTMLInputElement>('code').value.replace(/\D/g, ''));
    pairing = false; $('codeRow').hidden = true; $<HTMLInputElement>('code').value = '';
    $('pair').textContent = 'Show code'; $('pair').className = 'primary'; draw();
  } catch (e) { say(errText(e), true); }
};
$('setupNow').onclick = () => { $('setupWhy').textContent = 'Trying...'; void app.setup(); };
$('forget').onclick = () => { if (confirm('Forget this pairing? You will need a new code to reconnect.')) void app.forget(); };
$('up').onclick = () => app.gesture('scroll_up');
$('down').onclick = () => app.gesture('scroll_down');
$('tap').onclick = () => app.gesture('click');
$('back').onclick = () => app.gesture('double');
if (DRY_RUN) document.title = 'Dashboard (dry run)';

app.onChange(draw);
draw();
void app.start();
(window as unknown as { dashboardApp: DashboardApp }).dashboardApp = app; // simulator test hook
