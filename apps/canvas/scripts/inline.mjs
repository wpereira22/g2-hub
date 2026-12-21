// Inline dist/app.js into dist/index.html as a classic script, then remove app.js.
// REQUIRED: a module script or a separate file can leave a packaged Even Hub app blank.
import { readFileSync, writeFileSync, rmSync, readdirSync } from 'node:fs';
const html = readFileSync('dist/index.html', 'utf8');
const js = readFileSync('dist/app.js', 'utf8').replace(/<\/script/gi, '<\\/script');
const out = html.replace(/<script[^>]*src="[^"]*app\.js"[^>]*><\/script>/, '');
if (out === html) throw new Error('app.js script tag not found in dist/index.html');
writeFileSync('dist/index.html', out.replace('</body>', () => `<script>${js}</script>\n</body>`));
rmSync('dist/app.js');
for (const f of readdirSync('dist')) if (f !== 'index.html') console.log('extra file in dist:', f);
console.log('inlined app.js into dist/index.html');
