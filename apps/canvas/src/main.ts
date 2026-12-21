// Phone page (inside the Even app): a status line, then closed disclosures for the glasses
// mirror, gesture help and technical details. No pairing and no token are ever shown.
import { CanvasApp, BUILD } from './app.ts';

const app = new CanvasApp();
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function draw() {
  const state = !app.bridge && app.status === 'Starting...' ? 'starting' : !app.hasToken ? 'broken' : app.connected ? 'ok' : app.status.startsWith('Connecting') ? 'connecting' : 'offline';
  const text: Record<string, string> = {
    starting: 'Starting...',
    broken: 'This build cannot connect (no hub token)',
    ok: 'Connected',
    connecting: 'Connecting...',
    offline: "Can't reach your Mac mini — is Tailscale on?",
  };
  $('status').textContent = text[state];
  $('dot').className = `dot ${state === 'ok' ? 'ok' : state === 'offline' || state === 'broken' ? 'bad' : ''}`;
  const boxes = [...app.mirror].sort((a, b) => a.y - b.y || a.x - b.x).map((t) => t.text.trim()).filter(Boolean);
  $('mirror').textContent = boxes.length ? boxes.join('\n\n') : '(blank)';
  $('viewKey').textContent = app.viewKey || '—';
  $('detConn').textContent = app.status;
  $('detBuild').textContent = BUILD.replace('canvas-', '');
  $('detBridge').textContent = app.bridge ? 'Even app' : 'Browser preview';
}

app.onChange(draw);
draw();
void app.start();
(window as unknown as { canvasApp: CanvasApp }).canvasApp = app; // simulator test hook
