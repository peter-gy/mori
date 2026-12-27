/**
 * Asks which value of an input gives a wanted result.
 *
 * A host whose engine can answer describes what an output shows in the output's
 * mimebundle, under {@link metadataKey}: its numbers and charts as data, and the inputs
 * that lead to them. A client draws those itself, so a person can take a number and move
 * it. The [spec](../../extensions/results/spec.md) defines the parts and the question.
 *
 * @module
 */
import * as Problems from "@marimo-team/host-protocol/Problems";
import { Schemas } from "@marimo-team/host-protocol/experimental";
import { Option, Schema } from "effect";
import { HttpApiEndpoint, HttpApiSchema, OpenApi } from "effect/http-api";
import * as Bundle from "../Bundle.ts";
import { defineHostExtension, notebookGroup } from "../defineHostExtension.ts";
import * as P from "../Parameters.ts";

const { CellId, Etag } = Schemas;

const kind = <const Kind extends string>(name: Kind) =>
  Schema.Literal(name).annotateKey({ description: "Which answer it is." });
const Index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

// These describe metadata, which no route carries, so their words stay out of the schemas
// that every page loads.

const NumberPart = Schema.Struct({
  kind: Schema.Literal("number"),
  /** What the author calls the result. */
  label: Schema.String,
  /** The result as the program wrote it, such as `$1,004,515`. */
  text: Schema.String,
});

/** A chart as data. */
export const Chart = Schema.Struct({
  kind: Schema.Literal("chart"),
  mark: Schema.Literals(["line", "bar", "scatter"]),
  x: Schema.Array(Schema.Union([Schema.Finite, Schema.String])),
  series: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      /** One value for each `x`, or null for a gap. */
      values: Schema.Array(Schema.NullOr(Schema.Finite)),
    }),
  ),
  title: Schema.optionalKey(Schema.String),
  xlabel: Schema.optionalKey(Schema.String),
  ylabel: Schema.optionalKey(Schema.String),
});
export type Chart = typeof Chart.Type;

const MediaPart = Schema.Struct({
  kind: Schema.Literal("media"),
  mimetype: Schema.String,
  data: Schema.String,
});

/** One of the things an output shows, tagged on `kind`: a result, a chart, or other media. */
export const Part = Schema.Union([NumberPart, Chart, MediaPart]);
export type Part = typeof Part.Type;

/** What an output shows, and the inputs that lead to it. */
export const Results = Schema.Struct({
  /** What the output shows, in order. */
  parts: Schema.Array(Part),
  /**
   * The bindings with a number that `mori.result.solve` can move for this output. Empty when
   * there is none.
   */
  inputs: Schema.Array(Schema.String),
});
export type Results = typeof Results.Type;

/** The metadata key of {@link Results} in an output's mimebundle. */
export const metadataKey = "mori.results";

/** Output media that also describes its parts. */
export const attach = (
  media: { readonly mimetype: string; readonly data: string },
  results: Results,
) => Bundle.annotate(media, metadataKey, Schema.encodeSync(Results)(results));

const decodeResults = Schema.decodeUnknownOption(Results);

/** Splits output media into what it shows and the parts it describes, if any. */
export function detach(
  media: { readonly mimetype: string; readonly data: string } | null,
) {
  const taken = Bundle.take(media, metadataKey);

  return {
    media: taken.media,
    results:
      taken.value === undefined
        ? undefined
        : Option.getOrUndefined(decodeResults(taken.value)),
  };
}

/** Which number of an output is meant. */
export const Place = Schema.Struct({
  part: Index.annotateKey({ description: "The part, by its place in `parts`." }),
  series: Schema.optionalKey(Index).annotateKey({
    description: "The series of a chart. Left out for a number.",
  }),
  point: Schema.optionalKey(Index).annotateKey({
    description: "The point of the series. Left out for a number.",
  }),
}).annotate({
  identifier: "MoriResultPlace",
  description: "Which number of an output is meant.",
});
export type Place = typeof Place.Type;

/** The body of `mori.result.solve`. */
export const Solve = Schema.Struct({
  cell_id: CellId.annotateKey({ description: "The cell that shows the result." }),
  etag: Etag.annotateKey({ description: "The cell's etag when the client read it." }),
  place: Schema.optionalKey(Place).annotateKey({
    description: "The number that is meant. Left out, it is the first one shown.",
  }),
  target: Schema.Finite.annotateKey({ description: "The result that is wanted." }),
  within: Schema.optionalKey(
    Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  ).annotateKey({
    description:
      "How far from the target will do. Without it, the result has to show the target.",
  }),
  time_ms: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1000 })),
  ).annotateKey({
    description: "How long the host may look. Defaults to 250.",
  }),
  input: Schema.optionalKey(Schema.String).annotateKey({
    description:
      "The binding to find a value for. Defaults to the only one that leads to the result.",
  }),
}).annotate({
  identifier: "MoriSolve",
  description: "A result to find the input for.",
});
export type Solve = typeof Solve.Type;

