/**
 * The canvas of a notebook whose host keeps no mori app config, such as a notebook on
 * `marimo edit`, which the gateway keeps in a layout file beside the notebook.
 *
 * {@link Live} follows the file through the gateway and says what the view may do with
 * what it found, as a {@link State}. {@link Write} replaces the file if it still has the
 * etag the view read, so the Canvas view writes it with the same `CanvasWrites` as an
 * app config. {@link read} and {@link write} are the requests behind both, which an agent
 * in the page sends too.
 *
 * @module
 */
import * as Canvas from "@mori/protocol/Canvas";
import { Duration, Effect, Option, Schema, Stream } from "effect";
import { Command, Query } from "effect/ui";
import * as CanvasWrites from "./CanvasWrites.ts";
import * as Gateway from "./Gateway.ts";
import { OperationFailed, Target } from "./Notebook.ts";

/** The canvas a layout file holds, the etag a write must name, and why it may not change. */
export const Layout = Schema.Struct({
  canvas: Canvas.Canvas,
  etag: Schema.String,
  readOnly: Schema.NullOr(Schema.String),
});
export type Layout = typeof Layout.Type;

/** The gateway did not answer with a layout. */
export class LayoutFailed extends Schema.TaggedError<LayoutFailed>()(
  "@mori/view/LayoutFailed",
  {
    /** The HTTP status, or 0 when the gateway did not answer. */
    status: Schema.Number,
    /** The gateway's code for the refusal, such as `layout-unavailable`. */
    code: Schema.NullOr(Schema.String),
    message: Schema.String,
  },
) {}

/** What a view knows of the notebook's canvas file. */
export const State = Schema.Union([
  /** The notebook keeps its canvas in its app config, which its stream shows. */
  Schema.TaggedStruct("InNotebook", {}),
  /** The notebook has no file to keep a canvas beside, so nothing stores one. */
  Schema.TaggedStruct("Nowhere", { reason: Schema.String }),
  /** The file's canvas, which a view may change unless `layout.readOnly` says why not. */
  Schema.TaggedStruct("File", { layout: Layout }),
  /**
   * The last read failed, so nobody may write over what the file holds now. `last` is
   * the canvas an earlier read found, or null when none succeeded.
   */
  Schema.TaggedStruct("Unread", {
    reason: Schema.String,
    last: Schema.NullOr(Layout),
  }),
]);
export type State = typeof State.Type;

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Layout));

const request = Effect.fnUntraced(function* (
  gateway: Gateway.Interface,
  target: Target,
  init?: RequestInit,
) {
  const path = `/api/hosts/${encodeURIComponent(target.host)}/layouts/canvas?notebook=${encodeURIComponent(target.notebook)}`;
  const response = yield* gateway
    .request(path, init)
    .pipe(
      Effect.mapError(
        ({ message }) => new LayoutFailed({ status: 0, code: null, message }),
      ),
    );

  if (response.status !== 200) {
    const { code, message } = yield* Gateway.reasonOf(
      response,
      `The gateway answered ${response.status}.`,
    );
    return yield* new LayoutFailed({
      status: response.status,
      code: code ?? null,
      message,
    });
  }

  return yield* Effect.tryPromise(() => response.text()).pipe(
    Effect.flatMap(decode),
    Effect.mapError(
      () =>
        new LayoutFailed({
          status: 502,
          code: null,
          message: "The gateway's answer holds no canvas.",
        }),
    ),
  );
});

/** Reads the notebook's canvas file. */
export const read = (
  gateway: Gateway.Interface,
  target: Target,
): Effect.Effect<Layout, LayoutFailed> => request(gateway, target);

/**
 * Replaces the notebook's canvas file while its etag is still `base`. Fails with status
 * 412 when the file changed since.
 */
export const write = (
  gateway: Gateway.Interface,
  target: Target,
  input: { readonly base: string; readonly canvas: Canvas.Canvas },
): Effect.Effect<Layout, LayoutFailed> =>
  request(gateway, target, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });

