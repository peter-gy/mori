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
import * as Problems from "../../marimo/Problems.js";
import { Schema } from "effect";
import { HttpApiEndpoint } from "effect/http-api";
import * as Bundle from "../Bundle.js";
/** A chart as data. */
export declare const Chart: Schema.Struct<{
    readonly kind: Schema.Literal<"chart">;
    readonly mark: Schema.Literals<readonly ["line", "bar", "scatter"]>;
    readonly x: Schema.$Array<Schema.Union<readonly [Schema.Finite, Schema.String]>>;
    readonly series: Schema.$Array<Schema.Struct<{
        readonly name: Schema.String;
        /** One value for each `x`, or null for a gap. */
        readonly values: Schema.$Array<Schema.NullOr<Schema.Finite>>;
    }>>;
    readonly title: Schema.optionalKey<Schema.String>;
    readonly xlabel: Schema.optionalKey<Schema.String>;
    readonly ylabel: Schema.optionalKey<Schema.String>;
}>;
export type Chart = typeof Chart.Type;
/** One of the things an output shows, tagged on `kind`: a result, a chart, or other media. */
export declare const Part: Schema.Union<readonly [Schema.Struct<{
    readonly kind: Schema.Literal<"number">;
    /** What the author calls the result. */
    readonly label: Schema.String;
    /** The result as the program wrote it, such as `$1,004,515`. */
    readonly text: Schema.String;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"chart">;
    readonly mark: Schema.Literals<readonly ["line", "bar", "scatter"]>;
    readonly x: Schema.$Array<Schema.Union<readonly [Schema.Finite, Schema.String]>>;
    readonly series: Schema.$Array<Schema.Struct<{
        readonly name: Schema.String;
        /** One value for each `x`, or null for a gap. */
        readonly values: Schema.$Array<Schema.NullOr<Schema.Finite>>;
    }>>;
    readonly title: Schema.optionalKey<Schema.String>;
    readonly xlabel: Schema.optionalKey<Schema.String>;
    readonly ylabel: Schema.optionalKey<Schema.String>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"media">;
    readonly mimetype: Schema.String;
    readonly data: Schema.String;
}>]>;
export type Part = typeof Part.Type;
/** What an output shows, and the inputs that lead to it. */
export declare const Results: Schema.Struct<{
    /** What the output shows, in order. */
    readonly parts: Schema.$Array<Schema.Union<readonly [Schema.Struct<{
        readonly kind: Schema.Literal<"number">;
        /** What the author calls the result. */
        readonly label: Schema.String;
        /** The result as the program wrote it, such as `$1,004,515`. */
        readonly text: Schema.String;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"chart">;
        readonly mark: Schema.Literals<readonly ["line", "bar", "scatter"]>;
        readonly x: Schema.$Array<Schema.Union<readonly [Schema.Finite, Schema.String]>>;
        readonly series: Schema.$Array<Schema.Struct<{
            readonly name: Schema.String;
            /** One value for each `x`, or null for a gap. */
            readonly values: Schema.$Array<Schema.NullOr<Schema.Finite>>;
        }>>;
        readonly title: Schema.optionalKey<Schema.String>;
        readonly xlabel: Schema.optionalKey<Schema.String>;
        readonly ylabel: Schema.optionalKey<Schema.String>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"media">;
        readonly mimetype: Schema.String;
        readonly data: Schema.String;
    }>]>>;
    /**
     * The bindings with a number that `mori.result.solve` can move for this output. Empty when
     * there is none.
     */
    readonly inputs: Schema.$Array<Schema.String>;
}>;
export type Results = typeof Results.Type;
/** The metadata key of {@link Results} in an output's mimebundle. */
export declare const metadataKey = "mori.results";
/** Output media that also describes its parts. */
export declare const attach: (media: {
    readonly mimetype: string;
    readonly data: string;
}, results: Results) => Bundle.Media;
/** Splits output media into what it shows and the parts it describes, if any. */
export declare function detach(media: {
    readonly mimetype: string;
    readonly data: string;
} | null): {
    media: Bundle.Media | null;
    results: {
        readonly parts: readonly ({
            readonly x: readonly (string | number)[];
            readonly kind: "chart";
            readonly mark: "line" | "bar" | "scatter";
            readonly series: readonly {
                readonly name: string;
                readonly values: readonly (number | null)[];
            }[];
            readonly title?: string;
            readonly xlabel?: string;
            readonly ylabel?: string;
        } | {
            readonly kind: "number";
            readonly label: string;
            readonly text: string;
        } | {
            readonly kind: "media";
            readonly mimetype: string;
            readonly data: string;
        })[];
        readonly inputs: readonly string[];
    } | undefined;
};
/** Which number of an output is meant. */
export declare const Place: Schema.Struct<{
    readonly part: Schema.Int;
    readonly series: Schema.optionalKey<Schema.Int>;
    readonly point: Schema.optionalKey<Schema.Int>;
}>;
export type Place = typeof Place.Type;
/** The body of `mori.result.solve`. */
export declare const Solve: Schema.Struct<{
    readonly cell_id: Schema.brand<Schema.String, "CellId">;
    readonly etag: Schema.brand<Schema.String, "Etag">;
    readonly place: Schema.optionalKey<Schema.Struct<{
        readonly part: Schema.Int;
        readonly series: Schema.optionalKey<Schema.Int>;
        readonly point: Schema.optionalKey<Schema.Int>;
    }>>;
    readonly target: Schema.Finite;
    readonly within: Schema.optionalKey<Schema.Finite>;
    readonly time_ms: Schema.optionalKey<Schema.Int>;
    readonly input: Schema.optionalKey<Schema.String>;
}>;
export type Solve = typeof Solve.Type;
declare const Nearest: Schema.Struct<{
    readonly input: Schema.String;
    readonly value: Schema.Finite;
    readonly result: Schema.Finite;
    readonly text: Schema.String;
    readonly kind: Schema.Literals<readonly ["closest", "most", "least"]>;
    readonly shown: Schema.Literals<readonly ["proven", "tried", "rushed"]>;
}>;
declare const Unrelated: Schema.Struct<{
    readonly kind: Schema.Literal<"unrelated">;
    readonly input: Schema.String;
    readonly shown: Schema.Literals<readonly ["proven", "tried", "rushed"]>;
}>;
/** Why a host does not look for an input. */
export declare const Reason: Schema.Literals<readonly ["outdated", "no-number", "no-input", "several-inputs", "fails", "too-long", "varies"]>;
export type Reason = typeof Reason.Type;
/** What came of a {@link Solve}, tagged on `kind`. */
export declare const Solved: Schema.Union<readonly [Schema.Struct<{
    readonly input: Schema.String;
    readonly value: Schema.Finite;
    readonly result: Schema.Finite;
    readonly text: Schema.String;
    readonly kind: Schema.Literal<"found">;
}>, Schema.Struct<{
    readonly input: Schema.String;
    readonly value: Schema.Finite;
    readonly result: Schema.Finite;
    readonly text: Schema.String;
    readonly kind: Schema.Literals<readonly ["closest", "most", "least"]>;
    readonly shown: Schema.Literals<readonly ["proven", "tried", "rushed"]>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"unrelated">;
    readonly input: Schema.String;
    readonly shown: Schema.Literals<readonly ["proven", "tried", "rushed"]>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"refused">;
    readonly reason: Schema.Literals<readonly ["outdated", "no-number", "no-input", "several-inputs", "fails", "too-long", "varies"]>;
    readonly message: Schema.String;
    readonly inputs: Schema.$Array<Schema.String>;
}>, Schema.Struct<{
    readonly kind: Schema.Literal<"stopped">;
}>]>;
export type Solved = typeof Solved.Type;
/**
 * An answer without the target in words for a person, without a period at the end.
 * `label` names the input, as its binding does.
 *
 * The words claim what `shown` stands for and no more: only an input whose every value was
 * tried has a most or a least. Every client uses them, so all say the same of an answer.
 */
