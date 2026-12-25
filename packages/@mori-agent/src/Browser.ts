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
 *   Layer.provide(Gateway.layerBrowser()),
 * );
 * ```
 *
 * @module
 */
import * as Session from "@mori/clients/Session";
import * as Gateway from "@mori/view/Gateway";
import * as Layout from "@mori/view/Layout";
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

const decodeRefusal = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ error: Schema.String })),
);

/** The reason a refusal of the gateway gives, or nothing for another body. */
const reasonIn = (text: string) =>
  Option.match(decodeRefusal(text), { onNone: () => "", onSome: ({ error }) => error });

/** The failure of a look that did not get the gateway's hosts. */
const unlisted = (detail: string) =>
  Failure.local(
    "Could not look for hosts",
    detail.trim(),
    "Call catalog again. If it keeps failing, ask the person to reload the page or open the launch link again.",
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
          Effect.mapError((error) => unlisted(error.message)),
          Effect.flatMap(({ status, text }) => {
            if (status !== 200) {
              return Effect.fail(
                unlisted(`The gateway answered ${status}. ${reasonIn(text)}`),
              );
            }
            return Option.match(decodeHosts(text), {
              onNone: () =>
                Effect.fail(unlisted("The gateway's answer is not a list of hosts.")),
              onSome: (listed) => Effect.succeed(listed),
            });
          }),
          Effect.map((listed) =>
            listed.map((summary): Hosts.Found => ({
              id: summary.id,
              name: summary.name,
              url: summary.url,
              process: summary.id,
              fetch: send,
              sharesDisk: false,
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

/** The codes of a notebook that keeps its canvas nowhere the gateway reaches. */
const nowhere = new Set(["layout-unavailable", "layout-not-shared"]);

const layoutFailure = (title: string, { message }: Layout.LayoutFailed) =>
  Failure.local(title, message, "Call notebook_read, then try again.");

const targetOf = (opened: Hosts.Watched) => ({
  host: opened.host.id,
  notebook: opened.record.id,
});

/** Why an edit did not land, and whether reading the file again could let it. */
interface Refusal {
  readonly stale: boolean;
  readonly failure: Failure.Failure;
}

/** How often an edit reads again after another writer changed the file first. */
const attempts = 5;

/** Layout files the gateway keeps beside the notebooks of the hosts it reaches. */
export const layouts = Layer.effect(
  Layouts.Service,
  Effect.gen(function* () {
    const gateway = yield* Gateway.Service;
    return Layouts.Service.of({
      read: (opened) =>
        Layout.read(gateway, targetOf(opened)).pipe(
          Effect.map(({ canvas }) => canvas),
          Effect.catch((error) =>
            nowhere.has(error.code ?? "")
              ? Effect.succeed(null)
              : Effect.fail(layoutFailure("The canvas could not be read", error)),
          ),
        ),
      edit: (opened, change) =>
        Effect.gen(function* () {
          const target = targetOf(opened);
          const { canvas, etag } = yield* Layout.read(gateway, target).pipe(
            Effect.mapError((error): Refusal => ({
              stale: false,
              failure: nowhere.has(error.code ?? "")
                ? Layouts.nowhere(opened, error.message)
                : layoutFailure("The canvas could not be read", error),
            })),
          );
          const changed = yield* Effect.mapError(
            Effect.fromResult(change(canvas)),
            (failure): Refusal => ({ stale: false, failure }),
          );
          const written = yield* Layout.write(gateway, target, {
            base: etag,
            canvas: changed,
          }).pipe(
            Effect.mapError((error): Refusal => ({
              stale: error.status === 412,
              // Without a readable answer, the gateway may have written the file.
              failure:
                error.code === null
                  ? Failure.unknown(error)
                  : layoutFailure("The canvas was not saved", error),
            })),
          );
          return {
            canvas: written.canvas,
            stored: `the layout file of ${opened.record.path}`,
          };
        }).pipe(
          Effect.retry({ times: attempts - 1, while: ({ stale }) => stale }),
          Effect.mapError(({ failure }) => failure),
        ),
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
          // The person at this page sees the picture's times in the page's zone.
          body: JSON.stringify({
            zone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
            ...request,
          }),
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
