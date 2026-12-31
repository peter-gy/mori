/**
 * The sandbox that evaluates charts, which knows nothing of documents.
 *
 * A query lists one `label value` pair per line, and a chart names its mark.
 *
 * @module
 */
import { Effect, Schema } from "effect";

/** Source that the sandbox cannot evaluate. */
export class SourceError extends Schema.TaggedError<SourceError>()("SourceError", {
  message: Schema.String,
}) {}

export interface Row {
  readonly label: string;
  readonly value: number;
}

export interface Sandbox {
  readonly query: (code: string) => Effect.Effect<ReadonlyArray<Row>, SourceError>;
  /** Draws rows as SVG. */
  readonly draw: (
    code: string,
    rows: ReadonlyArray<Row>,
  ) => Effect.Effect<string, SourceError>;
}

export const local: Sandbox = {
  query: (code) =>
    Effect.forEach(code.split("\n"), (line) => {
      const [label = "", value = ""] = line.split(" ");
      return /^\d+$/.test(value)
        ? Effect.succeed({ label, value: Number(value) })
        : Effect.fail(new SourceError({ message: `Expected a number in "${line}"` }));
    }),
  draw: (code, rows) =>
    code === "bar"
      ? Effect.succeed(
          `<svg xmlns="http://www.w3.org/2000/svg">${rows
            .map(
              ({ label, value }, row) =>
                `<rect y="${row}" width="${value}" height="1"><title>${label}</title></rect>`,
            )
            .join("")}</svg>`,
        )
      : Effect.fail(new SourceError({ message: `Unknown mark "${code}"` })),
};
