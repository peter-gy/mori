/**
 * The canvas of a notebook whose host keeps no mori app config, such as a notebook on
 * `marimo edit`, which the gateway keeps in a layout file beside the notebook.
 *
 * {@link Live} follows the file through the gateway and answers null for a notebook
 * that keeps its canvas in its own app config, which the Canvas view then reads from
 * the notebook stream. {@link Write} replaces the file if it still has the etag the view
 * read, so the Canvas view writes it with the same `CanvasWrites` as an app config.
 *
 * @module
 */
import * as Canvas from "@mori/protocol/Canvas";
import { Effect, Schedule, Schema, Stream } from "effect";
import { Command, Query } from "effect/ui";
import * as Gateway from "./Gateway.ts";
import { OperationFailed, Target } from "./Notebook.ts";

/** The canvas a layout file holds and the etag a write must name. */
export const Layout = Schema.Struct({ canvas: Canvas.Canvas, etag: Schema.String });
export type Layout = typeof Layout.Type;

const decode = Schema.decodeUnknownEffect(Schema.fromJsonString(Layout));

const failed = (status: number, title: string) =>
  new OperationFailed({
    operation: "layout.write",
    status,
    title,
    detail: null,
    cell: null,
    current: null,
    decisions: [],
  });

/** What one poll found: the layout, null for a notebook that keeps none in a file. */
interface Read {
  readonly layout: Layout | null;
}

const pathOf = (target: Target) =>
  `/api/hosts/${encodeURIComponent(target.host)}/layouts/canvas?notebook=${encodeURIComponent(target.notebook)}`;

/**
 * The notebook's layout file, read again every second and a half so a change another
 * browser or an agent made shows without a reload. Null for a notebook whose canvas
 * lives in its app config, or that has no file.
 */
export class Live extends Query.StreamService<Live>()("@mori/view/Layout/Live", {
  args: Target,
  success: Schema.NullOr(Layout),
  idleTimeToLive: "3 seconds",
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      return (target) => {
        // A read that failed answers null and the next poll tries again.
        const read = gateway.request(pathOf(target)).pipe(
          Effect.flatMap((response) =>
            response.status === 200
              ? Effect.promise(() => response.text()).pipe(
                  Effect.flatMap(decode),
                  Effect.map((layout) => ({ layout })),
                )
              : Effect.succeed<Read>({ layout: null }),
          ),
          Effect.orElseSucceed((): Read | null => null),
        );
        return Stream.fromEffectSchedule(read, Schedule.spaced("1500 millis")).pipe(
          Stream.filter((found) => found !== null),
          Stream.map((found): Layout | null => found.layout),
          Stream.takeUntil((layout) => layout === null),
          Stream.changesWith((a, b) => (a?.etag ?? null) === (b?.etag ?? null)),
        );
      };
    }),
  );
}

/** Replaces the layout file if it still has the etag `base` names, and answers the new etag. */
export class Write extends Command.Service<Write>()("@mori/view/Layout/Write", {
  args: { target: Target, base: Schema.String, canvas: Canvas.Canvas },
  success: Schema.String,
  error: OperationFailed,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;
      return ({ target, base, canvas }) =>
        gateway
          .request(pathOf(target), {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ base, canvas }),
          })
          .pipe(
            Effect.mapError(() => failed(0, "The gateway did not answer")),
            Effect.flatMap((response) =>
              response.status === 200
                ? Effect.promise(() => response.text()).pipe(
                    Effect.flatMap(decode),
                    Effect.mapError(() =>
                      failed(502, "The gateway answered with no canvas"),
                    ),
                    Effect.map((written) => written.etag),
                  )
                : Effect.fail(
                    failed(
                      response.status,
                      response.status === 412
                        ? "The canvas changed since it was read"
                        : "The canvas was not saved",
                    ),
                  ),
            ),
          );
    }),
  );
}
