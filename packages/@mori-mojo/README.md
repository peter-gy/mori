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
- A `mori.live` or `mori.load` call with arguments it cannot take produces an `invalid-call` diagnostic on `cell.error`, placed on the call.
- Unclosed strings, backticks, or brackets produce a `syntax-error` diagnostic on `cell.error` while recovering column-0 declarations that follow.

`Reader.describe` returns `mori.syntax` metadata with language `mojo` and extracts top-level scalar literal `var` assignments as editable source parameters.

## Values

`var rows = mori.load("<handle>")` declares `rows` with a type that holds the staged value, and the cells that read it compile against that type. A list of records becomes a `List` of structs with one field per key:

| Value            | Mojo type                                                  |
| ---------------- | ---------------------------------------------------------- |
| number           | `Float64`                                                  |
| text, `true`     | `String`, `Bool`                                           |
| `null` or no key | `Optional[T]` for the values that share its place          |
| list             | `List[T]`                                                  |
| object           | a struct, whose keys become names such as `row.unit_price` |

A cell can name the type instead, as in `mori.load[List[Trade]]("<handle>")`. `Trade` can be any struct made of numbers, `Bool`, `String`, `Optional[T]`, `List[T]`, `Dict[String, T]`, and other such structs, also one imported from a workspace module. It needs no constructor, and an import fails with the path of the first value that does not fit, such as `trades[1].qty is 1.5, which Int cannot hold`.

A client reads a `List` of structs as an Arrow table and other values as JSON. `Int64` and `UInt64` columns keep every digit in Arrow. A JSON read of an integer that a JSON number cannot hold exactly is refused.

In a [composite document](../@mori-compose/README.md) a `%%mojo` cell reads what other engines define under its name, with the types in the table:

```text
%%mojo
var total = 0.0
for sale in sales:
    total += terms.price * sale.units.or_else(0)
```

Here `sales` is a `%%sql` table whose `units` column has missing values, and `terms` is a `%%js` object. When a value arrives with another type, the cells that read it compile again. A table without rows arrives as an empty `List[Float64]`, so a cell can take its length, and a cell that reads one of its columns does not compile until rows arrive.
