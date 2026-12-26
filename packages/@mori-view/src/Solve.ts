/**
 * Asks a notebook's host which input gives a result.
 *
 * It stands apart from `Notebook.ts`, so a page loads it with the results that move.
 *
 * @module
 */
import * as Protocol from "@mori/protocol/Schemas";
import * as Results from "@mori/protocol/Results";
import { Command } from "effect/ui";
import { Effect, Schema } from "effect";
import * as Clients from "./Clients.ts";
import * as Gateway from "./Gateway.ts";
import * as Notebook from "./Notebook.ts";

/** Asks which value of an input gives a result. Nothing in the notebook changes. */
export class Solve extends Command.Service<Solve>()("@mori/view/Solve", {
  args: { target: Notebook.Target, question: Schema.toEncoded(Results.Solve) },
  success: Results.Solved,
  error: Notebook.OperationFailed,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const gateway = yield* Gateway.Service;

      return ({ target, question }) =>
        Clients.of(gateway, target.host)
          .notebook(target.notebook)
          .solve(question)
          .pipe(
            Effect.mapError((error) =>
              Schema.is(Protocol.Schemas.Problem)(error)
                ? Notebook.failure("mori.result.solve", error, error.status)
                : new Notebook.OperationFailed({
                    operation: "mori.result.solve",
                    status: 0,
                    title: "The host did not answer",
                    cell: null,
                    detail: null,
                    current: null,
                    decisions: [],
                  }),
            ),
          );
    }),
  );
}
