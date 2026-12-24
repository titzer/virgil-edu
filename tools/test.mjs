// Runs every example in src/index.html on the Wasm compiler, checks that it succeeds or fails
// as its data-expect says, and checks that the native compiler prints exactly the same thing.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runVirgil } from '../src/runner.js';

const root = new URL('..', import.meta.url);
const module = new WebAssembly.Module(readFileSync(new URL('build/Aeneas.wasm', root)));
const native = fileURLToPath(new URL('build/host/Aeneas', root));
const html = readFileSync(new URL('src/index.html', root), 'utf8').replace(/<!--.*?-->/gs, '');
const verbose = process.argv.includes('-v');
const dir = mkdtempSync(join(tmpdir(), 'virgil-edu-'));

let failures = 0, count = 0;
for (const [, attributes, body] of html.matchAll(/<script type="text\/virgil"([^>]*)>(.*?)<\/script>/gs)) {
  const name = attributes.match(/data-name="(\w+)"/)[1] + '.v3';
  const expected = attributes.match(/data-expect="(\w+)"/)?.[1] ?? 'success';
  const source = body.replace(/^\s*\n/, '').trimEnd() + '\n';

  const out = { 1: '', 2: '' };
  const result = runVirgil(module, { [name]: source }, (fd, data) => { out[fd] += Buffer.from(data).toString(); });
  const actual = result.status !== 'exit' ? `${result.status}: ${result.message}`
    : out[2] ? 'exception' : result.code !== 0 ? 'error' : 'success';

  writeFileSync(join(dir, name), source);
  const reference = spawnSync(native, ['-run', name], { cwd: dir, encoding: 'utf8' });
  if (reference.error) throw reference.error;

  const problems = [];
  if (actual !== expected) problems.push(`expected ${expected}, got ${actual}`);
  if (reference.stdout !== out[1] || reference.stderr !== out[2]) problems.push('output differs from the native compiler');
  if ((reference.status & 0xff) !== ((result.code ?? 0) & 0xff)) problems.push(`exit code ${result.code}, native ${reference.status}`);
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name} (${actual})${problems.map((p) => `\n     ${p}`).join('')}`);
  if (verbose || problems.length) console.log((out[1] + out[2]).replace(/^/gm, '     | '));
  count++;
  if (problems.length) failures++;
}
rmSync(dir, { recursive: true });
console.log(`${count - failures} of ${count} examples passed`);
process.exit(failures || !count ? 1 : 0);
