/**
 * The agent's services in a page that a `@mori/gateway` serves, which an agent in the
 * browser works through over WebMCP.
 *
 * Every request goes through the gateway with the tab's session, so the page reaches
 * the hosts the gateway lists and never holds a host token. {@link hosts} lists them
 * from `/api/hosts` and opens their streams through `/api/hosts/<id>/marimo` as an
 * `agent` attachment. {@link renders} calls the gateway's render endpoint and
 * {@link layouts} its layout files. {@link files} hands a written file to the person
 * as a download.
 *
 * @example
 * ```ts
 * import { Layer } from "effect";
 * import * as Browser from "@mori/agent/Browser";
 * import * as Handlers from "@mori/agent/Handlers";
 * import * as Gateway from "@mori/view/Gateway";
 *
 * const tools = Handlers.layer.pipe(
 *   Layer.provideMerge(Browser.layer({ name: "Browser agent" })),
 *   Layer.provide(Gateway.layerBrowser),
 * );
 * ```
 *
 * @module
 */
import * as Session from "@mori/clients/Session";
import * as Gateway from "@mori/view/Gateway";
import * as Canvas from "@mori/protocol/Canvas";
import { Effect, Layer, Option, Predicate, Schema } from "effect";
import * as Failure from "./Failure.ts";
import * as Files from "./Files.ts";
import * as Hosts from "./Hosts.ts";
import * as Layouts from "./Layouts.ts";
import * as Reads from "./Reads.ts";
import * as Renders from "./Renders.ts";

const decodeHosts = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Gateway.HostSummary)),
);

/** Sends `path` to the gateway with the tab's session and reads the answer as text. */
const exchange = (gateway: Gateway.Interface, path: string, init?: RequestInit) =>
  Effect.flatMap(gateway.request(path, init), (response) =>
    Effect.promise(() =>
      response.text().then((text) => ({ status: response.status, text })),
    ),
  );

/** The hosts the gateway that serves the page lists. */
export const hosts = (options: Hosts.Options) =>
  Layer.effect(
    Hosts.Service,
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      // Streams go through the gateway with the tab's session, and a client that
      // closes its stream aborts the request it is waiting on.
      const send: typeof globalThis.fetch = (input, init) =>
        Effect.runPromise(
          gateway.request(Predicate.isString(input) ? input : input.toString(), init),
          { signal: init?.signal ?? undefined },
        );
      return yield* Hosts.make(
        { ...options, follow: false },
        exchange(gateway, "/api/hosts").pipe(
          Effect.map(({ status, text }) =>
            status === 200 ? Option.getOrElse(decodeHosts(text), () => []) : [],
          ),
          Effect.orElseSucceed(() => []),
          Effect.map((listed) =>
            listed.map((summary): Hosts.Found => ({
              id: summary.id,
              name: summary.name,
              url: summary.url,
              token: "",
              connect: (attachment) =>
                Session.connect({
                  url: new URL(
                    `/api/hosts/${encodeURIComponent(summary.id)}/marimo`,
                    gateway.origin,
                  ),
                  attachment,
                  fetch: send,
                }),
            })),
          ),
        ),
      );
    }),
  );

/** Hands written files to the person as downloads. */
export const files = Layer.succeed(
  Files.Service,
  Files.Service.of({
    read: () =>
      Effect.fail(
        Failure.local(
          "The page reads no files by path",
          "An agent in the browser reaches only what the page shows.",
          "Ask the person to import the file with the page's Import data action.",
        ),
      ),
    write: (path, bytes) =>
      Effect.sync(() => {
        const name = Files.basename(path);
        const url = URL.createObjectURL(new Blob([bytes.slice().buffer]));
        const link = document.createElement("a");
        link.href = url;
        link.download = name;
        link.click();
        URL.revokeObjectURL(url);
        return `a download named ${name}`;
      }),
  }),
);

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const Layout = Schema.Struct({ canvas: Canvas.Canvas, etag: Schema.String });
const decodeLayout = Schema.decodeUnknownOption(Schema.fromJsonString(Layout));

const layoutPath = (opened: Hosts.Opened) =>
  `/api/hosts/${encodeURIComponent(opened.host.id)}/layouts/canvas?notebook=${encodeURIComponent(opened.record.id)}`;

/** Layout files the gateway keeps beside the notebooks of the hosts it reaches. */
export const layouts = Layer.effect(
  Layouts.Service,
  Effect.gen(function* () {
    const gateway = yield* Gateway.Service;
    const read = (opened: Hosts.Opened) =>
      exchange(gateway, layoutPath(opened)).pipe(
        Effect.map(({ status, text }) =>
          status === 200 ? Option.getOrNull(decodeLayout(text)) : null,
        ),
        Effect.orElseSucceed(() => null),
      );
    return Layouts.Service.of({
      read: (opened) => Effect.map(read(opened), (layout) => layout?.canvas ?? null),
      edit: (opened, change) =>
        Effect.gen(function* () {
          // A write names the etag it read, so a change made in between is rebased.
          for (let attempt = 0; ; attempt++) {
            const layout = yield* read(opened);
            if (layout === null) {
              return yield* Effect.fail(
                Failure.local(
                  "This notebook keeps no canvas",
                  `Host ${opened.host.id} does not offer mori.notebook.configure, and the notebook has no file to keep a canvas beside.`,
                  "Arrange a notebook that has a path, or one on a mori host.",
                ),
              );
            }
            const canvas = change(layout.canvas);
            const answer = yield* exchange(gateway, layoutPath(opened), {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ base: layout.etag, canvas }),
            }).pipe(Effect.mapError(Failure.unknown));
            if (answer.status === 200) {
              return { canvas, stored: `the layout file of ${opened.record.path}` };
            }
            if (answer.status !== 412 || attempt >= 4) {
              return yield* Effect.fail(
                Failure.local(
                  "The canvas was not saved",
                  `The gateway answered ${answer.status}.`,
                  "Call notebook_read, then try again.",
                ),
              );
            }
          }
        }),
    });
  }),
);

/** Renders through the gateway's render endpoint. */
export const renders = Layer.effect(
  Renders.Service,
  Effect.gen(function* () {
    const gateway = yield* Gateway.Service;
    return Renders.Service.of({
      render: (host, request, attachment) =>
        exchange(gateway, `/api/hosts/${encodeURIComponent(host.id)}/render`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...Renders.announce(attachment),
          },
          body: JSON.stringify(request),
        }).pipe(
          Effect.mapError(Failure.unreachable),
          Effect.flatMap(({ status, text }) => {
            const outcome = Renders.answered(
              status,
              Option.getOrElse(decodeJson(text), () => text),
            );
            return "reply" in outcome
              ? Effect.succeed(outcome.reply)
              : Effect.fail(outcome.failure);
          }),
        ),
    });
  }),
);

/**
 * Hosts, files, layouts, renders, and reads for one page, through the gateway that
 * serves it.
 */
export const layer = (options: Hosts.Options) =>
  Layer.mergeAll(files, layouts, renders, Reads.memory).pipe(
    Layer.provideMerge(hosts(options)),
  );