/** What a failed read means, and whether reading again could change the answer. */
interface Verdict {
  readonly state: State;
  readonly final: boolean;
}

/** The verdict for a view that last saw `last`. */
const verdict = ({ code, message }: LayoutFailed, last: Layout | null): Verdict => {
  switch (code) {
    case "layout-in-notebook":
      return { state: { _tag: "InNotebook" }, final: true };
    case "layout-not-shared":
      return { state: { _tag: "Nowhere", reason: message }, final: true };
    case "layout-unavailable":
      // An untitled notebook gets its file when someone saves it.
      return { state: { _tag: "Nowhere", reason: message }, final: false };
    default:
      return { state: { _tag: "Unread", reason: message, last }, final: false };
  }
};

/** How long after a read the next one starts, which doubles with each failure in a row. */
const pause = (failures: number) =>
  Duration.millis(Math.min(1500 * 2 ** failures, 30_000));

/** One read's place in the poll. */
interface Poll {
  readonly wait: Duration.Duration;
  readonly failures: number;
  readonly last: Layout | null;
}

/** Tells apart the states a view draws differently. A layout is known by its etag. */
const same = (a: State, b: State) => {
  const key = (state: State) => {
    switch (state._tag) {
      case "InNotebook":
        return [state._tag];
      case "Nowhere":
        return [state._tag, state.reason];
      case "File":
        return [state._tag, state.layout.etag, state.layout.readOnly];
      case "Unread":
        return [state._tag, state.reason, state.last?.etag ?? null];
    }
  };

  return JSON.stringify(key(a)) === JSON.stringify(key(b));
};

/**
 * The notebook's layout file, read again every second and a half so a change another
 * browser or an agent made shows without a reload.
 *
 * A read that fails is tried again, up to thirty seconds apart, because the host can come
 * back and a person can repair or save the file. The stream ends only on an answer that
 * holds for as long as the page has this host: the notebook keeps its canvas itself, or
 * the host does not share the gateway's disk.
 */
export class Live extends Query.StreamService<Live>()("@mori/view/Layout/Live", {
  args: Target,
  success: State,
  idleTimeToLive: "3 seconds",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      const poll =
        (target: Target) =>
        ({ wait, failures, last }: Poll) =>
          Effect.delay(read(gateway, target), wait).pipe(
            Effect.match({
              onSuccess: (layout) => {
                const state: State = { _tag: "File", layout };
                return [
                  [state],
                  Option.some<Poll>({ wait: pause(0), failures: 0, last: layout }),
                ] as const;
              },
              onFailure: (error) => {
                const { state, final } = verdict(error, last);
                return [
                  [state],
                  final
                    ? Option.none<Poll>()
                    : Option.some<Poll>({
                        wait: pause(failures + 1),
                        failures: failures + 1,
                        last,
                      }),
                ] as const;
              },
            }),
          );

      return (target) =>
        Stream.paginate<Poll, State>(
          { wait: Duration.zero, failures: 0, last: null },
          poll(target),
        ).pipe(Stream.changesWith(same));
    }),
  );
}

/**
 * Replaces the layout file if it still has the etag `base` names, and answers the new
 * revision. Every write makes a new file with an etag of its own, so nothing counts them.
 */
export class Write extends Command.Service<Write>()("@mori/view/Layout/Write", {
  args: { target: Target, base: Schema.String, canvas: Canvas.Canvas },
  success: CanvasWrites.Revision,
  error: OperationFailed,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      return ({ target, base, canvas }) =>
        write(gateway, target, { base, canvas }).pipe(
          Effect.map(({ etag }) => ({ etag, version: null })),
          Effect.mapError(
            ({ status, message }) =>
              new OperationFailed({
                operation: "layout.write",
                status,
                title: "The canvas was not saved",
                detail: message,
                cell: null,
                current: null,
                decisions: [],
              }),
          ),
        );
    }),
  );
}
