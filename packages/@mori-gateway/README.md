# @mori/gateway

`Gateway.serve` gives a browser one origin for every host on this machine. It serves a built web client at `/`, lists hosts at `/api/hosts`, and forwards each host's protocol API at `/api/hosts/<id>/marimo/<path>` with that host's bearer token. The browser holds a session token for its tab and never sees a host token.

```ts
import { Effect } from "effect";
import * as Gateway from "@mori/gateway/Gateway";

const program = Effect.gen(function* () {
  const gateway = yield* Gateway.serve({ web: "apps/@mori-web/dist", port: 2780 });
  console.log(gateway.open); // http://127.0.0.1:2780/#key=…
  yield* Effect.never;
}).pipe(Effect.scoped);
```

`mori web` runs this with `@mori/web` as the web client.

## Hosts

The gateway lists three kinds of host, in this order:

| `source`  | Where it comes from                                                                                                                                    |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `managed` | `options.hosts`: hosts the calling program started, with the id, name, and token it chose and an optional engine                                       |
| `local`   | Discovery records under `<marimo-state-dir>/hosts-v1/`, such as `marimo edit` or `mori serve` in another terminal. Rescanned on every `GET /api/hosts` |
| `manual`  | `POST /api/hosts` with `{ url, token, name? }`                                                                                                         |

A discovered record named `marimo` has the engine `python`. A record named `mori-<engine>` has the engine `<engine>`. Other discovery names carry the generic host mark. A discovered host whose URL matches a managed host is listed once, as managed.

## HTTP API

