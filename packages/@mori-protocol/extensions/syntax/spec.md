# Cell syntax

A host publishes `mori.syntax` on the notebook stream to tell clients how to read and edit each cell: the engine that runs it, the language to edit and highlight it in, the literals a client may rewrite in place, the span of SQL the cell evaluates, and whether the cell is manual. Each host's own parser produces the record, so a client edits a Lua literal, a JavaScript literal, and a Python literal through the same rules.

```json
{
  "notebook_id": "n1",
  "document_etag": "d7",
  "engine": null,
  "language": "python",
  "cells": {
    "growth": {
      "etag": "c3",
      "engine": "python",
      "language": "python",
      "parameters": [
        {
          "name": "growth",
          "range": {
            "start": { "line": 0, "character": 9 },
            "end": { "line": 0, "character": 13 }
          },
          "literal": { "kind": "number", "value": 0.08, "integer": false }
        }
      ],
      "sql": null,
      "manual": false
    },
    "orders": {
      "etag": "c4",
      "engine": "python",
      "language": "python",
      "parameters": [],
      "sql": {
        "range": {
          "start": { "line": 1, "character": 7 },
          "end": { "line": 3, "character": 4 }
        },
        "quoted": { "quote": "\"\"\"", "escapes": true, "braces": true }
      },
      "manual": false
    }
  }
}
```

Capitalized MUST, MUST NOT, SHOULD, and MAY follow [RFC 2119](https://www.rfc-editor.org/rfc/rfc2119). The [Effect module](../../src/extensions/syntax.ts) defines the schema and the rewrite and decoding rules, and the [stream example](fixtures/notebook-events.sse) shows the record as the notebook stream carries it.

## Record

| Field           | Meaning                                                                                                                   |
| --------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `document_etag` | The document revision the record describes.                                                                               |
| `engine`        | The kind of the one engine that runs every cell, or null when each cell names its own, as in a composite document.        |
| `language`      | The language of a cell the record does not describe, such as a client's new cell, and of the code `runtime.execute` runs. |
| `cells`         | Each described cell by id.                                                                                                |

Each cell entry carries the cell `etag` it describes, and a client MUST apply an entry only while the cell's current etag matches it. A cell without a matching entry reads as code in the record's `language` with no parameters, and as SQL throughout when that language is `sql`.

An engine is named by its kind, such as `sql`, `js`, or `python`. A cell's `engine` is the one the cell belongs to, and it stays the same when this host cannot start that engine, which the cell's `analysis` reports. `md` and `link` name the Markdown and link cells a composite host evaluates itself. The host MUST set `engine` to null for a cell that names no engine it knows, so nothing can run it, and MUST give each cell the record's `engine` when that is not null.

A client MUST take a cell's engine from the record, and MUST NOT work it out from the cell's code, its language, or the document's name. When the record's `engine` is null, a client that writes a new cell names the cell's engine in its first line, as [`Marker`](../../src/Marker.ts) does. A cell without a matching entry belongs to the record's `engine`, and to an unknown one when that is null.

Languages are [LSP language identifiers](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.17/specification/#textDocumentItem), such as `python`, `sql`, `javascript`, `lua`, `markdown`, and `plaintext`. A client that has no grammar for a language shows the code as plain text.

Ranges use the protocol's `Range`: zero-based lines and UTF-16 characters within the cell's code, with an exclusive end.

## Lifetime

A record describes one document revision and lives until the next one replaces it. A host MUST publish a revision's record in full inside the change group that ends with that revision's `document`, in any order among the group's cells, and MUST include the current record in every snapshot.

A client SHOULD expose the record together with the cells and the document it describes, at the `document` that ends the group, so a parameter control stays on screen through an edit. A client whose subscription leaves out `document` exposes each record as it arrives. A `reset` discards the record with the rest of the notebook's records.

A host that publishes no record says nothing about engines, so a client reports none, and leaves clients to read cells by the marimo convention: every cell is Python, a cell whose every statement assigns a literal to a name declares those literals, and a `mo.sql` call on a string literal embeds SQL. [`MarimoSyntax`](../../../@mori-clients/src/MarimoSyntax.ts) implements that convention.

## Parameters

A parameter is a literal the source sets, such as `growth = 0.08` or `local floor = 160`. `name` is the name the literal initializes and `range` covers the literal, quotes included. A client rewrites a parameter by replacing that range with a new literal of the same kind, which it MUST spell as the table says, and submits the edited code through `notebook.edit`.

| Kind      | Value           | The client writes                                                                                                                                                                  |
| --------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `number`  | A finite number | The decimal JSON spelling. A whole value keeps the literal's form: an `integer` literal takes a safe integer as written, and a fractional literal adds `.0`, so `1` becomes `1.0`. |
| `boolean` | A boolean       | `spelling[1]` for true and `spelling[0]` for false, such as `["False", "True"]`.                                                                                                   |
| `text`    | A string        | The string between `quote` characters, with backslash escapes for backslash, the quote, line feed, carriage return, and tab.                                                       |

A host declares only literals whose language accepts these spellings. A runtime binding is the live counterpart of a parameter: committing a binding changes the running engine and leaves the source as it is. The [bindings spec](../bindings/spec.md) defines it.

## Embedded SQL

`sql` is the span of the SQL the cell evaluates, or null. When `quoted` is null the span holds SQL as written. Otherwise the SQL is the content of a string literal closed by `quote`:

- With `escapes`, a backslash followed by a backslash, a quote character, `n`, `r`, or `t` stands for that character.
- With `braces`, `{{` and `}}` stand for one brace each, as in a Python f-string.

A client MUST decode a selection inside the span by these rules before running it as SQL, and MUST encode inserted text the reverse way. While a draft keeps the code before and after the span, the span is the code between them.

## Manual cells

`manual` is true for a cell that runs only when a run names it, because running it changes something outside the notebook. An HTTP cell that sends a POST, PUT, PATCH, or DELETE request, or a GraphQL mutation, is manual, while one that sends a GET, or a GraphQL query in a POST, is not.

A host MUST NOT run a manual cell as a dependent of a cell it runs, nor as an ancestor that a requested cell needs. A manual cell needs a run when its result is not current or the run reruns one of its ancestors. A dependent whose manual ancestor needs a run stays out of the run and keeps its result, and a requested cell whose manual ancestor needs a run completes `skipped` with the reason `manual`, and names that ancestor in `related`.

A client that runs a notebook's stale cells, as Run stale and `notebook_run` without cells do, MUST leave out manual cells and every cell one holds: a cell whose parent needs a run, failed, or was skipped, and is manual or held itself. [`Stale.read`](../../../@mori-clients/src/Stale.ts) in `@mori/clients` implements that rule. A control that edits a cell, such as a parameter control, never runs a manual cell after the edit, and a person or an agent runs one by naming it. Freshness stays as the core defines it: a manual cell whose inputs changed reads outdated until someone runs it.

The [conformance tests](conformance/test_syntax.py) hold a host to these requirements. The [rewrite tests](../../tests/Syntax.test.ts) and the [snapshot tests](../../../@mori-view/tests/Snapshot.test.ts) cover what a client does.

## Reversible cells

`reversible` is true for a cell whose run can be taken back: it is quick, it can be stopped at any moment, and it changes nothing outside the notebook. A client MAY send the code of such a cell to [`mori.cell.try`](../cells/spec.md) while someone types it. The host leaves the field out for every other cell.
