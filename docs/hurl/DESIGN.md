# HTTP notebooks

This document is the design of `@mori/hurl`, the host that serves HTTP requests as reactive notebooks, and of what it adds to the rest of mori: manual cells, the `mori.http` output metadata, and the `%%hurl` engine of composite notebooks. It describes the mori workspace of 2026-12-06, Hurl 8.1, and the marimo revision mori vendors, `748136961`.

## Summary

[Hurl](https://hurl.dev) is a command line HTTP client from Orange, released under the Apache License 2.0, that runs requests written in a plain text format and checks their responses. A Hurl notebook is a `.hurl` file whose entries are grouped into cells by `# @cell` comment lines. Captures define names, templates read them, and mori runs the graph:

```hurl
# @cell releases
GET {{github}}/repos/marimo-team/marimo/releases?per_page=8
HTTP 200
[Captures]
latest: jsonpath "$[0].tag_name"

# @cell publish
POST {{js_api}}/notebooks
Authorization: Bearer {{js_token}}
Idempotency-Key: {{newUuid}}
{"project_id": "js", "path": "release-{{latest}}.js"}
HTTP 201
```

`publish` reads `latest`, so `releases` is its parent. `releases` is a GET, so it reruns when what it reads changes. `publish` is a POST, so it runs only when someone runs it.

## Decisions

| Question                        | Decision                                                                                                                     |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| The request language            | Hurl's own format and binaries. mori writes no HTTP parser or client.                                                        |
| The cell format                 | `# @cell name {settings}` comment markers, as `-- @cell` in Lua and `// @cell` in JavaScript, so stock `hurl` runs the file. |
| Analysis                        | `hurlfmt --out json` per cell for entries, captures, and options, and a scan of template names `hurlfmt` confirms.           |
| Execution                       | One `hurl --report-json` process per cell with the values it reads, sharing the runtime's cookie jar.                        |
| Requests that change the server | Manual cells, reported in `mori.syntax`, which run only when a run names them.                                               |
| What a response says of its age | `mori.http` metadata in the output, a host extension beside the core's freshness.                                            |
| Secrets                         | Host-provided values in a private file, replaced by `***` in everything mori keeps.                                          |
| What a cell may reach           | Any `http` or `https` URL by default, or an `allow` list matched by scheme, host, port, and path segments.                   |
| Installing Hurl                 | Hurl 8.1.0, pinned in the root `package.json`, on `PATH`: Homebrew on a Mac, the release archive by checksum in CI.          |

## Cells

A cell is the text between two markers, and holds one or more Hurl entries, Markdown comments, or a composite import or export form. Running a cell writes its text to a file of its own and runs `hurl` on it, so errors and assert lines point into the cell and the cell's own captures are local to it. Cells run in mori's order rather than the file's: mori owns scheduling, and Hurl's `--from-entry` and `--to-entry` are left to people who run the file themselves.

`hurlfmt`'s JSON writes a template the way the source spells it, except a bare placeholder in an assert, which it writes as the name alone, and it leaves comments out. The template names come from the cell's lines outside comment lines, where every `{{` opens a template, because Hurl has no escape for one, and a name counts as read only where a value `hurlfmt` kept spells its template or an assert's value is the name alone. A comment can end any line, as in `GET {{github}}/repos/marimo-team/marimo # see {{other}}`, so the scan alone would read `other`. The method of each request, and whether a GraphQL body is a mutation, come from the same lines, because `mori.syntax` describes a cell synchronously from its code. A GraphQL mutation counts wherever the word `mutation` stands outside comments, strings, and brackets, and only a POST may send a GraphQL query without being manual. The runtime also reads the methods and GraphQL bodies of `hurlfmt`'s entries, and holds a cell back when either reading finds a change.

Each value passes to Hurl through `--variables-file`, quoted when it is a string so Hurl keeps it as text. A list or an object passes as its JSON text, which a template writes as a string: Hurl infers no list or object type from a variable, so such a value cannot be spliced into a JSON body unquoted.

## Manual cells

The marimo protocol leaves the choice of dependents to the runtime: "the runtime's execution settings determine which dependent cells run too", and a dependent left out keeps an execution that becomes outdated. A host may therefore decline to run a cell as a dependent without changing any record's meaning. `mori.syntax` gains `manual`, a property of a cell's code like its language, so every mori client learns it with the document revision it describes.

- The Hurl backend and the composite planner never add a manual cell as a dependent or as a stale ancestor. A manual cell needs a run when its result is not current, or the run reruns one of its ancestors. A dependent whose manual ancestor needs a run stays out of the run and keeps its result, as the protocol lets a runtime leave dependents out. A requested cell that needs one completes `skipped` with the reason `manual`, which the protocol allows because the skip reason is an open string, and names the ancestor in `related`. Such a skip replaces the cell's result, as every outcome other than `superseded` does.
- Run stale in the web app, `runtime_run` without cells, the auditor, and a link preparing its source leave manual cells out, and with them every cell a manual cell holds: a cell whose parent needs a run, or failed, and is manual or held itself. `Freshness.held` in `@mori/clients` is the one rule they share, so Run stale never counts a cell that a run can only skip, and the notebook view and `notebook_read` name the manual cell a held cell waits for.
- A person or an agent runs a manual cell by naming it. A control that edits a cell, such as a source parameter's `+`, never runs a manual one, and neither does the hint's nudge, `notebook_edit` with `run: true`, or a binding commit's rerun of the cells downstream. `runtime_run` and `runtime_execute` carry WebMCP's `consequentialHint`, and the web page asks the person before an agent's run that names a manual cell or a cell it does not know, and before scratch code that may change something outside the notebook. Without the notebook loaded, the page declines.
- Freshness stays as the core defines it. A manual cell whose inputs changed reads `outdated` until someone runs it, and its readers stay outdated with it.

A login is a POST, so a notebook's first run asks for it explicitly, and a restart, which starts a new cookie jar, asks again. A per-cell override that marks a POST as safe to repeat is an open idea below.

## Response age and revalidation

The core's freshness answers whether a result is current for the notebook's code and inputs. An HTTP result has a second question: whether the server's copy may have changed since it arrived. The two must stay separate, because folding the second into the first would make results go stale on a timer, which no client of the core expects, and would make Run stale send requests that nothing in the notebook changed.

The answer rides in the output record as `mori.http` metadata: the exchange's status and timings, the `ETag` and `Last-Modified` validators, and `expires_at`, computed from `Cache-Control` and `Expires` after RFC 9111. A client compares `expires_at` with its clock and shows "fresh until" or "may have changed since" beside the output. It is a host API extension rather than a protocol feature, because it adds no record and no operation: it is descriptive metadata in an output that only mori's web app and agent toolkit read, and stock marimo clients draw the output and skip it. [Spec](../../packages/@mori-protocol/extensions/http/spec.md)

Revalidation is a rerun. A cell that writes `If-None-Match: {{etag}}` with a validator an earlier cell captured gets `304 Not Modified` while the server's copy is unchanged, and the output reads as revalidated. `github.hurl` in the examples shows the cycle against GitHub, which answers a `304` without counting it against the hourly limit when the request carries a token.

## Secrets and trust

The host receives secrets as `Redacted` values, from `--secret NAME`, which reads the environment variable `NAME`, or from the demo, which passes each of its hosts' tokens and the `GITHUB_TOKEN` in its environment. Hurl reads them through `--secrets-file`, so they never appear on a process's command line, and redacts them from its error messages and its JSON report. The response bodies it saves beside the report are the server's bytes, so mori replaces each secret value with `***` in every string it keeps: captured values, headers, URLs, response bodies, `curl` commands, and errors. Analysis treats a secret's name as provided, so it is never a variable and has no value to read. `Secrets.integration.test.ts` checks the stream, value reads, the notebook file, and an assert that compares the secret.

A cell runs with the host user's network access, as `curl` does, so the default trust model is the one a person has when they run `hurl` on the same file. Hurl itself refuses schemes other than `http` and `https` and reads request body files only inside `--file-root`, which mori sets to the notebook's directory. Processes start with a cleared environment, so `HURL_*` variables and the user's Hurl configuration file never reach a cell.

Two `[Options]` reach past `--file-root`. `output` writes a response to a file of the cell's choosing, even from a GET, and overrides `--no-output`, so mori refuses it in every cell: it reads responses from the report. `cacert`, `cert`, `key`, `netrc`, `netrc-file`, `netrc-optional`, and a `pinnedpubkey` file read any path on the host, so a cell sets them only on a host started with `hostFiles`.

A host that serves notebooks it does not trust, or whose network reaches private services, passes `allow`. mori parses every entry and every request URL with the WHATWG URL parser, after it rendered the URL from the values the cell reads, and a request must match an entry's scheme, host, and port exactly and continue its path past a `/`. A URL passes only when curl reads it the same way: no user name or password, no backslash, white space, or control character, and a host spelled as a name, a dotted IPv4 address, or a bracketed IPv6 address, so `http://allowed@elsewhere/` and `http://0x7f.1/` are refused. A URL that still holds a template mori cannot fill is refused, and so is one that reads a name its own cell sets through `[Options]` variables or an earlier entry's captures, because Hurl binds those after mori checked the URL. With `allow`, a cell may set only the options that keep a request where its URL points, from a list in `policy.ts`, so redirects, `location-trusted`, proxies, `connect-to`, `resolve`, `unix-socket`, and `insecure` are refused.

## Composite integration

`%%hurl` cells run on a private Hurl host inside the composite, as `%%lua` cells run on a private Lua host. The composite writes import forms, `# rows = mori.load("<handle>")`, and export forms, `# mori.export(rows)`, which are Hurl comments, into the notebooks it projects. A list of objects crosses as an Arrow table, so DuckDB and Malloy query it as a relation, and other values cross as JSON. The composite planner reads each cell's `manual` from the engine's description, holds manual cells out of autorun and of stale ancestors, and skips their waiting readers with the reason `manual`. A composite notebook links a `.hurl` notebook's bindings with `%%link hurl:path`, which reads values through `mori.value.read` and never runs a manual cell.

## Installing Hurl

The root `package.json` pins Hurl under `hurl.version`, and a host runs the `hurl` and `hurlfmt` on `PATH`, or in an explicit `binaries` directory. `bun setup` reports the version it finds against the pin and says how to install Hurl. CI downloads the pinned version's `x86_64-unknown-linux-gnu` archive from Hurl's GitHub release, checks it against the SHA-256 the workflow names, which Hurl publishes beside it, and puts its `bin` on `PATH`. The archive links `libxml2.so.2`, which Ubuntu 24.04 ships and 26.04 replaced with `libxml2.so.16`, so the test jobs run on `ubuntu-24.04`. Updating Hurl changes the pin and that checksum together. `mori demo` starts without the Hurl host and says how to install Hurl when none is found.

## Open ideas

- **Conditional requests mori sends itself.** A rerun of a GET whose last response carried validators could send `If-None-Match` and keep the previous body on a 304. The cell's own asserts and captures would then see a 304 with an empty body, so `HTTP 200` and `jsonpath` asserts would fail. Doing this well means evaluating asserts against the cached response, which Hurl does not offer.
- **A per-cell rerun override.** A login is a POST that people repeat freely. A marker setting such as `# @cell login {"rerun":"auto"}` would need a home outside the protocol's fixed cell config, such as the notebook's app config keyed by cell.
- **A ticking expiry.** The web app computes "may have changed" when it draws an output. A clock subscription would flip the label the moment the lifetime passes.
- **Lists and objects in JSON bodies.** A capture that holds a list reaches a later body as a string. A generated `[Options]` section, or Hurl support for typed variables, would let `{"ids": {{ids}}}` splice it.
- **Redaction of transformed secrets.** Hurl and mori both match secret values exactly. A secret a server returns in another encoding, such as base64, shows. Declaring derived forms, as Hurl's `--secret` documentation suggests, would extend the match.
