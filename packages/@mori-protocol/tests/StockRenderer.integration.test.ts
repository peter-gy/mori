/**
 * The tabs marimo's own frontend shows for the outputs mori writes, by the selection
 * logic of `MimeBundleOutputRenderer` at the pinned revision: a tuple bundle draws its
 * first element, the `__metadata__` key is no representation, and the rest pass
 * `processMimeBundle`'s hiding rules and precedence. Every representation left becomes
 * a tab.
 */
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import * as Bundle from "../src/Bundle.ts";
import * as Output from "../src/extensions/output.ts";
import * as Relations from "../src/extensions/relations.ts";

const checkout = process.env["MARIMO_CHECKOUT"];

interface Renderer {
  readonly processMimeBundle: (entries: Array<[string, unknown]>) => {
    readonly entries: ReadonlyArray<readonly [string, unknown]>;
  };
}

const isRenderer = (module: unknown): module is Renderer =>
  typeof module === "object" &&
  module !== null &&
  "processMimeBundle" in module &&
  typeof module.processMimeBundle === "function";

/** marimo's `frontend/src/utils/mime-types.ts`, whose only runtime import is `once.ts`. */
const renderer = async (): Promise<Renderer> => {
  const module: unknown = await import(
    NodeUrl.pathToFileURL(
      NodePath.join(checkout ?? "", "frontend/src/utils/mime-types.ts"),
    ).href
  );
  if (!isRenderer(module)) {
    throw new Error("The pinned frontend has no processMimeBundle");
  }
  return module;
};

const Representations = Schema.Record(Schema.String, Schema.Json);
const decodeBundle = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Union([Schema.Tuple([Representations, Schema.Json]), Representations]),
  ),
);

/** The tabs the stock renderer shows for `media`, in order. */
const tabs = async (media: Bundle.Media) => {
  if (media.mimetype !== Bundle.mimetype) {
    return [media.mimetype];
  }
  const data = decodeBundle(media.data);
  const bundle = Array.isArray(data) ? data[0] : data;
  const entries = Object.entries(bundle).filter(([key]) => key !== "__metadata__");
  return (await renderer()).processMimeBundle(entries).entries.map(([mime]) => mime);
};

const descriptor: Relations.Descriptor = {
  revision: Relations.Revision.make("r1"),
  columns: [{ name: "a", type: "BIGINT" }],
  rows: 2,
  export: ["parquet"],
};
const html = "<table><tr><td>1</td></tr><tr><td>2</td></tr></table>";

describe.skipIf(checkout === undefined)("marimo's renderer", () => {
  it("draws a described table as the media it shows, with no tab for the descriptor", async () => {
    const media = Relations.attach({ mimetype: "text/html", data: html }, descriptor);

    expect(await tabs(media)).toEqual(["text/html"]);
    expect(Relations.detach(media)).toEqual({
      media: { mimetype: "text/html", data: html },
      descriptor,
    });
  });

  it("keeps a marimo tuple bundle and its metadata whole", async () => {
    const tuple: Bundle.Media = {
      mimetype: Bundle.mimetype,
      data: JSON.stringify([
        { "text/html": html, "text/plain": "a\n1\n2" },
        { "text/html": { width: 3 } },
      ]),
    };
    const media = Relations.attach(tuple, descriptor);

    expect(await tabs(media)).toEqual(await tabs(tuple));
    expect(JSON.parse(media.data)).toEqual([
      { "text/html": html, "text/plain": "a\n1\n2" },
      { "text/html": { width: 3 }, [Relations.metadataKey]: descriptor },
    ]);
    expect(Relations.detach(media)).toEqual({ media: tuple, descriptor });
  });

  it("keeps an object bundle's own metadata beside mori's", async () => {
    const object: Bundle.Media = {
      mimetype: Bundle.mimetype,
      data: JSON.stringify({
        "image/png": "iVBORw0KGgo=",
        __metadata__: { "image/png": { width: 10, height: 10 } },
      }),
    };
    const media = Relations.attach(object, descriptor);

    expect(await tabs(media)).toEqual(["image/png"]);
    expect(JSON.parse(media.data)).toEqual({
      "image/png": "iVBORw0KGgo=",
      __metadata__: {
        "image/png": { width: 10, height: 10 },
        [Relations.metadataKey]: descriptor,
      },
    });
    expect(Relations.detach(media)).toEqual({ media: object, descriptor });
  });

  it("gives a table that came without media a text representation to draw", async () => {
    const media = Relations.attach(null, descriptor);

    expect(await tabs(media)).toEqual(["text/plain"]);
    expect(Relations.detach(media).descriptor).toEqual(descriptor);
  });

  it("draws a capped text output as its text", async () => {
    const preview = Schema.decodeUnknownSync(Output.Preview)({
      revision: "p1",
      bytes: 20,
    });
    const media = Output.attach("x".repeat(10), preview);

    expect(await tabs(media)).toEqual(["text/plain"]);
    expect(Output.detach(media)).toEqual({
      media: { mimetype: "text/plain", data: "x".repeat(10) },
      preview,
    });
  });
});
