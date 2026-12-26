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

const kind = <const Kind extends string>(name: Kind, description: string) =>
  Schema.Literal(name).annotateKey({ description });
const Index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/** One result under its name. */
const NumberPart = Schema.Struct({
  kind: kind("number", "One result under its name."),
  label: Schema.String.annotateKey({ description: "What the author calls it." }),
  text: Schema.String.annotateKey({
    description: "The result as the program wrote it, such as `$1,004,515`.",
  }),
}).annotate({
  identifier: "MoriResultNumber",
  description: "One result under its name.",
});

const Series = Schema.Struct({
  name: Schema.String,
  values: Schema.Array(Schema.NullOr(Schema.Finite)).annotateKey({
    description: "One value for each `x`, or null for a gap.",
  }),
}).annotate({ identifier: "MoriResultSeries", description: "One series of a chart." });

const ChartPart = Schema.Struct({
  kind: kind("chart", "A chart of one or more series."),
  mark: Schema.Literals(["line", "bar", "scatter"]),
  x: Schema.Array(Schema.Union([Schema.Finite, Schema.String])),
  series: Schema.Array(Series),
  title: Schema.optionalKey(Schema.String),
  xlabel: Schema.optionalKey(Schema.String),
  ylabel: Schema.optionalKey(Schema.String),
}).annotate({
  identifier: "MoriResultChart",
  description: "A chart of one or more series.",
});
export type Chart = typeof ChartPart.Type;

const MediaPart = Schema.Struct({
  kind: kind("media", "Anything else, as media."),
  mimetype: Schema.String,
  data: Schema.String,
}).annotate({ identifier: "MoriResultMedia", description: "Anything else, as media." });

/** One of the things an output shows, tagged on `kind`. */
export const Part = Schema.Union([NumberPart, ChartPart, MediaPart]).annotate({
  identifier: "MoriResultPart",
  description: "One of the things an output shows, tagged on `kind`.",
});
export type Part = typeof Part.Type;

/** What an output shows, and the inputs that lead to it. */
export const Results = Schema.Struct({
  parts: Schema.Array(Part).annotateKey({
    description: "What the output shows, in order.",
  }),
  inputs: Schema.Array(Schema.String).annotateKey({
    description:
      "The bindings with a number that `mori.result.solve` can move for this output. Empty when there is none.",
  }),
}).annotate({
  identifier: "MoriResults",
  description:
    "The `mori.results` metadata of an output's mimebundle: what it shows, as data.",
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
      "How far from the target the result may lie. Left out, it is what the result shows: half of its last digit, or a two-thousandth of a chart's value.",
  }),
  input: Schema.optionalKey(Schema.String).annotateKey({
    description:
      "The binding to find a value for. Left out, it is the one that leads to the result, if there is just one.",
  }),
}).annotate({
  identifier: "MoriSolve",
  description: "A result to find the input for.",
});
export type Solve = typeof Solve.Type;

const Message = Schema.String.annotateKey({
  description: "What to tell the person, as one sentence without its period.",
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
  kind: kind("found", "The value gives the target."),
  ...point,
}).annotate({
  identifier: "MoriSolvedFound",
  description: "A value gives the target.",
});

const Nearest = Schema.Struct({
  kind: Schema.Literals(["closest", "most", "least"]).annotateKey({
    description:
      "`most` and `least` when the target lies beyond every result, and `closest` when the results jump over it or time ran out.",
  }),
  ...point,
  message: Message,
}).annotate({
  identifier: "MoriSolvedNearest",
  description: "No value gives the target. This one comes nearest.",
});

const Unrelated = Schema.Struct({
  kind: kind("unrelated", "Every value of the input gives the same result."),
  input: point.input,
  message: Message,
}).annotate({
  identifier: "MoriSolvedUnrelated",
  description: "Every value of the input gives the same result.",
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
  description:
    "`outdated` when a cell on the way has no current result, `no-number` when the place holds none, `no-input` when the input does not lead there, `several-inputs` when the request has to name one, `fails` when a cell throws, `too-long` when one run of the cells takes too long, and `varies` when the same input gives another result each time.",
});
export type Reason = typeof Reason.Type;

const Refused = Schema.Struct({
  kind: kind("refused", "The host cannot look for an input."),
  reason: Reason.annotateKey({ description: "Why, for a client to act on." }),
  message: Message,
  inputs: Schema.Array(Schema.String).annotateKey({
    description: "The bindings that lead to the result.",
  }),
}).annotate({
  identifier: "MoriSolvedRefused",
  description: "The host cannot look for an input.",
});

const Stopped = Schema.Struct({
  kind: kind("stopped", "Something else came first."),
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
    "Runs the cells between an input and a result with other values of the input, and answers the value nearest to the present one that gives the target. Nobody sees those runs, and nothing changes. Commit the value with `mori.binding.commit` to apply it. A later question for the same notebook stops this one.",
  );

export default defineHostExtension({
  name: "mori.result",
  objects: [],
  groups: [notebookGroup("mori.result", [solve])],
});
