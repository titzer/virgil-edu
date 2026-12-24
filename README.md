# Learn Virgil by example

An interactive page that teaches [Virgil](https://github.com/titzer/virgil) through small
programs you can edit and run. The Virgil compiler, compiled to WebAssembly, is embedded in the
page and runs programs with its built-in interpreter (`v3c -run`). There is no server.

    make          # build dist/index.html, a single self-contained file (about 830 KB)
    make test     # run every example, and compare its output with the native compiler's
    make compiler # rebuild the embedded compiler after updating Virgil

Open `dist/index.html` directly, or put it on any web host. Building needs Node, a Virgil git
checkout in `../virgil` (or `VIRGIL_REPO=...`), and a machine that can run one of Virgil's stable
binaries. The `master` branch is built unless `VIRGIL_REF` names another commit.

## Files

- `src/index.html`: the lessons. A comment at the top explains how to add an example.
- `src/app.js`, `src/style.css`: the editor, output and navigation.
- `src/runner.js`: runs the compiler in a Web Worker, on a small in-memory WASI host.
- `tools/`: builds the compiler, builds the page, and tests the examples.

## Why there is no garbage collector

The embedded compiler has a 1000 MB heap and never collects it. Each run starts with a fresh heap,
so this only limits a single run, which stops with "Out of memory" if it uses everything up. As of
Virgil 270a8c0db, collecting doesn't work for this program:

- `bin/dev/v3c-wasm-wasi1` enables the collector, but doesn't set `-shadow-stack-size` or include
  `ShadowStackScanner.v3`, so the first collection crashes.
- With both added, the compiler traps in `Compilation.getInterpreter` before running anything,
  because memory from address 0 up has been overwritten. The same happens on `wasm-wave`.
