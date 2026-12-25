// Turns each <script type="text/virgil"> into an editable, runnable example.

const MAX_OUTPUT = 200_000; // bytes of output kept before a program is stopped

// ---- Loading the compiler and running programs -------------------------------------------

// tools/build.mjs embeds the gzipped compiler (base64) and the worker's source in the page.
const embedded = (id) => document.getElementById(id).textContent.trim();

const workerUrl = URL.createObjectURL(
  new Blob([embedded('worker-source')], { type: 'text/javascript' }));

let compilerBytes;
function loadCompiler() {
  return compilerBytes ??= (async () => {
    const gzipped = Uint8Array.from(atob(embedded('compiler')), (c) => c.charCodeAt(0));
    const stream = new Blob([gzipped]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).arrayBuffer();
  })();
}

// Runs a program in its own worker, so it can be stopped and its memory is always released.
// Returns a function that stops it. onDone is called exactly once.
function run(files, onOutput, onDone) {
  let finished = false, produced = 0;
  const worker = new Worker(workerUrl);
  const finish = (result) => {
    if (finished) return;
    finished = true;
    worker.terminate();
    onDone(result);
  };
  worker.onmessage = async ({ data }) => {
    if (finished) return;
    if (data.ready) {
      try {
        const wasm = await loadCompiler();
        if (!finished) worker.postMessage({ wasm, files });
      } catch (e) {
        finish({ status: 'crash', message: `couldn't load the compiler: ${e}` });
      }
    }
    if (data.out) {
      onOutput(data.out);
      for (const chunk of data.out) produced += chunk.data.length;
      if (produced > MAX_OUTPUT) finish({ status: 'flood' });
    }
    if (data.done) finish(data.done);
  };
  worker.onerror = (e) => finish({ status: 'crash', message: e.message || 'the worker failed to start' });
  return () => finish({ status: 'stopped' });
}

// ---- Syntax highlighting -----------------------------------------------------------------

