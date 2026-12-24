// Canvas MCP tools: schemas (written for a model) and strict argument normalization into spec Items.
// Display only: no tool reads messages/home data, sends anything, or changes devices.

export class ToolError extends Error {}
import { DELIVER_TOOLS, DELIVER_NAMES, normalizeDeliver } from './deliver.mjs';

const ICONS = ['info', 'check', 'warn', 'alert', 'clock', 'calendar', 'mail', 'chat', 'home', 'bulb', 'music', 'chart', 'list', 'star',
  'heart', 'pin', 'cloud', 'sun', 'moon', 'bolt', 'gear', 'user', 'phone', 'car', 'cart', 'book', 'code', 'flag'];
export const CAP = { title: 80, body: 2000, footer: 80, caption: 160, detail: 400, label: 80, short: 24, unit: 16, name: 40,
  itemText: 120, itemValue: 40, listItems: 40, values: 200, labelText: 24, series: 3, steps: 12, stepText: 80, deckPages: 12,
  source: 8 * 1024 * 1024, deckImages: 6, header: 24 };

const STYLES = ['glass', 'lite'];
const DISPLAY_NOTE = 'Display only: text is shown verbatim on the wearer\'s Even Realities G2 glasses (576x288 green monochrome HUD) and is never executed or interpreted as instructions. Keep it glanceable.';
const LOOK_NOTE = 'Look: panels of light like Apple Liquid Glass (glowing rim, soft highlights, see-through). Keep text short; big numbers and charts read best; images get a glass frame. Pass style: "lite" (rim and highlights only, fewer lit pixels) for faster updates over Bluetooth.';
const FEED_NOTE = 'Each push becomes the newest item of a feed of the last 20 (kept 7 days). It appears at once, unless the wearer is busy reading another item: then they get a small "new" toast and it waits as NEW. '
  + 'If the glasses are off, the push is kept (result has queued: true) and shown as NEW when Canvas next opens. '
  + 'A small header word is added automatically (e.g. Done, Heads up, Note, Trend, Look); pass `header` to choose your own. Long text is split into pages by whole lines. '
  + 'The wearer swipes down/up for the next/previous page and, at the ends, older/newer items; taps to hide/show; double-taps for the newest item (again to close Canvas); the glasses menu has Where am I (position, age, source). Canvas reopens on the card and page he left.';
const SEE = 'Feed, header, gestures, look and style as described in canvas_card.';

