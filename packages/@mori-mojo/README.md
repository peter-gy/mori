# @mori/mojo

Declares the Mojo engine for mori, resolves an installed Mojo toolchain, and parses individual Mojo cells into statements, definitions, free reads, live bindings, and import forms. [Host protocol](../../vendor/host-protocol/README.md) · [Serving a document](../@mori-core/README.md)

```ts
import { Effect } from "effect";
import * as Reader from "@mori/mojo/Reader";
import * as Toolchain from "@mori/mojo/Toolchain";

const cell = Reader.read(`
var rate = mori.live(0.5, min=0.2, max=1.0, step=0.05)
var total = rate * 100.0
`);

const toolchain = await Effect.runPromise(Toolchain.resolve());
console.log(cell.defs, toolchain.version.raw);
```

`@mori/mojo` exports the browser-safe `engine` declaration, `@mori/mojo/Toolchain` locates and checks the native Mojo compiler and system C compiler, and `@mori/mojo/Reader` parses Mojo cells synchronously without a running compiler.

## Toolchain

`Toolchain.resolve` locates `mojo` from `MODULAR_MOJO_MAX_DRIVER_PATH`, `MOJO_BIN`, or `PATH`, resolves its Modular SDK root and runtime libraries (`std.mojoc`, `libLLVM`, `libKGENCompilerRTShared`, and `libAsyncRTRuntimeGlobals.so` when present), verifies that a system C compiler (`cc`, or `MODULAR_MOJO_MAX_LINKER_DRIVER`) is on `PATH` for linking, and checks that `mojo --version` is 1.3.0 or newer.

The repository's [pixi.toml](../../pixi.toml) pins Mojo 1.3.0 in the `mojo` environment for `osx-arm64`, `linux-64`, and `linux-aarch64`:

```sh
pixi run -e mojo mojo --version
```

The `default` and `check` environments omit Mojo so checks and hosts that target `osx-64` continue to resolve without a Mojo package.

## Cell reader

`Reader.read` splits one Mojo cell into top-level statements (`import`, `struct`, `trait`, `comptime`, `def`, `var`, `ref`, `live`, `load`, and imperative `stmt`) while tracking indentation blocks, multi-line strings, t-strings, backtick identifiers, and local scopes.

- Public top-level `var`, `def`, `fn`, `struct`, `trait`, `comptime`, and `import` bindings enter `defs`. Names starting with `_` stay private to the cell, and top-level variables transferred with `a^` in their own cell are excluded from `defs` and `varDefs`.
- Multi-line string interiors are recorded in each statement's `rawLines` set so code generation leaves string contents unindented.
- Single-statement `var x = mori.live(...)` and `var rows = mori.load(...)` cells populate `form`, and `mori.live(...)` calls alongside other statements populate `lives` with whether later statements in the same cell read that binding.
- `from ... import *` sets `hasWildcardImport` so the host can link unresolved reads.
- Unclosed strings, backticks, or brackets produce a `syntax-error` diagnostic on `cell.error` while recovering column-0 declarations that follow.

`Reader.describe` returns `mori.syntax` metadata with language `mojo` and extracts top-level scalar literal `var` assignments as editable source parameters.
