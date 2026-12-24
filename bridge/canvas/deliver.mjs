// Canvas round 6 (Dashboard 0.3.0): three kinds of delivery any agent can push to the wearer's glasses.
//   canvas_message  - simple: a quick message or card, optionally with choices (approve / decline ...)
//   canvas_artifact - a document laid out like good markdown: headings, paragraphs, lists, tables, charts, pictures
//   canvas_app      - a mini app as a declarative spec (screens of lists, steps with timers, details, confirms)
//   canvas_app_result - read (or wait for) the choices the wearer made in a message or app, or the boxes they ticked in a list or checklist
// Everything is data: no code, no URLs opened on the glasses. Pictures are fetched once by the hub at push time.
// The Dashboard draws them with its glass layout engine; the Canvas app shows a plain version.
import { ToolError } from './tools.mjs';

export const DCAP = { title: 80, text: 1500, short: 40, label: 60, sub: 120, blocks: 60, items: 40, screens: 20, steps: 30, choices: 6, pics: 6, values: 200, series: 3, cols: 6, rows: 30, id: 40, seconds: 6 * 3600 };
const CTRL = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F​-‏‪-‮⁠-⁩﻿]/g;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
function s(v, n, { multi = false, req = false, where = '' } = {}) {
  if (v === undefined || v === null || v === '') { if (req) throw new ToolError(`${where} is required`); return undefined; }
  if (typeof v === 'number' && Number.isFinite(v)) v = String(v);
  if (typeof v !== 'string') throw new ToolError(`${where} must be a string`);
  v = v.replace(/\r\n?/g, '\n').replace(/\t/g, ' ').replace(CTRL, '');
  v = multi ? v.replace(/[  ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim() : v.replace(/\s+/g, ' ').trim();
  if (!v) { if (req) throw new ToolError(`${where} must not be empty`); return undefined; }
  return v.length > n ? v.slice(0, n - 1).trimEnd() + '…' : v;
}
const id = (v, where) => { const x = s(v, DCAP.id, { where }); if (x !== undefined && !/^[A-Za-z0-9_.:-]+$/.test(x)) throw new ToolError(`${where} may use letters, digits and _ . : - only`); return x; };
function list(v, max, where, min = 0) {
  if (v === undefined || v === null) { if (min) throw new ToolError(`${where} is required`); return []; }
  if (!Array.isArray(v)) throw new ToolError(`${where} must be an array`);
  if (v.length < min || v.length > max) throw new ToolError(`${where} must have ${min}-${max} entries`);
  return v;
}
function nums(v, where) { return list(v, DCAP.values, where, 1).map((x, i) => { const n = Number(x); if (!Number.isFinite(n)) throw new ToolError(`${where}[${i}] must be a number`); return n; }); }
const drop = (o) => { for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k]; return o; };
const one = (o, keys, where) => { const extra = Object.keys(o).filter((k) => !keys.includes(k)); if (extra.length) throw new ToolError(`${where}: unknown field(s) ${extra.slice(0, 4).join(', ')}; allowed: ${keys.join(', ')}`); };

// ---------- shared pieces ----------
const BLOCK_TYPES = ['h1', 'h2', 'p', 'bullets', 'numbered', 'checklist', 'quote', 'callout', 'kv', 'table', 'chart', 'number', 'image', 'divider'];
const blockSchema = {
  type: 'object', required: ['type'], additionalProperties: false,
  description: 'One block. h1/h2/p/quote/callout: {text}. bullets/numbered: {items:[string]}. checklist: {items:[{text,done}]} (the wearer can tick these on the Dashboard; ticks are saved on the item, read with canvas_app_result {id}; use only for things they can actually tick off). kv: {items:[{key,value}]}. table: {columns:[string], rows:[[string]]}. chart: {chart:"bar"|"line"|"sparkline", series:[{name?,values:[number],labels?:[string]}], unit?, title?, caption?}. number: {value, label?, unit?, delta?, trend?:"up"|"down"|"flat", spark?:[number], caption?}. image: {source: http(s) or data: URL, title?, caption?, mode?:"photo"|"bitmap"|"flat"|"edge", fit?:"contain"|"cover", invert?}. divider: {}.',
  properties: {
    type: { type: 'string', enum: BLOCK_TYPES },
    text: { type: 'string' }, title: { type: 'string' }, caption: { type: 'string' },
    items: { type: 'array', items: {} }, columns: { type: 'array', items: { type: 'string' } }, rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
    chart: { type: 'string', enum: ['bar', 'line', 'sparkline'] }, series: { type: 'array', items: { type: 'object' } }, unit: { type: 'string' },
    value: { type: 'string' }, label: { type: 'string' }, delta: { type: 'string' }, trend: { type: 'string', enum: ['up', 'down', 'flat'] }, spark: { type: 'array', items: { type: 'number' } },
    source: { type: 'string' }, mode: { type: 'string', enum: ['photo', 'bitmap', 'flat', 'edge'] }, fit: { type: 'string', enum: ['contain', 'cover'] }, invert: { type: 'boolean' },
  },
};
const actionProps = {
  go: { type: 'string', description: 'Screen id to open (in an app), or "back".' },
  choice: { type: 'string', description: 'Choice id sent back to you as the wearer\'s choice (read with canvas_app_result).' },
};
const choiceSchema = { type: 'object', required: ['label'], additionalProperties: false, properties: { label: { type: 'string', maxLength: DCAP.label }, id: { type: 'string', maxLength: DCAP.id, description: 'Choice id (default: the label).' }, risky: { type: 'boolean', description: 'True for anything that changes the real world in a way that matters (unlock, pay, delete, send). The agent must still get the wearer\'s spoken yes before acting.' } } };
const replyProp = { type: 'string', enum: ['poll', 'claude-mini'], description: 'How the wearer\'s choices reach the agent: "poll" (default; read them with canvas_app_result, which can wait) or "claude-mini" (also forwarded as a new turn to a local voice agent, when the Dashboard is wired to one; that agent is not part of this repository).' };

const NOTE = 'Shown on the wearer\'s Even Realities G2 glasses (576x288 green monochrome) in the Dashboard app\'s Inbox, drawn as glass panels with their gestures (swipe = move, tap = choose, double tap = back). It never jumps onto the screen while they are reading: it waits in the Inbox with a small "new" badge. Text is shown verbatim and never executed.';

export const DELIVER_TOOLS = [
  { name: 'canvas_message', title: 'Send a quick message',
    description: `Simple delivery: a short message or card for the wearer's glasses, optionally with up to ${DCAP.choices} choices they can tap (for example Approve / Decline). Use for anything that fits in a few lines. Choices come back as the wearer's choice via canvas_app_result (or as a local voice agent turn with reply:"claude-mini"); a tapped choice is NOT a spoken yes, so anything risky still needs his spoken yes. ${NOTE}`,
    inputSchema: { type: 'object', additionalProperties: false, required: ['text'], properties: {
      title: { type: 'string', maxLength: DCAP.title }, text: { type: 'string', maxLength: DCAP.text, description: 'Plain text, newlines kept.' },
      tone: { type: 'string', enum: ['info', 'ok', 'warn', 'error', 'question'], description: 'Shown as a small word in the corner.' },
      choices: { type: 'array', maxItems: DCAP.choices, items: choiceSchema }, reply: replyProp } },
    annotations: { title: 'Send a quick message', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } },
  { name: 'canvas_artifact', title: 'Send a document or visual',
    description: `Artifact delivery: a rich document laid out like good markdown and paginated for the lens: headings, paragraphs, bullet and numbered lists, checklists, key/value rows, small tables, quotes, callouts, charts, big numbers and pictures (each visual gets its own page section). Use for anything bigger than the lens: reports, plans, comparisons, summaries with numbers. Up to ${DCAP.blocks} blocks and ${DCAP.pics} pictures. ${NOTE}`,
    inputSchema: { type: 'object', additionalProperties: false, required: ['blocks'], properties: {
      title: { type: 'string', maxLength: DCAP.title }, subtitle: { type: 'string', maxLength: DCAP.sub },
      blocks: { type: 'array', minItems: 1, maxItems: DCAP.blocks, items: blockSchema } } },
    annotations: { title: 'Send a document or visual', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } },
  { name: 'canvas_app', title: 'Send a mini app',
    description: `Mini app delivery: a small interactive app described as data (no code) that the Dashboard runs on the wearer's glasses. Screens: `
      + `list {items:[{label, value?, sub?, go?|choice?}]} (scrollable; sub shows under the list for the selected row), `
      + `steps {steps:[{text, timer?: seconds, image?: URL}], done?: {label, go?|choice?}} (one step per page; tap starts that step's timer; timers keep running while they browse; no sound), `
      + `detail {blocks:[...same blocks as canvas_artifact], buttons?:[{label, go?|choice?}]}, `
      + `timer {seconds, label?}, `
      + `confirm {text, yes:{label, choice}, no:{label, choice}, risky?} (risky: the agent must still get their spoken yes). `
      + `Each screen needs an id; "start" names the first screen (default: the first). go:"back" returns. Every choice is recorded and reaches you as the wearer's choice: read it with canvas_app_result (it can wait), or with reply:"claude-mini" it is also forwarded to a local voice agent when one is wired up. `
      + `Examples: a step-by-step cooking helper with timers; nearby places as a list with detail screens; an approve/decline flow. Up to ${DCAP.screens} screens and ${DCAP.pics} pictures. ${NOTE}`,
    inputSchema: { type: 'object', additionalProperties: false, required: ['screens'], properties: {
      title: { type: 'string', maxLength: DCAP.title }, start: { type: 'string', maxLength: DCAP.id },
      screens: { type: 'array', minItems: 1, maxItems: DCAP.screens, items: { type: 'object', required: ['id', 'type'], properties: {
        id: { type: 'string', maxLength: DCAP.id }, type: { type: 'string', enum: ['list', 'steps', 'detail', 'timer', 'confirm'] }, title: { type: 'string', maxLength: DCAP.title } } } },
      reply: replyProp } },
    annotations: { title: 'Send a mini app', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } },
  { name: 'canvas_app_result', title: 'Read the wearer\'s choices',
    description: 'Read the choices the wearer made in a message or mini app you pushed (newest first): [{choice, label, screen, at, risky}]. Pass the id returned by the push (default: the newest message or app with choices). For a list or artifact with checkboxes, pass its id to get {checklist:[{text, checked}]}, the boxes as the wearer left them. wait_seconds (0-120) waits for a choice newer than `since` (ms timestamp) before returning. A choice is a tap, never a spoken yes: for anything risky, still ask the wearer to say yes.',
    inputSchema: { type: 'object', additionalProperties: false, properties: { id: { type: 'string', maxLength: 48 }, since: { type: 'number' }, wait_seconds: { type: 'number', minimum: 0, maximum: 120 } } },
    annotations: { title: 'Read the wearer\'s choices', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
];
export const DELIVER_NAMES = new Set(DELIVER_TOOLS.map((t) => t.name));

// ---------- normalization ----------
function choiceOf(c, where) {
  if (typeof c === 'string') c = { label: c };
  if (!isObj(c)) throw new ToolError(`${where} must be {label, id?, risky?}`);
  one(c, ['label', 'id', 'risky'], where);
  const label = s(c.label, DCAP.label, { req: true, where: `${where}.label` });
  return drop({ label, id: id(c.id, `${where}.id`) || label.slice(0, DCAP.id), risky: c.risky === true ? true : undefined });
}
function actionOf(o, where) {
  const go = id(o.go, `${where}.go`), choice = id(o.choice, `${where}.choice`);
  if (go && choice) throw new ToolError(`${where}: use go or choice, not both`);
  return drop({ go, choice });
}
function seriesOf(v, where) {
  return list(v, DCAP.series, where, 1).map((x, i) => {
    const w = `${where}[${i}]`; if (!isObj(x)) throw new ToolError(`${w} must be {name?, values, labels?}`);
    one(x, ['name', 'values', 'labels'], w);
    return drop({ name: s(x.name, DCAP.short, { where: `${w}.name` }), values: nums(x.values, `${w}.values`), labels: x.labels ? list(x.labels, DCAP.values, `${w}.labels`).map((l, j) => s(l, 24, { where: `${w}.labels[${j}]` }) || '') : undefined });
  });
}
function src(v, where) {
  const x = typeof v === 'string' ? v.trim() : '';
  if (!x) throw new ToolError(`${where} is required`);
  if (x.length > 8 * 1024 * 1024) throw new ToolError(`${where} too large`);
  if (!/^(https?:|data:)/i.test(x)) throw new ToolError(`${where} must be an http(s) URL or a data: URL`);
  return x;
}
export function blockOf(b, where) {
  if (!isObj(b)) throw new ToolError(`${where} must be an object with a type`);
  const t = b.type;
  if (!BLOCK_TYPES.includes(t)) throw new ToolError(`${where}.type must be one of ${BLOCK_TYPES.join('|')}`);
  const W = (k) => `${where}.${k}`;
  switch (t) {
    case 'h1': case 'h2': case 'p': case 'quote': case 'callout':
      one(b, ['type', 'text'], where); return { type: t, text: s(b.text, t.startsWith('h') ? DCAP.title : DCAP.text, { multi: t === 'p', req: true, where: W('text') }) };
    case 'bullets': case 'numbered':
      one(b, ['type', 'items'], where); return { type: t, items: list(b.items, DCAP.items, W('items'), 1).map((x, i) => s(x, 300, { req: true, where: `${W('items')}[${i}]` })) };
    case 'checklist':
      one(b, ['type', 'items'], where); return { type: t, items: list(b.items, DCAP.items, W('items'), 1).map((x, i) => { if (typeof x === 'string') x = { text: x }; if (!isObj(x)) throw new ToolError(`${W('items')}[${i}] must be {text, done?}`); return { text: s(x.text, 200, { req: true, where: `${W('items')}[${i}].text` }), done: x.done === true }; }) };
    case 'kv':
      one(b, ['type', 'items'], where); return { type: t, items: list(b.items, DCAP.items, W('items'), 1).map((x, i) => { if (!isObj(x)) throw new ToolError(`${W('items')}[${i}] must be {key, value}`); return { key: s(x.key, DCAP.label, { req: true, where: `${W('items')}[${i}].key` }), value: s(x.value, DCAP.label, { where: `${W('items')}[${i}].value` }) || '' }; }) };
    case 'table': {
      one(b, ['type', 'columns', 'rows'], where);
      const columns = b.columns ? list(b.columns, DCAP.cols, W('columns')).map((c, i) => s(c, 30, { where: `${W('columns')}[${i}]` }) || '') : [];
      const rows = list(b.rows, DCAP.rows, W('rows'), 1).map((r, i) => list(r, DCAP.cols, `${W('rows')}[${i}]`, 1).map((c, j) => s(c, 40, { where: `${W('rows')}[${i}][${j}]` }) || ''));
      return drop({ type: t, columns: columns.length ? columns : undefined, rows });
    }
    case 'chart':
      one(b, ['type', 'chart', 'series', 'unit', 'title', 'caption'], where);
      return drop({ type: t, chart: ['bar', 'line', 'sparkline'].includes(b.chart) ? b.chart : 'line', series: seriesOf(b.series, W('series')), unit: s(b.unit, 16, { where: W('unit') }), title: s(b.title, DCAP.title, { where: W('title') }), caption: s(b.caption, DCAP.sub, { where: W('caption') }) });
    case 'number':
      one(b, ['type', 'value', 'label', 'unit', 'delta', 'trend', 'spark', 'caption'], where);
      return drop({ type: t, value: s(b.value, 24, { req: true, where: W('value') }), label: s(b.label, DCAP.label, { where: W('label') }), unit: s(b.unit, 16, { where: W('unit') }), delta: s(b.delta, 24, { where: W('delta') }),
        trend: ['up', 'down', 'flat'].includes(b.trend) ? b.trend : undefined, spark: b.spark ? nums(b.spark, W('spark')) : undefined, caption: s(b.caption, DCAP.sub, { where: W('caption') }) });
    case 'image':
      one(b, ['type', 'source', 'title', 'caption', 'mode', 'fit', 'invert'], where);
      return drop({ type: t, source: src(b.source, W('source')), title: s(b.title, DCAP.title, { where: W('title') }), caption: s(b.caption, DCAP.sub, { where: W('caption') }),
        mode: ['photo', 'bitmap', 'flat', 'edge'].includes(b.mode) ? b.mode : 'photo', fit: b.fit === 'cover' ? 'cover' : 'contain', invert: b.invert === true ? true : undefined });
    case 'divider': one(b, ['type'], where); return { type: t };
  }
  throw new ToolError('unreachable');
}
function screenOf(sc, where) {
  if (!isObj(sc)) throw new ToolError(`${where} must be an object`);
  const base = { id: id(sc.id, `${where}.id`), type: sc.type, title: s(sc.title, DCAP.title, { where: `${where}.title` }) };
  if (!base.id) throw new ToolError(`${where}.id is required`);
  const W = (k) => `${where}.${k}`;
  switch (sc.type) {
    case 'list':
      one(sc, ['id', 'type', 'title', 'items'], where);
      return drop({ ...base, items: list(sc.items, DCAP.items, W('items'), 1).map((x, i) => { const w = `${W('items')}[${i}]`; if (typeof x === 'string') x = { label: x }; if (!isObj(x)) throw new ToolError(`${w} must be an object`); one(x, ['label', 'value', 'sub', 'go', 'choice'], w);
        return drop({ label: s(x.label, DCAP.label, { req: true, where: `${w}.label` }), value: s(x.value, 24, { where: `${w}.value` }), sub: s(x.sub, DCAP.sub, { where: `${w}.sub` }), ...actionOf(x, w) }); }) });
    case 'steps':
      one(sc, ['id', 'type', 'title', 'steps', 'done'], where);
      return drop({ ...base, steps: list(sc.steps, DCAP.steps, W('steps'), 1).map((x, i) => { const w = `${W('steps')}[${i}]`; if (typeof x === 'string') x = { text: x }; if (!isObj(x)) throw new ToolError(`${w} must be an object`); one(x, ['text', 'timer', 'label', 'image'], w);
        const timer = x.timer === undefined ? undefined : Math.round(Number(x.timer)); if (timer !== undefined && !(timer >= 1 && timer <= DCAP.seconds)) throw new ToolError(`${w}.timer must be 1-${DCAP.seconds} seconds`);
        return drop({ text: s(x.text, 600, { multi: true, req: true, where: `${w}.text` }), timer, label: s(x.label, DCAP.short, { where: `${w}.label` }), image: x.image ? { type: 'image', source: src(x.image, `${w}.image`), mode: 'photo', fit: 'contain' } : undefined }); }),
        done: sc.done ? drop({ label: s(sc.done.label, DCAP.label, { where: W('done.label') }) || 'Done', ...actionOf(sc.done, W('done')) }) : undefined });
    case 'detail':
      one(sc, ['id', 'type', 'title', 'blocks', 'buttons'], where);
      return drop({ ...base, blocks: list(sc.blocks, DCAP.blocks, W('blocks'), 1).map((b, i) => blockOf(b, `${W('blocks')}[${i}]`)),
        buttons: sc.buttons ? list(sc.buttons, DCAP.choices, W('buttons')).map((x, i) => { const w = `${W('buttons')}[${i}]`; if (!isObj(x)) throw new ToolError(`${w} must be an object`); one(x, ['label', 'go', 'choice', 'risky'], w); return drop({ label: s(x.label, DCAP.label, { req: true, where: `${w}.label` }), ...actionOf(x, w), risky: x.risky === true ? true : undefined }); }) : undefined });
    case 'timer': {
      one(sc, ['id', 'type', 'title', 'seconds', 'label'], where);
      const seconds = Math.round(Number(sc.seconds)); if (!(seconds >= 1 && seconds <= DCAP.seconds)) throw new ToolError(`${W('seconds')} must be 1-${DCAP.seconds}`);
      return drop({ ...base, seconds, label: s(sc.label, DCAP.short, { where: W('label') }) });
    }
    case 'confirm': {
      one(sc, ['id', 'type', 'title', 'text', 'yes', 'no', 'risky'], where);
      const yes = isObj(sc.yes) ? sc.yes : { label: 'Yes' }, no = isObj(sc.no) ? sc.no : { label: 'No' };
      return drop({ ...base, text: s(sc.text, DCAP.text, { multi: true, req: true, where: W('text') }), risky: sc.risky === true ? true : undefined,
        yes: drop({ label: s(yes.label, DCAP.label, { where: W('yes.label') }) || 'Yes', ...actionOf({ choice: yes.choice ?? 'yes', go: yes.go }, W('yes')) }),
        no: drop({ label: s(no.label, DCAP.label, { where: W('no.label') }) || 'No', ...actionOf({ choice: no.go ? undefined : no.choice ?? 'no', go: no.go }, W('no')) }) });
    }
  }
  throw new ToolError(`${where}.type must be one of list|steps|detail|timer|confirm`);
}

/** -> {action:'push', item} | {action:'result', id, since, wait} */
export function normalizeDeliver(name, a) {
  if (!isObj(a)) throw new ToolError('arguments must be an object');
  const reply = a.reply === 'claude-mini' ? 'claude-mini' : undefined;
  if (name === 'canvas_message') {
    one(a, ['title', 'text', 'tone', 'choices', 'reply'], name);
    return { action: 'push', item: drop({ kind: 'message', title: s(a.title, DCAP.title, { where: 'title' }), text: s(a.text, DCAP.text, { multi: true, req: true, where: 'text' }),
      tone: ['info', 'ok', 'warn', 'error', 'question'].includes(a.tone) ? a.tone : undefined,
      choices: a.choices ? list(a.choices, DCAP.choices, 'choices').map((c, i) => choiceOf(c, `choices[${i}]`)) : undefined, reply }) };
  }
  if (name === 'canvas_artifact') {
    one(a, ['title', 'subtitle', 'blocks'], name);
    const blocks = list(a.blocks, DCAP.blocks, 'blocks', 1).map((b, i) => blockOf(b, `blocks[${i}]`));
    if (blocks.filter((b) => b.type === 'image').length > DCAP.pics) throw new ToolError(`at most ${DCAP.pics} pictures`);
    return { action: 'push', item: drop({ kind: 'artifact', title: s(a.title, DCAP.title, { where: 'title' }), subtitle: s(a.subtitle, DCAP.sub, { where: 'subtitle' }), blocks }) };
  }
  if (name === 'canvas_app') {
    one(a, ['title', 'start', 'screens', 'reply'], name);
    const screens = list(a.screens, DCAP.screens, 'screens', 1).map((sc, i) => screenOf(sc, `screens[${i}]`));
    const ids = new Set(); for (const sc of screens) { if (ids.has(sc.id)) throw new ToolError(`screen id "${sc.id}" is used twice`); ids.add(sc.id); }
    const gos = []; for (const sc of screens) { for (const x of [...(sc.items || []), ...(sc.buttons || []), sc.done, sc.yes, sc.no].filter(Boolean)) if (x.go && x.go !== 'back') gos.push(x.go); }
    const bad = gos.find((g) => !ids.has(g)); if (bad) throw new ToolError(`go: "${bad}" is not a screen id`);
    const start = id(a.start, 'start') || screens[0].id; if (!ids.has(start)) throw new ToolError(`start: "${start}" is not a screen id`);
    let pics = 0; for (const sc of screens) pics += (sc.blocks || []).filter((b) => b.type === 'image').length + (sc.steps || []).filter((x) => x.image).length;
    if (pics > DCAP.pics) throw new ToolError(`at most ${DCAP.pics} pictures per app`);
    return { action: 'push', item: drop({ kind: 'app', title: s(a.title, DCAP.title, { where: 'title' }), start, screens, reply }) };
  }
  if (name === 'canvas_app_result') {
    one(a, ['id', 'since', 'wait_seconds'], name);
    const wait = Math.max(0, Math.min(120, Number(a.wait_seconds) || 0));
    return { action: 'result', id: a.id ? String(a.id).slice(0, 48) : null, since: Number.isFinite(Number(a.since)) ? Number(a.since) : 0, wait };
  }
  throw new ToolError('unknown tool');
}

/** Every image block of a new-kind item (to fetch at push time). */
export function imageBlocks(item) {
  if (item.kind === 'artifact') return item.blocks.filter((b) => b.type === 'image');
  if (item.kind === 'app') return item.screens.flatMap((sc) => [...(sc.blocks || []).filter((b) => b.type === 'image'), ...(sc.steps || []).map((x) => x.image).filter(Boolean)]);
  return [];
}

// ---------- the Canvas app's plain version (it has no renderer for these kinds) ----------
const textOfBlock = (b) => {
  switch (b.type) {
    case 'h1': case 'h2': return `\n${b.text}`;
    case 'p': case 'quote': case 'callout': return b.text;
    case 'bullets': return b.items.map((x) => `• ${x}`).join('\n');
    case 'numbered': return b.items.map((x, i) => `${i + 1}. ${x}`).join('\n');
    case 'checklist': return b.items.map((x) => `${x.done ? '●' : '○'} ${x.text}`).join('\n'); // ticked on the Dashboard; no boxes here, where they can't be
    case 'kv': return b.items.map((x) => `${x.key}: ${x.value}`).join('\n');
    case 'table': return [...(b.columns ? [b.columns.join(' | ')] : []), ...b.rows.map((r) => r.join(' | '))].join('\n');
    case 'number': return `${b.label ? b.label + ': ' : ''}${b.value}${b.unit ? ' ' + b.unit : ''}`;
    default: return '';
  }
};
export function legacyOf(it) {
  if (!it || !['message', 'artifact', 'app'].includes(it.kind)) return it;
  const base = { id: it.id, ts: it.ts, seen: it.seen, source: it.source, style: 'lite' };
  if (it.kind === 'message') return { ...base, kind: 'card', title: it.title || 'Message', body: `${it.text}${it.choices ? `\n\nChoices in the Dashboard Inbox: ${it.choices.map((c) => c.label).join(' · ')}` : ''}`.slice(0, 2000) };
  if (it.kind === 'app') return { ...base, kind: 'card', title: it.title || 'Mini app', icon: 'list', body: `A mini app. Open it in the Dashboard's Inbox.\n\n${it.screens.map((sc) => `• ${sc.title || sc.id}`).join('\n')}`.slice(0, 2000) };
  const pages = []; let text = [];
  const flush = () => { const body = text.join('\n').replace(/^\n+/, '').trim(); if (body) pages.push({ kind: 'card', title: it.title || '', body: body.slice(0, 2000), style: 'lite' }); text = []; };
  for (const b of it.blocks) {
    if (b.type === 'chart') { flush(); pages.push({ kind: 'chart', chart: b.chart, series: b.series, unit: b.unit, title: b.title || it.title, caption: b.caption, style: 'lite' }); }
    else if (b.type === 'image' && b.imageBuffer) { flush(); pages.push({ kind: 'image', imageBuffer: b.imageBuffer, title: b.title, caption: b.caption, mode: b.mode, fit: b.fit, style: 'lite' }); }
    else text.push(textOfBlock(b));
  }
  flush();
  if (!pages.length) pages.push({ kind: 'card', title: it.title || 'Document', body: it.subtitle || ' ', style: 'lite' });
  return pages.length === 1 ? { ...base, ...pages[0] } : { ...base, kind: 'deck', title: it.title, pages: pages.slice(0, 12) };
}