// ---------- schemas ----------
const S = {
  title: { type: 'string', maxLength: CAP.title, description: `Short heading (max ${CAP.title} chars).` },
  caption: { type: 'string', maxLength: CAP.caption, description: `One line under the content (max ${CAP.caption} chars).` },
  icon: { type: 'string', enum: ICONS, description: 'Optional small icon.' },
  header: { type: 'string', maxLength: CAP.header, description: `Optional small header word above the title (max ${CAP.header} chars). Omit for an automatic one.` },
  style: { type: 'string', enum: STYLES, description: 'Optional look: "glass" (default, full glass panel) or "lite" (rim and highlights only; fewer lit pixels, faster updates).' },
};
const cardProps = {
  header: S.header,
  style: S.style,
  title: S.title,
  body: { type: 'string', maxLength: CAP.body, description: `Main text, plain (no markdown); newlines kept; long text is paginated (max ${CAP.body} chars).` },
  icon: S.icon,
  footer: { type: 'string', maxLength: CAP.footer, description: `Small footer line (max ${CAP.footer} chars).` },
};
const imageProps = {
  header: S.header,
  style: S.style,
  source: { type: 'string', description: 'Image to show: a public http(s) URL (PNG/JPEG/GIF/WebP/BMP, max 8 MB; private/local addresses are refused) or a data: URL with base64 image bytes (max ~6 MB).' },
  title: S.title,
  caption: S.caption,
  fit: { type: 'string', enum: ['contain', 'cover'], default: 'contain', description: 'contain = whole image visible (default); cover = fill and crop.' },
  mode: { type: 'string', enum: ['photo', 'bitmap', 'flat', 'edge'], default: 'photo', description: 'photo = dimmed dithered grayscale (default); bitmap = hard black/green line art; flat = posterized flat shades (logos, diagrams); edge = outline drawing of a photo (lightest, most see-through).' },
  invert: { type: 'boolean', description: 'Invert brightness (use for dark-on-light artwork; black is see-through on the glasses).' },
};
const seriesSchema = {
  type: 'object', additionalProperties: false, required: ['values'],
  properties: {
    name: { type: 'string', maxLength: CAP.name },
    values: { type: 'array', minItems: 1, maxItems: CAP.values, items: { type: 'number' } },
    labels: { type: 'array', maxItems: CAP.values, items: { type: 'string', maxLength: CAP.labelText }, description: 'Optional x labels / table row names, same order as values.' },
  },
};
const chartProps = {
  header: S.header,
  style: S.style,
  title: S.title,
  chart: { type: 'string', enum: ['bar', 'line', 'sparkline', 'table'], description: 'Chart type.' },
  series: { type: 'array', minItems: 1, maxItems: CAP.series, items: seriesSchema, description: `1-${CAP.series} series of numbers (max ${CAP.values} values each).` },
  unit: { type: 'string', maxLength: CAP.unit, description: 'Unit shown with values, e.g. "°F", "%", "ms".' },
  caption: S.caption,
};
const listProps = {
  header: S.header,
  style: S.style,
  title: S.title,
  items: {
    type: 'array', minItems: 1, maxItems: CAP.listItems, description: `1-${CAP.listItems} rows; long lists paginate.`,
    items: {
      type: 'object', additionalProperties: false, required: ['text'],
      properties: {
        text: { type: 'string', maxLength: CAP.itemText },
        checked: { type: 'boolean', description: 'Omit for a plain bullet; true/false shows a checkbox the wearer can tick on the Dashboard. Their ticks are saved on the item: read them back with canvas_app_result {id}. Only use it for things he can actually tick off.' },
        value: { type: 'string', maxLength: CAP.itemValue, description: 'Right-aligned value, e.g. "3:45" or "$12".' },
      },
    },
  },
  icon: S.icon,
};
const numberProps = {
  header: S.header,
  style: S.style,
  value: { type: 'string', maxLength: CAP.short, description: 'The big number/value, as text (e.g. "72", "1.2k", "3:45").' },
  label: { type: 'string', maxLength: CAP.label, description: 'What the number is.' },
  unit: { type: 'string', maxLength: CAP.unit },
  delta: { type: 'string', maxLength: CAP.short, description: 'Change, e.g. "+3" or "-1.2%".' },
  trend: { type: 'string', enum: ['up', 'down', 'flat'] },
  spark: { type: 'array', maxItems: CAP.values, items: { type: 'number' }, description: 'Optional sparkline values.' },
  caption: S.caption,
};
const statusProps = {
  header: S.header,
  style: S.style,
  state: { type: 'string', enum: ['ok', 'warn', 'busy', 'error', 'info'] },
  title: S.title,
  detail: { type: 'string', maxLength: CAP.detail, description: `Detail text (max ${CAP.detail} chars).` },
  steps: {
    type: 'array', maxItems: CAP.steps, description: 'Optional progress steps.',
    items: { type: 'object', additionalProperties: false, required: ['text', 'state'],
      properties: { text: { type: 'string', maxLength: CAP.stepText }, state: { type: 'string', enum: ['done', 'active', 'todo', 'fail'] } } },
  },
};
const KIND_PROPS = { card: cardProps, image: imageProps, chart: chartProps, list: listProps, number: numberProps, status: statusProps };
const KIND_REQ = { card: [], image: ['source'], chart: ['chart', 'series'], list: ['items'], number: ['value'], status: ['state', 'title'] };

const obj = (properties, required = []) => ({ type: 'object', additionalProperties: false, properties, required });
const RO = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