const TOKENS = new RegExp([
  /(?<co>\/\/.*)/,
  /(?<st>"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])+'?)/,
  /(?<nu>\b(?:0x[\da-fA-F_]+|0b[01_]+|\d[\d_]*(?:\.\d+)?(?:[eE][-+]?\d+)?)[a-zA-Z]*\b)/,
  /(?<kw>\b(?:break|case|class|component|continue|def|else|enum|export|extends|false|for|if|import|in|layout|match|new|null|packing|private|return|super|this|true|type|var|while)\b)/,
  /(?<ty>\b(?:Array|Range|bool|byte|double|float|int|long|string|void|[iu]\d{1,2})\b)/,
].map((r) => r.source).join('|'), 'g');

function span(className, text) {
  const element = document.createElement('span');
  element.className = className;
  element.textContent = text;
  return element;
}

function highlightLine(line) {
  const nodes = [];
  let end = 0;
  for (const m of line.matchAll(TOKENS)) {
    if (m.index > end) nodes.push(line.slice(end, m.index));
    const [kind] = Object.entries(m.groups).find(([, text]) => text !== undefined);
    nodes.push(span(kind, m[0]));
    end = m.index + m[0].length;
  }
  nodes.push(line.slice(end));
  return nodes;
}

// ---- Output ------------------------------------------------------------------------------

const ANSI = /\x1b\[([\d;]*)m/;
const ANSI_CLASS = { '0;31': 'ansi-red', '0;34': 'ansi-blue', '0;36': 'ansi-cyan' };

// Appends program output to an element, translating the terminal colors the compiler uses.
class OutputView {
  constructor(element) { this.element = element; }
  clear() {
    this.element.textContent = '';
    this.text = '';
    this.wroteError = false;
    this.color = '';
    this.partial = '';
    this.decoder = new TextDecoder();
  }
  write({ fd, data }) {
    let text = this.partial + this.decoder.decode(data, { stream: true });
    this.partial = '';
    // An escape sequence may be split across two writes.
    const cut = text.search(/\x1b(\[[\d;]*)?$/);
    if (cut >= 0) {
      this.partial = text.slice(cut);
      text = text.slice(0, cut);
    }
    if (fd === 2) this.wroteError = true;
    const parts = text.split(ANSI); // text, code, text, code, ..., text
    parts.forEach((part, i) => {
      if (i % 2 === 1) this.color = ANSI_CLASS[part] ?? '';
      else if (part) {
        this.text += part;
        this.element.append(span(this.color || (fd === 2 ? 'stderr' : ''), part));
      }
    });
  }
}

function describe(result, view, compileFailed) {
  const time = result.ms === undefined ? '' : ` in ${Math.max(1, Math.round(result.ms))} ms`;
  switch (result.status) {
    case 'exit':
      if (compileFailed) return ['Didn’t compile', true];
      if (/^!HeapOverflow/m.test(view.text)) {
        return ['Out of memory. Is something recursing or allocating without end?', true];
      }
      if (view.wroteError) return ['Stopped by an exception', true];
      if (result.code !== 0) return [`main returned ${result.code}${time}`, false];
      return [(view.text ? 'Finished' : 'Finished with no output') + time, false];
    case 'stopped': return ['Stopped', false];
    case 'flood': return ['Stopped: too much output', true];
    case 'memory': return ['The browser couldn’t provide enough memory to run the compiler', true];
    case 'stack': return ['Stack overflow. Is something recursing without end?', true];
    default: return [`The compiler crashed: ${result.message}`, true];
  }
}

// ---- Examples ----------------------------------------------------------------------------

function element(tag, className, props = {}, ...children) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  Object.assign(e, props);
  e.append(...children);
  return e;
}

let stopCurrent = () => {}; // only one example runs at a time

function createExample(script) {
  const fileName = `${script.dataset.name}.v3`;
  const original = script.textContent.replace(/^\s*\n/, '').trimEnd() + '\n';

  const runButton = element('button', 'run', { type: 'button', textContent: 'Run' });
  const resetButton = element('button', '', { type: 'button', textContent: 'Reset', disabled: true });
  const gutter = element('div', 'gutter');
  gutter.setAttribute('aria-hidden', 'true');
  const code = element('pre');
  code.setAttribute('aria-hidden', 'true');
  const input = element('textarea', '', { value: original, spellcheck: false, wrap: 'off' });
  for (const [name, value] of Object.entries({
    'aria-label': `${fileName} source code`, autocapitalize: 'off', autocomplete: 'off', autocorrect: 'off',
  })) input.setAttribute(name, value);
  const text = element('pre', '', { tabIndex: 0 });
  text.setAttribute('aria-label', 'Program output');
  const status = element('p', 'status');
  status.setAttribute('role', 'status');
  const output = element('div', 'output', { hidden: true }, text, status);
  const view = new OutputView(text);

  script.replaceWith(element('div', 'example', {},
    element('div', 'toolbar', {}, element('span', 'filename', { textContent: fileName }), resetButton, runButton),
    element('div', 'editor', {}, gutter,
      element('div', 'scroller', {}, element('div', 'layers', {}, code, input))),
    output));

  let badLines = new Set();
  function render() {
    const lines = input.value.split('\n');
    code.replaceChildren(...lines.flatMap((line, i) => {
      const nodes = highlightLine(line);
      return [badLines.has(i + 1) ? element('span', 'bad', {}, ...nodes) : nodes, '\n'].flat();
    }));
    gutter.replaceChildren(...lines.map((_, i) =>
      element('div', badLines.has(i + 1) ? 'bad' : '', { textContent: i + 1 })));
    resetButton.disabled = input.value === original;
  }

  // Finds "[File.v3 @ line:column]" in the output. The compiler reports every error this way;
  // an exception's stack trace does too, and there the first entry is where it was thrown.
  function markErrors(compileFailed) {
    const found = [...view.text.matchAll(/\[(\w+\.v3) @ (\d+):\d+\]/g)]
      .filter((m) => m[1] === fileName).map((m) => Number(m[2]));
    badLines = new Set(compileFailed ? found : found.slice(0, 1));
    render();
  }

  let stop = null;
  function start() {
    stopCurrent();
    view.clear();
    badLines = new Set();
    render();
    output.hidden = false;
    status.className = 'status';
    status.textContent = 'Running…';
    runButton.textContent = 'Stop';
    runButton.classList.add('running');
    stopCurrent = stop = run({ [fileName]: input.value }, (chunks) => {
      for (const chunk of chunks) view.write(chunk);
      text.scrollTop = text.scrollHeight;
    }, (result) => {
      stop = null;
      stopCurrent = () => {};
      runButton.textContent = 'Run';
      runButton.classList.remove('running');
      const compileFailed = result.status === 'exit' && result.code !== 0
        && new RegExp(`^\\[${fileName} @ \\d+:\\d+\\] \\w+: `, 'm').test(view.text);
      if (compileFailed || view.wroteError) markErrors(compileFailed);
      const [message, failed] = describe(result, view, compileFailed);
      status.textContent = message;
      status.classList.toggle('failed', failed);
    });
  }

  runButton.onclick = () => (stop ? stop() : start());
  resetButton.onclick = () => {
    if (stop) stop();
    input.value = original;
    badLines = new Set();
    output.hidden = true;
    render();
    input.focus();
  };
  input.oninput = () => {
    badLines = new Set(); // line numbers may have shifted
    render();
  };

  let tabLeaves = false; // after Escape, Tab moves focus as usual instead of indenting
  input.onkeydown = (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      start();
    } else if (e.key === 'Tab' && !e.shiftKey && !tabLeaves) {
      e.preventDefault();
      insert('    ');
    } else if (e.key === 'Enter' && !e.isComposing) {
      const before = input.value.slice(0, input.selectionStart);
      const line = before.slice(before.lastIndexOf('\n') + 1);
      e.preventDefault();
      insert('\n' + line.match(/^\s*/)[0] + (/\{\s*$/.test(line) ? '    ' : ''));
    }
    tabLeaves = e.key === 'Escape';
  };
  // execCommand is the only way to edit a textarea that keeps the browser's undo history.
  function insert(string) {
    if (!document.execCommand('insertText', false, string)) {
      input.setRangeText(string, input.selectionStart, input.selectionEnd, 'end');
      render();
    }
  }

  render();
}

document.querySelectorAll('script[type="text/virgil"]').forEach(createExample);

// ---- Navigation --------------------------------------------------------------------------

const links = new Map([...document.querySelectorAll('nav a')].map((a) => [a.hash.slice(1), a]));
const sections = [...document.querySelectorAll('main section')];
function updateNav() {
  const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 2;
  const current = atEnd ? sections.at(-1)
    : sections.findLast((s) => s.getBoundingClientRect().top < innerHeight / 3);
  for (const [id, link] of links) {
    if (id === current?.id) link.setAttribute('aria-current', 'true');
    else link.removeAttribute('aria-current');
  }
}
addEventListener('scroll', updateNav, { passive: true });
updateNav();