const shown = Schema.Literals(["proven", "tried", "rushed"]).annotateKey({
  description:
    "What stands behind it: `proven` when every value of the input was tried, `tried` when some were, and `rushed` when time ran out.",
});

const point = {
  input: Schema.String.annotateKey({ description: "The binding." }),
  value: Schema.Finite.annotateKey({
    description: "The value for the binding, which its `control` takes.",
  }),
  result: Schema.Finite.annotateKey({ description: "The result with that value." }),
  text: Schema.String.annotateKey({
    description: "The result as the output would show it.",
  }),
};

const Found = Schema.Struct({
  kind: kind("found"),
  ...point,
}).annotate({
  identifier: "MoriSolvedFound",
  description: "A value gives the target.",
});

const Nearest = Schema.Struct({
  kind: Schema.Literals(["closest", "most", "least"]).annotateKey({
    description:
      "`most` when every result that was tried lies below the target, `least` when every one lies above it, and `closest` otherwise.",
  }),
  shown,
  ...point,
}).annotate({
  identifier: "MoriSolvedNearest",
  description:
    "No value that was tried gives the target. This one comes nearest, and is the present one when no other is better.",
});

const Unrelated = Schema.Struct({
  kind: kind("unrelated"),
  input: point.input,
  shown,
}).annotate({
  identifier: "MoriSolvedUnrelated",
  description: "Every value that was tried gives the same result.",
});

/** Why a host does not look for an input. */
export const Reason = Schema.Literals([
  "outdated",
  "no-number",
  "no-input",
  "several-inputs",
  "fails",
  "too-long",
  "varies",
]).annotate({
  identifier: "MoriSolveReason",
  description: "Why the host does not look for an input, as the spec explains.",
});
export type Reason = typeof Reason.Type;

const Refused = Schema.Struct({
  kind: kind("refused"),
  reason: Reason.annotateKey({ description: "Why, for a client to act on." }),
  message: Schema.String.annotateKey({
    description:
      "Why in words for a person, with what the program said when a cell fails. It has no period at the end.",
  }),
  inputs: Schema.Array(Schema.String).annotateKey({
    description: "The bindings that lead to the result.",
  }),
}).annotate({
  identifier: "MoriSolvedRefused",
  description: "The host cannot look for an input.",
});

const Stopped = Schema.Struct({
  kind: kind("stopped"),
}).annotate({
  identifier: "MoriSolvedStopped",
  description: "Something else came first.",
});

/** What came of a {@link Solve}, tagged on `kind`. */
export const Solved = Schema.Union([
  Found,
  Nearest,
  Unrelated,
  Refused,
  Stopped,
]).annotate({
  identifier: "MoriSolved",
  description: "The value of an input that gives a result, tagged on `kind`.",
});
export type Solved = typeof Solved.Type;

/**
 * An answer without the target in words for a person, without a period at the end.
 * `label` names the input, as its binding does.
 *
 * The words claim what `shown` stands for and no more: only an input whose every value was
 * tried has a most or a least. Every client uses them, so all say the same of an answer.
 */
export function say(
  answer:
    | Pick<typeof Nearest.Type, "kind" | "shown" | "text">
    | Pick<typeof Unrelated.Type, "kind" | "shown">,
  label: string,
): string {
  const proven = answer.shown === "proven";

  if (answer.kind === "unrelated") {
    return proven
      ? `${label} does not change this result`
      : `Found no value of ${label} that changes this result`;
  }
  const { kind, shown, text } = answer;

  if (shown === "rushed") {
    return `Time ran out. The closest so far is ${text}`;
  }
  switch (kind) {
    case "most":
      return proven
        ? `The most ${label} can reach is ${text}`
        : `Found nothing above ${text}`;
    case "least":
      return proven
        ? `The least ${label} can reach is ${text}`
        : `Found nothing below ${text}`;
    case "closest":
      return proven
        ? `${text} is the closest ${label} can reach`
        : `Found nothing closer than ${text}`;
  }
}

const solve = HttpApiEndpoint.post("solve", "/solve", {
  params: P.notebook,
  payload: Solve,
  success: Solved.pipe(HttpApiSchema.status(200)),
  error: [
    ...Problems.Common.members,
    Problems.ConflictProblem,
    Problems.NoRuntimeProblem,
    Problems.UnsupportedOperationProblem,
    Problems.PreconditionFailedProblem,
  ],
})
  .annotate(OpenApi.Identifier, "mori.result.solve")
  .annotate(OpenApi.Summary, "Find the input that gives a result")
  .annotate(
    OpenApi.Description,
    "Tries values of the input where nobody sees it, and answers the one nearest to the present that gives the target. Nothing changes until a client commits it with `mori.binding.commit`. A later question for the notebook stops this one.",
  );

export default defineHostExtension({
  name: "mori.result",
  objects: [],
  groups: [notebookGroup("mori.result", [solve])],
});