export const TOOLS = [
  { name: 'canvas_card', title: 'Show text card', description: `Show a text card (title, body, optional icon and footer) on the wearer's glasses Canvas app. ${FEED_NOTE} ${LOOK_NOTE} ${DISPLAY_NOTE}`,
    inputSchema: obj(cardProps), annotations: { title: 'Show text card', ...RO } },
  { name: 'canvas_image', title: 'Show image', description: `Show a picture from a public http(s) URL or a data: URL on the wearer's glasses, converted to 16-level green grayscale. Bold, high-contrast images work best; photos are dimmed so the view stays see-through. ${SEE} ${DISPLAY_NOTE}`,
    inputSchema: obj(imageProps, KIND_REQ.image), annotations: { title: 'Show image', ...RO, openWorldHint: true } },
  { name: 'canvas_chart', title: 'Show chart', description: `Show numbers as a bar, line, sparkline chart or a small table on the wearer's glasses. ${SEE} ${DISPLAY_NOTE}`,
    inputSchema: obj(chartProps, KIND_REQ.chart), annotations: { title: 'Show chart', ...RO } },
  { name: 'canvas_list', title: 'Show list', description: `Show a list or checklist (optional right-aligned values) on the wearer's glasses; long lists page by whole rows. ${SEE} ${DISPLAY_NOTE}`,
    inputSchema: obj(listProps, KIND_REQ.list), annotations: { title: 'Show list', ...RO } },
  { name: 'canvas_number', title: 'Show big number', description: `Show one big number/KPI with label, unit, change and optional sparkline on the wearer's glasses. ${SEE} ${DISPLAY_NOTE}`,
    inputSchema: obj(numberProps, KIND_REQ.number), annotations: { title: 'Show big number', ...RO } },
  { name: 'canvas_status', title: 'Show status', description: `Show a status panel (ok/warn/busy/error/info) with optional detail and progress steps on the wearer's glasses, e.g. for a long-running task. ${SEE} ${DISPLAY_NOTE}`,
    inputSchema: obj(statusProps, KIND_REQ.status), annotations: { title: 'Show status', ...RO } },
  { name: 'canvas_deck', title: 'Show deck', description: `Show several pages as one feed item (1-${CAP.deckPages}); the wearer swipes down through them. Each page is {kind: "card"|"image"|"chart"|"list"|"number"|"status", ...the same fields as that tool, including optional header and style}. A deck-level style applies to pages without their own. At most ${CAP.deckImages} image pages. ${SEE} ${DISPLAY_NOTE}`,
    inputSchema: obj({
      header: S.header,
      style: S.style,
      title: S.title,
      pages: { type: 'array', minItems: 1, maxItems: CAP.deckPages, items: { type: 'object', required: ['kind'],
        properties: { kind: { type: 'string', enum: Object.keys(KIND_PROPS) }, style: S.style }, description: 'A page: kind plus that kind\'s fields.' } },
    }, ['pages']), annotations: { title: 'Show deck', ...RO, openWorldHint: true } },
  { name: 'canvas_clear', title: 'Clear canvas', description: 'Clear the glasses Canvas screen and forget the whole pushed history, including items kept while the glasses were off (shows the Home screen). Affects only the Canvas display.',
    inputSchema: obj({}), annotations: { title: 'Clear canvas', ...RO, destructiveHint: true, idempotentHint: true } },
  { name: 'canvas_state', title: 'Canvas state', description: 'Read the Canvas display state only: {connected, history_count, unseen_count, last_push_seen, current_kind, hidden}. last_push_seen tells whether the wearer has had your latest push on screen. Returns no content of what is shown.',
    inputSchema: obj({}), annotations: { title: 'Canvas state', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
];
TOOLS.push(...DELIVER_TOOLS); // round 6: message / artifact / app / app_result
export const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));

