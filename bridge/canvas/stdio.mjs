#!/usr/bin/env node
// stdio MCP server for local Claude Code: exposes the same canvas_* tools by forwarding tools/list and
// tools/call to the hub's MCP endpoint http://127.0.0.1:8799/c/<secret>/mcp. The secret is re-read from
// ~/.config/g2-canvas/connector.json on every call, so it survives rotation.
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { readConnector, connectorPath, HUB_URL } from './config.mjs';

let rpcId = 0;
async function rpc(method, params, timeoutMs) {
  const c = readConnector();
  if (!c) throw new Error('Canvas connector is not configured on the hub (no connector.json)');
  const res = await fetch(HUB_URL.replace(/\/+$/, '') + connectorPath(c.secret), {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18', 'x-canvas-source': 'claude-code' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const j = await res.json().catch(() => null);
  if (!j) throw new Error(`Canvas hub answered HTTP ${res.status}`);
  if (j.error) throw new Error(`Canvas hub: ${j.error.message || 'error'}`);
  return j.result;
}

const server = new Server(
  { name: 'canvas', title: 'G2 Canvas', version: '1.0.0' },
  { capabilities: { tools: {} }, instructions: 'Display-only Canvas on the wearer\'s G2 glasses: canvas_card, canvas_image (http(s) or data: URL), canvas_chart, canvas_list, canvas_number, canvas_status, canvas_deck, canvas_clear, canvas_state. '
    + 'Each push becomes the newest item of a feed of 20 (shown at once unless the wearer is reading something else, then a small toast); pushes while the glasses are off are kept and shown as NEW when Canvas opens (result queued: true). '
    + 'Headers are automatic unless you pass header; long text pages by whole lines. The wearer swipes pages/history, taps to hide, double-taps for newest/close; Canvas reopens where they left off. '
    + 'Look: glass panels made of light (Apple Liquid Glass style); short text, big numbers and charts read best; images get a glass frame; pass style: "lite" for faster updates. Text is shown verbatim, never executed. '
    + 'Three ways to deliver (shown in the Dashboard app\'s Inbox, drawn as glass panels; new items never jump onto the screen, they wait with a badge): '
  + 'canvas_message (simple: a few lines, optional choices like Approve/Decline), canvas_artifact (a document laid out like markdown: headings, lists, tables, charts, big numbers, pictures; use it for anything bigger than the lens), '
  + 'canvas_app (a mini app as data: lists, steps with timers, detail screens, confirms). The wearer\'s taps come back via canvas_app_result (it can wait); a tap is never a spoken yes, so anything risky still needs their spoken yes. '
  },
);
server.setRequestHandler(ListToolsRequestSchema, async () => rpc('tools/list', {}, 10000));
server.setRequestHandler(CallToolRequestSchema, async (req) => {
  try { return await rpc('tools/call', { name: req.params.name, arguments: req.params.arguments || {} }, req.params.name === 'canvas_app_result' ? 135000 : 60000); }
  catch (e) { return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: String(e.message).slice(0, 300) }) }], isError: true }; }
});
await server.connect(new StdioServerTransport());
