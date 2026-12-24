# See README.md. Set VIRGIL_REPO or VIRGIL_REF to choose which Virgil compiler is embedded.
all: dist/index.html

dist/index.html: build/Aeneas.wasm $(wildcard src/*) tools/build.mjs
	node tools/build.mjs

build/Aeneas.wasm: tools/build-compiler.sh
	tools/build-compiler.sh

# Rebuild the compiler, for example after updating the Virgil checkout.
compiler:
	tools/build-compiler.sh

test: build/Aeneas.wasm
	node tools/test.mjs

clean:
	rm -rf build dist

.PHONY: all compiler test clean
