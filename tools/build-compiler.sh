#!/usr/bin/env bash
# Builds build/Aeneas.wasm: the Virgil compiler, compiled to WebAssembly (WASI preview 1).
#
#   VIRGIL_REPO  path to a Virgil git checkout   (default: ../virgil)
#   VIRGIL_REF   commit, tag or branch to build  (default: master)
#
# The chosen commit is exported into build/virgil and bootstrapped there from its own
# stable binaries. The Virgil checkout is only read, and its bin/current is not used: a
# compiler that doesn't match the runtime sources can silently produce broken binaries.
set -euo pipefail

ROOT=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
REPO=${VIRGIL_REPO:-$ROOT/../virgil}
REF=${VIRGIL_REF:-master}
OUT=$ROOT/build
SRC=$OUT/virgil
HOST_OUT=$OUT/host

COMMIT=$(git -C "$REPO" rev-parse --verify "$REF^{commit}")
echo "Virgil $REF = $COMMIT"

rm -rf "$SRC" "$HOST_OUT"
mkdir -p "$SRC" "$HOST_OUT"
git -C "$REPO" archive "$COMMIT" | tar x -C "$SRC"
cd "$SRC"

# Unquoted on purpose below: these are lists of globs, relative to $SRC.
SOURCES="aeneas/src/*/*.v3 $(cat aeneas/DEPS)"

# Stage 1: stable compiler -> native compiler for this machine, from the exported source.
for host in $(bin/dev/sense_host); do
	if [ -x "bin/stable/$host/Aeneas" ] && [ -x "bin/v3c-$host" ]; then break; fi
	host=
done
[ -n "$host" ] || { echo "no stable Virgil compiler runs on this machine" >&2; exit 1; }
echo "Compiling Aeneas for $host..."
V3C=$SRC/bin/stable/$host/Aeneas "bin/v3c-$host" -heap-size=1500m -output="$HOST_OUT" $SOURCES

# Stage 2: native compiler -> Wasm, with a big heap and no garbage collector.
# Each run in the page gets a fresh instance, so memory is reclaimed between runs, and pages
# that are never touched cost nothing. A program that uses up the heap traps in the allocator.
# See "Why there is no garbage collector" in README.md before adding -rt.gc here.
RT=$(echo rt/wasm-wasi1/*.v3 rt/wasm-wasi1-common/*.v3 rt/native/NativeFileStream.v3)
echo "Compiling Aeneas for wasm..."
"$HOST_OUT/Aeneas" -target=wasm -entry-export=_start -heap-size=1000m \
	-rt.files="$RT" -output="$OUT" $SOURCES

echo "$COMMIT" > "$OUT/virgil-commit"
ls -l "$OUT/Aeneas.wasm"