export declare function say(answer: Pick<typeof Nearest.Type, "kind" | "shown" | "text"> | Pick<typeof Unrelated.Type, "kind" | "shown">, label: string): string;
declare const _default: {
    groups: readonly [import("effect/http-api/HttpApiGroup").HttpApiGroup<"mori.result", HttpApiEndpoint.HttpApiEndpoint<"solve", "POST", "/extensions/mori.result/notebooks/:notebook_id/solve", Schema.toCodecStringTree<Schema.encodeKeys<Schema.Struct<{
        readonly notebookId: Schema.brand<Schema.String, "NotebookId">;
    }>, {
        readonly notebookId: "notebook_id";
    }>>, never, Schema.toCodecJson<Schema.Struct<{
        readonly cell_id: Schema.brand<Schema.String, "CellId">;
        readonly etag: Schema.brand<Schema.String, "Etag">;
        readonly place: Schema.optionalKey<Schema.Struct<{
            readonly part: Schema.Int;
            readonly series: Schema.optionalKey<Schema.Int>;
            readonly point: Schema.optionalKey<Schema.Int>;
        }>>;
        readonly target: Schema.Finite;
        readonly within: Schema.optionalKey<Schema.Finite>;
        readonly time_ms: Schema.optionalKey<Schema.Int>;
        readonly input: Schema.optionalKey<Schema.String>;
    }>>, never, Schema.toCodecJson<Schema.Union<readonly [Schema.Struct<{
        readonly input: Schema.String;
        readonly value: Schema.Finite;
        readonly result: Schema.Finite;
        readonly text: Schema.String;
        readonly kind: Schema.Literal<"found">;
    }>, Schema.Struct<{
        readonly input: Schema.String;
        readonly value: Schema.Finite;
        readonly result: Schema.Finite;
        readonly text: Schema.String;
        readonly kind: Schema.Literals<readonly ["closest", "most", "least"]>;
        readonly shown: Schema.Literals<readonly ["proven", "tried", "rushed"]>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"unrelated">;
        readonly input: Schema.String;
        readonly shown: Schema.Literals<readonly ["proven", "tried", "rushed"]>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"refused">;
        readonly reason: Schema.Literals<readonly ["outdated", "no-number", "no-input", "several-inputs", "fails", "too-long", "varies"]>;
        readonly message: Schema.String;
        readonly inputs: Schema.$Array<Schema.String>;
    }>, Schema.Struct<{
        readonly kind: Schema.Literal<"stopped">;
    }>]>>, Schema.toCodecJson<typeof Problems.InvalidRequestProblem | typeof Problems.ForbiddenProblem | typeof Problems.NotFoundProblem | typeof Problems.InternalProblem | typeof Problems.UnsupportedOperationProblem | typeof Problems.ConflictProblem | typeof Problems.NoRuntimeProblem | typeof Problems.PreconditionFailedProblem>, never, never>, false>];
    objects: readonly never[];
    catalogEndpoints: readonly never[];
    notebookEndpoints: readonly never[];
    name: "mori.result";
};
export default _default;
