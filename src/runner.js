// Runs the Virgil compiler (compiled to Wasm) on some source text, in its interpreter mode.
//
// This file is used in two places: as a Web Worker in the page, and as a module imported by
// tools/test.mjs under Node. The compiler expects a WASI host, so this provides the handful of
// WASI preview 1 functions it imports, backed by an in-memory, read-only file system.

const ERRNO = { SUCCESS: 0, BADF: 8, NOENT: 44, NOSYS: 52 };
const ROOT_FD = 3;

class Exit {
  constructor(code) { this.code = code; }
}

// module: the compiled WebAssembly.Module of the compiler
// files:  { name: source text }; the names are passed to the compiler in order
// write:  (fd, Uint8Array) => void, called with output on fd 1 or 2
// returns { status: 'exit', code } or { status: 'memory' | 'stack' | 'crash', message }
export function runVirgil(module, files, write) {
  const encoder = new TextEncoder(), decoder = new TextDecoder();
  const names = Object.keys(files);
  const contents = new Map(names.map((n) => [n, encoder.encode(files[n])]));
  const args = ['v3c', '-run', ...names].map((a) => encoder.encode(a + '\0'));
  const open = new Map(); // fd -> { data, pos }
  let nextFd = ROOT_FD + 1;
  let memory;

  // Views are recreated per call, because growing memory would detach them.
  const view = () => new DataView(memory.buffer);
  const bytes = (ptr, len) => new Uint8Array(memory.buffer, ptr, len);

  const wasi = {
    args_sizes_get(countPtr, sizePtr) {
      view().setUint32(countPtr, args.length, true);
      view().setUint32(sizePtr, args.reduce((sum, a) => sum + a.length, 0), true);
      return ERRNO.SUCCESS;
    },
    args_get(argv, buf) {
      for (const arg of args) {
        view().setUint32(argv, buf, true);
        bytes(buf, arg.length).set(arg);
        argv += 4;
        buf += arg.length;
      }
      return ERRNO.SUCCESS;
    },
    proc_exit(code) { throw new Exit(code); },
    clock_time_get(id, precision, ptr) {
      const ms = performance.timeOrigin + performance.now();
      view().setBigUint64(ptr, BigInt(Math.round(ms * 1000)) * 1000n, true);
      return ERRNO.SUCCESS;
    },
    fd_prestat_get(fd, ptr) {
      if (fd !== ROOT_FD) return ERRNO.BADF;
      view().setUint32(ptr, 0, true); // a directory
      view().setUint32(ptr + 4, 1, true); // whose name, ".", has length 1
      return ERRNO.SUCCESS;
    },
    fd_prestat_dir_name(fd, ptr, len) {
      if (fd !== ROOT_FD) return ERRNO.BADF;
      bytes(ptr, len).set(encoder.encode('.').subarray(0, len));
      return ERRNO.SUCCESS;
    },
    path_open(dirFd, flags, pathPtr, pathLen, oflags, rights, inheriting, fdflags, fdPtr) {
      const data = contents.get(decoder.decode(bytes(pathPtr, pathLen)));
      if (!data) return ERRNO.NOENT;
      open.set(nextFd, { data, pos: 0 });
      view().setUint32(fdPtr, nextFd++, true);
      return ERRNO.SUCCESS;
    },
    fd_close(fd) { return open.delete(fd) ? ERRNO.SUCCESS : ERRNO.BADF; },
    fd_seek(fd, offset, whence, posPtr) {
      const file = open.get(fd);
      if (!file) return ERRNO.BADF;
      const base = [0, file.pos, file.data.length][whence];
      file.pos = Math.max(0, base + Number(offset));
      view().setBigUint64(posPtr, BigInt(file.pos), true);
      return ERRNO.SUCCESS;
    },
    fd_read(fd, iovs, count, readPtr) {
      const file = open.get(fd);
      if (!file && fd !== 0) return ERRNO.BADF;
      let total = 0;
      if (file) { // standard input is always at end of file
        for (let i = 0; i < count; i++) {
          const ptr = view().getUint32(iovs + i * 8, true);
          const len = view().getUint32(iovs + i * 8 + 4, true);
          const chunk = file.data.subarray(file.pos, file.pos + len);
          bytes(ptr, chunk.length).set(chunk);
          file.pos += chunk.length;
          total += chunk.length;
        }
      }
      view().setUint32(readPtr, total, true);
      return ERRNO.SUCCESS;
    },
    fd_write(fd, iovs, count, writtenPtr) {
      if (fd !== 1 && fd !== 2) return ERRNO.BADF;
      let total = 0;
      for (let i = 0; i < count; i++) {
        const ptr = view().getUint32(iovs + i * 8, true);
        const len = view().getUint32(iovs + i * 8 + 4, true);
        if (len > 0) write(fd, bytes(ptr, len).slice());
        total += len;
      }
      view().setUint32(writtenPtr, total, true);
      return ERRNO.SUCCESS;
    },
  };
  for (const { module: from, name } of WebAssembly.Module.imports(module)) {
    if (from === 'wasi_snapshot_preview1' && !wasi[name]) wasi[name] = () => ERRNO.NOSYS;
  }

  try {
    const instance = new WebAssembly.Instance(module, { wasi_snapshot_preview1: wasi });
    memory = instance.exports.memory;
    instance.exports._start();
    return { status: 'exit', code: 0 };
  } catch (e) {
    if (e instanceof Exit) return { status: 'exit', code: e.code | 0 };
    const message = String((e && e.message) || e);
    // The allocation stub executes "unreachable" when the heap is used up.
    if (e instanceof WebAssembly.RuntimeError && /unreachable/i.test(message)) {
      return { status: 'memory', message };
    }
    if (e instanceof RangeError && /memory/i.test(message)) return { status: 'memory', message };
    if (e instanceof RangeError || /recursion|stack/i.test(message)) return { status: 'stack', message };
    return { status: 'crash', message };
  }
}

// Web Worker entry point: receives { wasm, files } and posts { out } messages, then { done }.
if (typeof WorkerGlobalScope !== 'undefined') {
  const FLUSH_BYTES = 8192;
  const EAGER_WRITES = 200;
  let pending = [], pendingBytes = 0, writes = 0;

  const flush = () => {
    if (pendingBytes > 0) postMessage({ out: pending });
    pending = [];
    pendingBytes = 0;
  };
  const write = (fd, data) => {
    pending.push({ fd, data });
    pendingBytes += data.length;
    // The first writes are sent right away, so that a program which prints and then loops
    // forever still shows its output. After that they are batched.
    if (++writes <= EAGER_WRITES || pendingBytes >= FLUSH_BYTES) flush();
  };

  onmessage = async ({ data: { wasm, files } }) => {
    try {
      const module = await WebAssembly.compile(wasm);
      const start = performance.now();
      const result = runVirgil(module, files, write);
      flush();
      postMessage({ done: { ...result, ms: performance.now() - start } });
    } catch (e) {
      postMessage({ done: { status: 'crash', message: String(e), ms: 0 } });
    }
  };
  postMessage({ ready: true });
}
