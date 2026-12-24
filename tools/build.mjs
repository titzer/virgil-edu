// Combines src/ and build/Aeneas.wasm into one self-contained page, dist/index.html.
// Everything is inlined so that the page also works when opened directly from disk, where
// browsers refuse to fetch files or start workers from them.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const root = new URL('..', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

function replaceOnce(text, from, to) {
  if (text.split(from).length !== 2) throw new Error(`expected exactly one ${JSON.stringify(from)}`);
  return text.replace(from, () => to);
}
function inlineScript(attributes, content) {
  if (/<\/script|<!--/i.test(content)) throw new Error(`can't inline script: ${attributes}`);
  return `<script ${attributes}>\n${content}\n</script>`;
}

// Chrome won't start a *module* worker on a page opened from disk, so make it a classic script.
const worker = replaceOnce(read('src/runner.js'), '\nexport function ', '\nfunction ');

const compiler = gzipSync(readFileSync(new URL('build/Aeneas.wasm', root)), { level: 9 });
let html = read('src/index.html');
html = replaceOnce(html, '<link rel="stylesheet" href="style.css">', `<style>\n${read('src/style.css')}</style>`);
html = replaceOnce(html, '<script type="module" src="app.js"></script>', [
  inlineScript('type="text/plain" id="worker-source"', worker),
  inlineScript('type="text/plain" id="compiler"', compiler.toString('base64')),
  inlineScript('type="module"', read('src/app.js')),
].join('\n'));

mkdirSync(new URL('dist', root), { recursive: true });
writeFileSync(new URL('dist/index.html', root), html);
console.log(`dist/index.html: ${(html.length / 1024).toFixed(0)} KB`);
