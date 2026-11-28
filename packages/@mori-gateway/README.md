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
| `managed` | `options.hosts`: hosts the calling program started, with the id, name, engine, and token it chose                                                      |
| `local`   | Discovery records under `<marimo-state-dir>/hosts-v1/`, such as `marimo edit` or `mori serve` in another terminal. Rescanned on every `GET /api/hosts` |
| `manual`  | `POST /api/hosts` with `{ url, token, name? }`                                                                                                         |

A discovered record named `marimo` has the engine `python`. A record named `mori-<engine>` has the engine `<engine>`. A discovered host whose URL matches a managed host is listed once, as managed.

## HTTP API

| Route                             | Behavior                                                                                                                                                                                                                                            |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /api/session`               | Takes `Authorization: Bearer <launchKey>` and answers `{ token }`, the session token. The launch link carries the key as `#key=<launchKey>`                                                                                                         |
| `GET /api/session`                | `200` with a valid session, `401 { code: "session-required" }` without                                                                                                                                                                              |
| `GET /api/hosts`                  | Host summaries: `id`, `name`, `url`, `source`, `engine`, `description`, `pid`                                                                                                                                                                       |
| `POST /api/hosts`                 | Reads the host catalog with the supplied token and registers it on success with `201`. A refused or incomplete catalog returns `502 { code: "host-catalog-unavailable" }`. A page on a public origin gets `403 { code: "registration-local-only" }` |
| `* /api/hosts/<id>/marimo/<path>` | Forwards to `<host url>/<path>` with the host's token. Unknown ids answer `404 { code: "host-unavailable" }`, unreachable hosts `502 { code: "host-unreachable" }`                                                                                  |

Every route except `POST /api/session` requires `Authorization: Bearer <token>` with the session token. The gateway reads no cookies, because browsers share cookies between every port of `127.0.0.1`, so any other local service could receive one. The web app keeps the token in `sessionStorage`, so a reload keeps the tab's session and a new tab needs the launch link again.

The gateway forwards the request headers a host reads (`Accept`, `Content-Type`, `Last-Event-ID`, `Idempotency-Key`, `If-Match`, and `Marimo-Attachment-*`) and drops the rest, the session token included. Event streams without attachment headers announce `Marimo-Attachment-Kind: browser` and the `clientName` option, which defaults to `mori-web`. A client that disconnects closes the upstream stream.

A proxied request body may hold up to 16 MiB, the limit `@mori/core` hosts read, and a larger one answers `413` with a problem. A host answer passes through only with a media type of the host protocol, `application/json`, `application/problem+json`, `application/vnd.apache.arrow.stream`, or `text/event-stream`, and any other answers `502 { code: "host-invalid-response" }`. Value responses retain their `Mori-Capture`, `Mori-Captured-At`, and `Mori-Digest` headers. Every proxied answer carries `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`, so a host's response can't act as a page of the gateway's origin.

A discovered host is checked again before each request: the gateway rescans the discovery records when its last scan is more than a second old and forwards only while the record with the same URL, process id, and start time still names a running process.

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
