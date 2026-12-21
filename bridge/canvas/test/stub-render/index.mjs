// Test-only renderer: echoes item/page/ctx as JSON in text container 2 so the harness can assert the hub's ctx.
// Layout depends only on (item, page), as the round-2 contract requires.
const pagesOf = (item) => (item.kind === 'deck' ? item.pages.length : Math.max(1, String(item.body || '').split('|').length));
export function pages(item) { return pagesOf(item); }
const v = (key, obj) => ({ key, texts: [{ id: 1, x: 0, y: 0, w: 576, h: 288, text: ' ', capture: true }, { id: 2, x: 8, y: 40, w: 560, h: 200, text: JSON.stringify(obj) }], images: [] });
export function renderPage(item, pageIndex, ctx) {
  const view = v(`${item.id}:${pageIndex}`, { id: item.id, title: item.title, page: pageIndex, ctx });
  if (ctx.pulse) view.anim = { id: 2, steps: ['●', '○', '●'], ms: 150 };
  return view;
}
export function renderIdle(args) { return v('idle', { idle: args }); }
export function renderHidden() { return v('hidden', { hidden: true }); }
export function renderHelp() { return v('help', { help: true }); }