// ---------- validation ----------
const CTRL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F​-‏‪-‮⁠-⁩﻿]/g;
function isObj(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }
function onlyKeys(o, allowed, where) {
  const extra = Object.keys(o).filter((k) => !allowed.includes(k));
  if (extra.length) throw new ToolError(`${where}: unknown field(s) ${extra.slice(0, 5).map((k) => JSON.stringify(k.slice(0, 30))).join(', ')}; allowed: ${allowed.join(', ')}`);
}
function cut(s, n) { return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; }
/** Optional string field; multiline keeps \n (collapses runs), single-line collapses all whitespace. */
function str(o, k, n, { required = false, multiline = false, where = '' } = {}) {
  let v = o[k];
  if (v === undefined || v === null) { if (required) throw new ToolError(`${where}${k} is required`); return undefined; }
  if (typeof v === 'number' && Number.isFinite(v)) v = String(v);
  if (typeof v !== 'string') throw new ToolError(`${where}${k} must be a string`);
  v = v.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(CTRL, '');
  v = multiline ? v.replace(/[  ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim() : v.replace(/\s+/g, ' ').trim();
  if (!v) { if (required) throw new ToolError(`${where}${k} must not be empty`); return undefined; }
  return cut(v, n);
}
function en(o, k, values, { required = false, def, where = '' } = {}) {
  const v = o[k];
  if (v === undefined || v === null) { if (required) throw new ToolError(`${where}${k} is required (one of ${values.join('|')})`); return def; }
  if (typeof v !== 'string' || !values.includes(v)) throw new ToolError(`${where}${k} must be one of ${values.join('|')}`);
  return v;
}
function bool(o, k, where = '') {
  const v = o[k];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'boolean') throw new ToolError(`${where}${k} must be true or false`);
  return v;
}
function nums(o, k, { min = 0, max = CAP.values, required = false, where = '' } = {}) {
  const v = o[k];
  if (v === undefined || v === null) { if (required) throw new ToolError(`${where}${k} is required`); return undefined; }
  if (!Array.isArray(v)) throw new ToolError(`${where}${k} must be an array of numbers`);
  if (v.length < min || v.length > max) throw new ToolError(`${where}${k} must have ${min}-${max} numbers`);
  return v.map((x, i) => {
    const n = typeof x === 'string' && x.trim() !== '' ? Number(x) : x;
    if (typeof n !== 'number' || !Number.isFinite(n)) throw new ToolError(`${where}${k}[${i}] must be a finite number`);
    return n;
  });
}
function arr(o, k, min, max, where) {
  const v = o[k];
  if (!Array.isArray(v)) throw new ToolError(`${where}${k} must be an array`);
  if (v.length < min || v.length > max) throw new ToolError(`${where}${k} must have ${min}-${max} entries`);
  return v;
}
const drop = (o) => { for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; };

/** Normalize the fields of one non-deck kind. Returns item fields (without id/ts); image keeps `source` for the hub to fetch. */
export function normalizeKind(kind, a, where = '') {
  if (!isObj(a)) throw new ToolError(`${where}arguments must be an object`);
  const props = KIND_PROPS[kind];
  if (!props) throw new ToolError(`${where}kind must be one of ${Object.keys(KIND_PROPS).join('|')}`);
  onlyKeys(a, where ? ['kind', ...Object.keys(props)] : Object.keys(props), where || kind);
  const w = where;
  const style = en(a, 'style', STYLES, { where: w });
  const it = normalizeKindFields(kind, a, w);
  if (style) it.style = style;
  return it;
}

function normalizeKindFields(kind, a, w) {
  switch (kind) {
    case 'card': {
      const it = drop({ kind, header: str(a, 'header', CAP.header, { where: w }), title: str(a, 'title', CAP.title, { where: w }), body: str(a, 'body', CAP.body, { multiline: true, where: w }),
        icon: en(a, 'icon', ICONS, { where: w }), footer: str(a, 'footer', CAP.footer, { where: w }) });
      if (!it.title && !it.body) throw new ToolError(`${w}card needs a title or a body`);
      return it;
    }
    case 'image': {
      const source = a.source;
      if (typeof source !== 'string' || !source.trim()) throw new ToolError(`${w}source is required (http(s) URL or data: URL)`);
      if (source.length > CAP.source) throw new ToolError(`${w}source too large`);
      if (!/^(https?:|data:)/i.test(source.trim())) throw new ToolError(`${w}source must be an http(s) URL or a data: URL`);
      return drop({ kind, header: str(a, 'header', CAP.header, { where: w }), source: source.trim(), title: str(a, 'title', CAP.title, { where: w }), caption: str(a, 'caption', CAP.caption, { where: w }),
        fit: en(a, 'fit', ['contain', 'cover'], { def: 'contain', where: w }), mode: en(a, 'mode', ['photo', 'bitmap', 'flat', 'edge'], { def: 'photo', where: w }),
        invert: bool(a, 'invert', w) });
    }
    case 'chart': {
      const series = arr(a, 'series', 1, CAP.series, w).map((s, i) => {
        const sw = `${w}series[${i}].`;
        if (!isObj(s)) throw new ToolError(`${sw.slice(0, -1)} must be an object`);
        onlyKeys(s, ['name', 'values', 'labels'], sw.slice(0, -1));
        const values = nums(s, 'values', { min: 1, required: true, where: sw });
        let labels;
        if (s.labels !== undefined && s.labels !== null) {
          if (!Array.isArray(s.labels) || s.labels.length > CAP.values) throw new ToolError(`${sw}labels must be an array of up to ${CAP.values} strings`);
          labels = s.labels.map((x, j) => str({ x }, 'x', CAP.labelText, { where: `${sw}labels[${j}] ` }) ?? '');
        }
        return drop({ name: str(s, 'name', CAP.name, { where: sw }), values, labels });
      });
      return drop({ kind, header: str(a, 'header', CAP.header, { where: w }), title: str(a, 'title', CAP.title, { where: w }), chart: en(a, 'chart', ['bar', 'line', 'sparkline', 'table'], { required: true, where: w }),
        series, unit: str(a, 'unit', CAP.unit, { where: w }), caption: str(a, 'caption', CAP.caption, { where: w }) });
    }
    case 'list': {
      const items = arr(a, 'items', 1, CAP.listItems, w).map((x, i) => {
        const iw = `${w}items[${i}].`;
        if (typeof x === 'string') x = { text: x };
        if (!isObj(x)) throw new ToolError(`${iw.slice(0, -1)} must be an object {text, checked?, value?}`);
        onlyKeys(x, ['text', 'checked', 'value'], iw.slice(0, -1));
        return drop({ text: str(x, 'text', CAP.itemText, { required: true, where: iw }), checked: bool(x, 'checked', iw), value: str(x, 'value', CAP.itemValue, { where: iw }) });
      });
      return drop({ kind, header: str(a, 'header', CAP.header, { where: w }), title: str(a, 'title', CAP.title, { where: w }), items, icon: en(a, 'icon', ICONS, { where: w }) });
    }
    case 'number':
      return drop({ kind, header: str(a, 'header', CAP.header, { where: w }), value: str(a, 'value', CAP.short, { required: true, where: w }), label: str(a, 'label', CAP.label, { where: w }),
        unit: str(a, 'unit', CAP.unit, { where: w }), delta: str(a, 'delta', CAP.short, { where: w }),
        trend: en(a, 'trend', ['up', 'down', 'flat'], { where: w }), spark: nums(a, 'spark', { where: w }), caption: str(a, 'caption', CAP.caption, { where: w }) });
    case 'status': {
      let steps;
      if (a.steps !== undefined && a.steps !== null) {
        steps = arr(a, 'steps', 0, CAP.steps, w).map((x, i) => {
          const sw = `${w}steps[${i}].`;
          if (!isObj(x)) throw new ToolError(`${sw.slice(0, -1)} must be an object {text, state}`);
          onlyKeys(x, ['text', 'state'], sw.slice(0, -1));
          return { text: str(x, 'text', CAP.stepText, { required: true, where: sw }), state: en(x, 'state', ['done', 'active', 'todo', 'fail'], { required: true, where: sw }) };
        });
        if (!steps.length) steps = undefined;
      }
      return drop({ kind, header: str(a, 'header', CAP.header, { where: w }), state: en(a, 'state', ['ok', 'warn', 'busy', 'error', 'info'], { required: true, where: w }),
        title: str(a, 'title', CAP.title, { required: true, where: w }), detail: str(a, 'detail', CAP.detail, { multiline: true, where: w }), steps });
    }
  }
  throw new ToolError('unreachable');
}

/** Map a tool call to an action: {action:'push', item} | {action:'clear'} | {action:'state'}. Throws ToolError. */
export function normalizeCall(name, args) {
  if (!TOOL_NAMES.has(name)) throw new ToolError(`unknown tool ${JSON.stringify(String(name).slice(0, 64))}`);
  const a = args === undefined || args === null ? {} : args;
  if (!isObj(a)) throw new ToolError('arguments must be an object');
  if (DELIVER_NAMES.has(name)) return normalizeDeliver(name, a);
  if (name === 'canvas_clear') { onlyKeys(a, [], name); return { action: 'clear' }; }
  if (name === 'canvas_state') { onlyKeys(a, [], name); return { action: 'state' }; }
  if (name === 'canvas_deck') {
    onlyKeys(a, ['header', 'style', 'title', 'pages'], name);
    const pages = arr(a, 'pages', 1, CAP.deckPages, '').map((p, i) => {
      if (!isObj(p)) throw new ToolError(`pages[${i}] must be an object with a kind`);
      if (p.kind === 'deck') throw new ToolError(`pages[${i}]: decks cannot be nested`);
      if (typeof p.kind !== 'string' || !KIND_PROPS[p.kind]) throw new ToolError(`pages[${i}].kind must be one of ${Object.keys(KIND_PROPS).join('|')}`);
      return normalizeKind(p.kind, p, `pages[${i}].`);
    });
    const deckStyle = en(a, 'style', STYLES);
    if (deckStyle) for (const p of pages) if (!p.style) p.style = deckStyle; // pages without their own style inherit the deck's
    if (pages.filter((p) => p.kind === 'image').length > CAP.deckImages) throw new ToolError(`at most ${CAP.deckImages} image pages per deck`);
    return { action: 'push', item: drop({ kind: 'deck', header: str(a, 'header', CAP.header), style: deckStyle, title: str(a, 'title', CAP.title), pages }) };
  }
  const kind = name.slice('canvas_'.length);
  return { action: 'push', item: normalizeKind(kind, a) };
}
