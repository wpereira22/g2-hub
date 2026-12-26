#!/usr/bin/env node
// stdio MCP server exposing show_on_glasses / show_image / show_cards / clear_glasses to Claude.
// Talks to the local bridge over HTTP with the bridge token.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const BRIDGE_URL = (process.env.G2_BRIDGE_URL || 'http://127.0.0.1:8799').replace(/\/+$/, '');

function loadToken() {
  if (process.env.BRIDGE_TOKEN) return process.env.BRIDGE_TOKEN;
  // MCP children may not inherit the full environment; fall back to the hub's env file (config/hub.env.example).
  try {
    const env = readFileSync(process.env.G2_ENV_FILE || join(homedir(), '.config/g2-hub.env'), 'utf8');
    const m = env.match(/^BRIDGE_TOKEN=(.+)$/m);
    if (m) return m[1].trim();
  } catch {}
  return '';
}
const TOKEN = loadToken();

async function post(path, body, timeoutMs = 5000) {
  const res = await fetch(BRIDGE_URL + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`bridge ${path} -> HTTP ${res.status}${json.error ? ': ' + json.error : ''}`);
  return json;
}

const server = new McpServer({ name: 'glasses', version: '0.2.0' });

server.tool(
  'show_on_glasses',
  'Show a text card on the G2 glasses display (576x288, green monochrome, plain text, about 9 lines of 54 characters per page). Long text is split into pages; the user swipes to page and taps to dismiss. Use for detail that does not fit in a short spoken-style reply: lists, steps, numbers.',
  { text: z.string().min(1).max(8000).describe('Plain text to show. No markdown.') },
  async ({ text }) => {
    try {
      await post('/show', { text });
      return { content: [{ type: 'text', text: 'Shown on glasses.' }] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: `Failed: ${e.message}` }] };
    }
  }
);

const MODE = z.enum(['photo', 'bitmap', 'flat']).optional()
  .describe("photo = 16-level dithered (default, photos); bitmap = 1-bit dithered (graphic, high contrast); flat = 16 levels without dithering (UI, charts, line art)");

server.tool(
  'show_image',
  'Show a picture on the G2 glasses (576x288, 16 shades of green). Accepts a local file path on the hub\'s computer, an http(s) image URL, or a data: URL. The image is fitted, contrast-stretched and dithered automatically. Optional caption (short) appears under it.',
  {
    source: z.string().min(1).describe('File path, http(s) URL or data: URL of the image (or a video file, with seek)'),
    caption: z.string().max(120).optional().describe('Short caption shown under the image'),
    mode: MODE,
    fit: z.enum(['contain', 'cover']).optional().describe('contain = whole image letterboxed (default); cover = fill the screen, cropping edges'),
    invert: z.boolean().optional().describe('Invert brightness (useful for dark-on-light diagrams)'),
    seek: z.number().min(0).optional().describe('For a video source: timestamp in seconds'),
  },
  async (args) => {
    try {
      const r = await post('/image', args, 30000);
      return { content: [{ type: 'text', text: r.glasses ? 'Shown on glasses.' : 'Rendered, but the glasses are not connected right now.' }] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: `Failed: ${e.message}` }] };
    }
  }
);

server.tool(
  'show_cards',
  'Show a deck of pages on the G2 glasses: each card is either text or an image (with optional caption). The user swipes forward/back through the cards and taps to dismiss. Use for step-by-step visuals, a set of stills, or a picture followed by notes. Max 12 cards.',
  {
    cards: z.array(z.object({
      text: z.string().max(4000).optional().describe('Plain text for a text card'),
      image: z.string().optional().describe('Image path/URL for an image card'),
      caption: z.string().max(120).optional(),
      mode: MODE,
      fit: z.enum(['contain', 'cover']).optional(),
      seek: z.number().min(0).optional(),
    })).min(1).max(12),
  },
  async ({ cards }) => {
    try {
      const r = await post('/cards', { cards }, 90000);
      return { content: [{ type: 'text', text: `Showing ${r.pages} page(s)${r.glasses ? '' : ' (glasses not connected right now)'}.` }] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: `Failed: ${e.message}` }] };
    }
  }
);

server.tool(
  'show_youtube_stills',
  'Find the key moments of a YouTube video and show them on the glasses as a deck of stills with timestamps (swipe through them). Give a YouTube URL, or a search phrase to use the top result. Optionally limit to a time window. Takes 10-60 seconds.',
  {
    target: z.string().min(2).describe('YouTube URL, or a search phrase'),
    count: z.number().int().min(1).max(12).optional().describe('How many stills (default 6)'),
    start: z.number().min(0).optional().describe('Window start in seconds'),
    end: z.number().min(0).optional().describe('Window end in seconds'),
    mode: MODE,
  },
  async (args) => {
    try {
      const r = await post('/youtube', args, 300000);
      return { content: [{ type: 'text', text: `Showing ${r.stills.length} stills from "${r.title}" (${r.url}): ${r.stills.join(', ')}${r.glasses ? '' : ' (glasses not connected right now)'}` }] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: `Failed: ${e.message}` }] };
    }
  }
);

server.tool(
  'clear_glasses',
  'Remove the pinned card from the G2 glasses display.',
  {},
  async () => {
    try {
      await post('/clear', {});
      return { content: [{ type: 'text', text: 'Cleared.' }] };
    } catch (e) {
      return { isError: true, content: [{ type: 'text', text: `Failed: ${e.message}` }] };
    }
  }
);

await server.connect(new StdioServerTransport());
