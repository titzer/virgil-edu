# Learn Virgil by example

An interactive page that teaches [Virgil](https://github.com/titzer/virgil) through small
programs you can edit and run. The Virgil compiler, compiled to WebAssembly, is embedded in the
page and runs programs with its built-in interpreter (`v3c -run`). There is no server.

    make          # build dist/index.html, a single self-contained file (about 1.1 MB)
    make test     # run every example and some GC tests, and compare with the native compiler
    make compiler # rebuild the embedded compiler after updating Virgil

Open `dist/index.html` directly, or put it on any web host. Building needs Node, a Virgil git
checkout in `../virgil` (or `VIRGIL_REPO=...`), and a machine that can run one of Virgil's stable
binaries. The `master` branch is built unless `VIRGIL_REF` names another commit.

## Files

- `src/index.html`: the lessons. A comment at the top explains how to add an example.
- `src/app.js`, `src/style.css`: the editor, output and navigation.
- `src/runner.js`: runs the compiler in a Web Worker, on a small in-memory WASI host.
- `tools/`: builds the compiler, builds the page, and tests the examples.

## Memory

The embedded compiler is built with Virgil's own `bin/dev/v3c-wasm-wasi1`, with its garbage
collector and a 200 MB heap. The collector copies between two halves of the heap, so a program and
the interpreter together can keep about 100 MB alive. Beyond that, the program stops with
`!HeapOverflow`. Every run starts in a new Web Worker with a fresh heap.

This needs Virgil 27a15a999 or later. Before that, garbage collection crashed on Wasm targets.
`make test` includes programs that force collections, to catch it if that breaks again.

### Why not `wasm-gc`?

Virgil can also compile itself for the `wasm-gc` target, which uses the browser's collector. It
works, but suits this page less well. Measured with Node 26 and Virgil 27a15a999:

|                     | `wasm` (used here)          | `wasm-gc`                         |
|---------------------|-----------------------------|-----------------------------------|
| Hello World         | 13 ms                       | 133 ms                            |
| 10M loop iterations | 0.8 s                       | 1.2 s                             |
| Runaway recursion   | `!HeapOverflow` in 0.2 s    | grows to about 4 GB, then crashes |
| Compiler, gzipped   | 824 KB                      | 844 KB                            |