| Route                                                     | Behavior                                                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/session`                                       | Takes `Authorization: Bearer <launchKey>` and answers `{ token }`, the session token. The launch link carries the key as `#key=<launchKey>`                                                                                                                                                                                                                                                                   |
| `GET /api/session`                                        | `200` with a valid session, `401 { code: "session-required" }` without                                                                                                                                                                                                                                                                                                                                        |
| `GET /api/hosts`                                          | Host summaries: `id`, `name`, `url`, `source`, `engine`, `description`, `pid`                                                                                                                                                                                                                                                                                                                                 |
| `GET /api/notebook-links`                                 | With `host` and `notebook`, returns the current target and a source locator when eligible. With `source`, resolves a saved locator to `{ host, notebook, source }`.                                                                                                                                                                                                                                           |
| `POST /api/hosts`                                         | Reads the host catalog with the supplied token and registers it on success with `201`. A refused or incomplete catalog returns `502 { code: "host-catalog-unavailable" }`. A request to a public address, or from a page on a public origin, gets `403 { code: "registration-local-only" }`                                                                                                                   |
| `GET`, `PUT /api/hosts/<id>/layouts/canvas?notebook=<id>` | Reads or replaces the canvas of a notebook whose host keeps no mori app config. See [Canvas files](#canvas-files)                                                                                                                                                                                                                                                                                             |
| `GET /api/hosts/<id>/catalog`                             | The projects and notebooks the host lists, with their runtimes and attachments, as `Catalog` of `@mori/clients/Catalog`. A host that is away or does not show its catalog within 4 seconds answers `503 { code: "host-catalog-unavailable" }` or the refusal its other routes answer. An unchanged catalog answers `304` to a browser that holds it                                                           |
| `POST /api/hosts/<id>/render`                             | Served when `Gateway.serve` gets a `render` function, as `mori web` and `mori demo` pass one from `@mori/render`. Renders `{ notebook, cell \| frame \| canvas, width?, theme?, format?, offset? }` with the host's credentials and answers `{ render, data }`: the render's metadata and its bytes in base64. A failed render answers `{ problem, next }`, and a caller that disconnects gives its render up |
| `* /api/hosts/<id>/marimo/<path>`                         | Forwards to `<host url>/<path>` with the host's token. Unknown ids answer `404 { code: "host-unavailable" }`, unreachable hosts `502 { code: "host-unreachable" }`                                                                                                                                                                                                                                            |

`GET /api/session` returns `canRegisterHosts` for the address the request came to and the requesting origin. The launcher offers registration on the loopback page.

Every route except `POST /api/session` requires `Authorization: Bearer <token>` with the session token. The gateway reads no cookies, because browsers share cookies between every port of `127.0.0.1`, so any other local service could receive one. The web app keeps the token in `sessionStorage`, so a reload keeps the tab's session and a new tab needs the launch link again.

The gateway forwards the request headers and response media types derived from `allowlist` in `@mori/protocol/Proxy` (generated from `OpenApi.fromApi(ClientApi)`, including `Accept`, `Content-Type`, `Last-Event-ID`, `Idempotency-Key`, `If-Match`, and `Marimo-Attachment-*`) and drops the rest, the session token included. Event streams without attachment headers announce `Marimo-Attachment-Kind: browser` and the `clientName` option, which defaults to `mori-web`. A client that disconnects closes the upstream stream.

A proxied request body may hold up to 16 MiB, the limit `@mori/core` hosts read, and a larger one answers `413` with a problem. A host answer passes through only when its media type appears in `allowlist.mediaTypes`, and any other answers `502 { code: "host-invalid-response" }`. Value responses retain their `Mori-Capture`, `Mori-Captured-At`, and `Mori-Digest` headers. Every proxied answer carries `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`, so a host's response can't act as a page of the gateway's origin.

The gateway sends a `local` host its token only while the host's record and its process stand, which it checks before every request, also the ones a stream sends to connect again. `@mori/core/LocalHosts` does this for the gateway, `mori` commands, agents and granted links alike, and shows no caller a token. When two records claim one URL, neither host receives a token and the gateway answers `409 { code: "host-ambiguous" }`. When the records do not read, requests for a `local` host and `GET /api/hosts` answer `503 { code: "discovery-failed" }`. A host that stops in the moment between the check and the connection can still lose its token to the next program at its port, because the host protocol gives a host no way to prove itself first.

When the gateway fails on its own, it answers `500` and logs the error with the request's `method` and `path`.

## Compression

The gateway sends Brotli or gzip, whichever the request accepts. A web build carries compressed copies of its files, `app.js.br` and `app.js.gz` beside `app.js`, and the gateway sends the copy as it is. Files under `assets/` have their content's hash in their names, so browsers keep them for a year, and every other file has an entity tag that answers `304` until the next build. JSON answers of 1 kB and more are compressed as they are sent. An event stream is compressed too, with a flush after each piece the host sends, so an event reaches the browser at once.

## Canvas files

A host such as `marimo edit` keeps no `mori.canvas` in its documents, so the gateway keeps it in `layouts/<notebook stem>.canvas.json` beside the notebook. `GET` answers `{ canvas, etag, readOnly }`, where a missing file reads as an empty canvas with the etag `none`, and `readOnly` says why the canvas may not change or is null. `PUT` sends `{ base, canvas }` and answers the new revision. Of two writes that name the same `base`, one lands, whether they come from two browsers or from `mori agent` in another process, which uses the same [`LayoutFile`](../@mori-core/src/LayoutFile.ts).

| Status | `code`                                      | Meaning                                                                    |
| ------ | ------------------------------------------- | -------------------------------------------------------------------------- |
| `400`  | `layout-invalid`                            | The body is not `{ base, canvas }` with a valid canvas                     |
| `403`  | `layout-read-only`                          | The notebook does not permit `notebook.edit`, so a `PUT` changes nothing   |
| `403`  | `layout-not-shared`                         | The host is `manual`, so its paths may name another machine's disk         |
| `404`  | `layout-unavailable`                        | The notebook has no file yet                                               |
| `404`  | `notebook-unavailable`, `host-unavailable`  | No such notebook or host                                                   |
| `409`  | `layout-in-notebook`                        | The notebook permits `mori.notebook.configure` and keeps its canvas itself |
| `412`  | `layout-stale`                              | The file changed since `base`. Read it again and apply the change to that  |
| `422`  | `layout-unreadable`                         | The file holds no canvas this version reads. No write replaces it          |
| `500`  | `layout-unwritable`                         | The file system refused the write                                          |
| `503`  | `host-catalog-unavailable`, `host-indexing` | The host did not show its notebooks yet. Try again                         |

A source locator identifies a discovery name and exact API URL, a canonical project directory, and the lineage of a regular file at its project-relative path. The gateway issues it for a uniquely indexed catalog entry whose directory and file it can read. On resolution it checks a fresh discovery scan and catalog snapshot.

A file's identity is its device, inode, and birth time. A save installs a new file at the path, so `mori serve` records the save lineage for JavaScript, SQL scratch, and Compose notebooks. Before the save exchanges its prepared file with the file at the path, the host writes a receipt under `<marimo-state-dir>/notebook-sources-v1/` that links the prepared file to the identity the locator was issued for. A save that keeps its file removes the receipt of the file it replaced, and a save that yields to another program's write removes its own. The gateway resolves the file at the catalog path through its receipt and accepts it when the result matches the locator. Receipts count only in a directory and file private to the current user, and only when the host and gateway share the state directory.

The path names a file at every instant of a save. When a save replaces the file while the gateway reads its identity, the gateway reads it again, and it answers `503 notebook-link-changing`, which the browser retries, only when saves kept replacing the file through twenty reads.

The gateway reads lineage from receipts alone. A save response carries no file identity, and another process can replace the file between the save and the next lookup. A host that publishes the standard catalog alone, such as `marimo edit`, keeps its locators across a restart while the same file stays at the path, and needs a fresh locator after a save that replaces the file.

While no host runs at the locator's endpoint, the answer is `404 notebook-link-host-unavailable`, and a page can ask again until the host is back. A missing file or a replacement outside the recorded save lineage returns `404 notebook-link-unavailable`. This includes a byte-identical copy, such as an editor's atomic write of unchanged text. The locator names a file, and a copy carries no receipt from the host. Open the current notebook from **All hosts** to get a fresh locator. Competing discovery records at the same endpoint or multiple catalog entries for the file return `409 notebook-link-ambiguous`. A resolved locator gives the browser the current connection and notebook IDs. Notebook operations use those IDs and the existing gateway session.

## Origins

The gateway listens on `127.0.0.1` and answers only requests whose `Host` names its loopback origin, `localhost` on the same port, or one of `publicOrigins`. Pass a public origin when a reverse proxy such as `tailscale serve` forwards to the gateway:

```ts
Gateway.serve({
  web: "apps/@mori-web/dist",
  port: 2780,
  publicOrigins: ["https://mori.example.ts.net:2780"],
});
```

`Served.links` then holds a launch link for each public origin. API requests from another site are refused, and every request that changes state must carry an `Origin` header naming one of these origins.

## What a launch link grants

The launch key is the gateway's only credential, and every tab that trades it gets the same session. The gateway forwards that session's requests with each host's full token, so whoever holds the link can read, edit, save, create, and delete notebooks on every listed host, and run their code. JavaScript and Python cells run with the privileges of the user that started their host, so a launch link carries that user's access to the machine. Give the link only to someone you would give a shell on it.

A page on a public origin uses the hosts the gateway lists and cannot register new ones, since a registration makes the gateway connect from this machine to any URL. The operator adds hosts from the loopback launch link. The gateway has no separate user accounts or per-host permissions, so a deployment shared between people needs an authenticating proxy in front of it that admits only people trusted with all of its hosts.
