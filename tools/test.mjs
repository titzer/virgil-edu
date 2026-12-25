// Runs every example in src/index.html on the Wasm compiler, checks that it succeeds or fails
// as its data-expect says, and checks that the native compiler prints exactly the same thing.
// Then does the same for some programs that stress the garbage collector.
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

const tests = [];
for (const [, attributes, body] of html.matchAll(/<script type="text\/virgil"([^>]*)>(.*?)<\/script>/gs)) {
  const name = attributes.match(/data-name="(\w+)"/)[1] + '.v3';
  const expected = attributes.match(/data-expect="(\w+)"/)?.[1] ?? 'success';
  tests.push({ name, expected, source: body.replace(/^\s*\n/, '').trimEnd() + '\n' });
}
const exampleCount = tests.length;

tests.push({ name: 'GcGarbage.v3', expected: 'success', source: `
def main() {
    var sum = 0;
    for (i < 10000000) sum = sum + i;
    System.puti(sum);
}
` }, { name: 'GcLiveData.v3', expected: 'success', source: `
class Link(value: int, next: Link) { }
def main() {
    var keep: Link;
    for (i < 2000000) {
        var link = Link.new(i, keep);
        if (i % 100 == 0) keep = link;
    }
    var n = 0, sum = 0;
    for (l = keep; l != null; l = l.next) { n++; sum = sum + l.value; }
    System.puti(n); System.ln();
    System.puti(sum); System.ln();
}
` }, { name: 'GcHeapOverflow.v3', expected: 'exception', stderr: /^!HeapOverflow/, source: `
def recurse(n: int) -> int { return 1 + recurse(n + 1); }
def main() { System.puti(recurse(0)); }
` });

let failures = 0;
for (const { name, expected, source, stderr } of tests) {
  const out = { 1: '', 2: '' };
  const result = runVirgil(module, { [name]: source }, (fd, data) => { out[fd] += Buffer.from(data).toString(); });
  const actual = result.status !== 'exit' ? `${result.status}: ${result.message}`
    : out[2] ? 'exception' : result.code !== 0 ? 'error' : 'success';

  const problems = [];
  if (actual !== expected) problems.push(`expected ${expected}, got ${actual}`);
  if (stderr) { // the native compiler's heap has a different size, so don't compare
    if (!stderr.test(out[2])) problems.push(`expected ${stderr} on standard error`);
    report();
    continue;
  }

  writeFileSync(join(dir, name), source);
  const reference = spawnSync(native, ['-run', name], { cwd: dir, encoding: 'utf8' });
  if (reference.error) throw reference.error;

  if (reference.stdout !== out[1] || reference.stderr !== out[2]) problems.push('output differs from the native compiler');
  if ((reference.status & 0xff) !== ((result.code ?? 0) & 0xff)) problems.push(`exit code ${result.code}, native ${reference.status}`);
  report();

  function report() {
    console.log(`${problems.length ? 'FAIL' : 'ok  '} ${name} (${actual})${problems.map((p) => `\n     ${p}`).join('')}`);
    if (verbose || problems.length) console.log((out[1] + out[2]).replace(/^/gm, '     | '));
    if (problems.length) failures++;
  }
}
rmSync(dir, { recursive: true });
console.log(`${tests.length - failures} of ${tests.length} passed (${exampleCount} examples)`);
process.exit(failures || !exampleCount ? 1 : 0);
