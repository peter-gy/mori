import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { describe, expect, it, vi } from "@effect/vitest";
import * as Relations from "@mori/protocol/Relations";
import { Schemas } from "@mori/protocol/Schemas";
import * as Gateway from "@mori/view/Gateway";
import * as Snapshot from "@mori/view/Snapshot";
import { Context, Deferred, Effect, Fiber, Layer } from "effect";
import { TestClock } from "effect/testing";
import * as Cache from "../src/Cache.ts";
import * as Png from "../src/Png.ts";
import * as Raster from "../src/Raster.ts";
import type * as Api from "../src/Api.ts";
import * as Render from "../src/Render.ts";
import { notebook, scene } from "./notebook.ts";

const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEklEQVR42mNk+M9QzwAEjDAGACCDAv8cI7IoAAAAAElFTkSuQmCC";

const tall = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="1200"><title>A tall strip</title><rect width="400" height="1200" fill="#167e6c"/></svg>`;

/** An SVG of noise, which compresses badly: past a megabyte at twice its size, under at its own. */
const noise =
  '<svg xmlns="http://www.w3.org/2000/svg" width="760" height="300"><filter id="grain"><feTurbulence type="fractalNoise" baseFrequency="0.9" numOctaves="4"/></filter><rect width="760" height="300" filter="url(#grain)"/></svg>';

/**
 * The scene of `physics.lua`, whose 120 animation frames sit side by side off the
 * canvas with translucent trails. Its layered groups far past the edge make resvg
 * 2.6.2 panic and abort the process it runs in.
 */
const physics = new TextDecoder().decode(
  NodeZlib.gunzipSync(
    NodeFs.readFileSync(NodePath.join(import.meta.dirname, "physics-scene.svg.gz")),
  ),
);

const fixture = notebook([
  { id: "physics", output: { mimetype: "image/svg+xml", data: physics } },
  { id: "noise", output: { mimetype: "image/svg+xml", data: noise } },
  { id: "scene", output: { mimetype: "image/svg+xml", data: scene } },
  { id: "chart", defs: ["figure"], output: { mimetype: "text/html", data: scene } },
  { id: "plot", output: { mimetype: "image/png", data: png } },
  {
    id: "notes",
    output: { mimetype: "text/markdown", data: "# Coffee\n\nCups by hour." },
  },
  { id: "strip", output: { mimetype: "image/svg+xml", data: tall } },
  { id: "broken", error: { name: "ValueError", message: "no cups" } },
  {
    id: "after",
    status: "skipped",
    detail: "broken failed upstream with ValueError: no cups",
  },
  {
    id: "altair",
    output: {
      mimetype: "application/vnd.vegalite.v5+json",
      data: JSON.stringify({
        title: "Cups by hour",
        mark: "bar",
        data: {
          values: [
            { hour: 8, cups: 40 },
            { hour: 9, cups: 78 },
          ],
        },
        encoding: {
          x: { field: "hour", type: "ordinal" },
          y: { field: "cups", type: "quantitative" },
        },
      }),
    },
  },
  {
    id: "charted",
    output: {
      mimetype: "application/vnd.marimo+mimebundle",
      data: JSON.stringify({
        "text/html": `<div>${scene}</div>`,
        "image/svg+xml": scene,
      }),
    },
  },
]);

const RenderLive = Render.layer.pipe(
  Layer.provide([Raster.layerSvg, Cache.layerMemory]),
  Layer.provideMerge(Gateway.layer({ origin: "http://127.0.0.1:9" })),
);

const render = (request: Api.Request) =>
  Effect.flatMap(Render.Service, (renderer) =>
    renderer.render({
      target: { host: "h", notebook: "n" },
      snapshot: fixture,
      request,
    }),
  );

describe("rendering a cell", () => {
  it.layer(RenderLive)((it) => {
    it.effect("draws an SVG output with resvg at twice its CSS size", () =>
      Effect.gen(function* () {
        const rendered = yield* render({ show: { kind: "cell", cell: "scene" } });
        expect(rendered.metadata).toMatchObject({
          format: "png",
          renderer: "resvg",
          width: 640,
          height: 360,
          scale: 2,
          alt: "Fireflies at dusk. Twelve lights over a field",
          clipped: false,
        });
        expect(Png.size(rendered.data)).toEqual({ width: 640, height: 360 });
      }),
    );

    it.effect(
      "finds a cell by a variable it defines and treats a lone inline SVG as SVG",
      () =>
        Effect.gen(function* () {
          const rendered = yield* render({
            show: { kind: "cell", cell: "figure", width: 240 },
          });
          expect(rendered.metadata.target).toMatchObject({ kind: "cell", id: "chart" });
          expect(rendered.metadata.renderer).toBe("resvg");
          expect(Png.size(rendered.data)).toEqual({ width: 480, height: 270 });
        }),
    );

    it.effect("passes a PNG through unchanged", () =>
      Effect.gen(function* () {
        const rendered = yield* render({ show: { kind: "cell", cell: "plot" } });
        expect(rendered.metadata).toMatchObject({
          renderer: "image",
          width: 2,
          height: 3,
        });
        expect(Buffer.from(rendered.data).toString("base64")).toBe(png);
      }),
    );

    it.effect("cuts a tall output into bands at the long edge", () =>
      Effect.gen(function* () {
        const first = yield* render({ show: { kind: "cell", cell: "strip" } });
        expect(first.metadata).toMatchObject({
          width: 800,
          height: 1568,
          clipped: true,
          next_offset: 784,
        });
        const second = yield* render({
          show: { kind: "cell", cell: "strip" },
          offset: 784,
        });
        expect(second.metadata).toMatchObject({ height: 832, clipped: false });
        expect(second.metadata.key).not.toBe(first.metadata.key);
      }),
    );

    it.effect("returns an SVG output's own document as svg", () =>
      Effect.gen(function* () {
        const rendered = yield* render({
          show: { kind: "cell", cell: "chart", format: "svg" },
        });
        expect(rendered.metadata.mime_type).toBe("image/svg+xml");
        expect(new TextDecoder().decode(rendered.data)).toContain(
          "<title>Fireflies at dusk</title>",
        );
      }),
    );

    it.effect("saves Markdown and errors as a standalone HTML document", () =>
      Effect.gen(function* () {
        const notes = yield* render({
          show: { kind: "cell", cell: "notes", format: "html" },
        });
        const page = new TextDecoder().decode(notes.data);
        expect(notes.metadata.mime_type).toBe("text/html");
        expect(page).toMatch(/<h1[^>]*>Coffee<\/h1>/);
        expect(page).toContain("--surface");
        expect(page).not.toContain("<script");
        expect(notes.metadata.alt).toBe("notes: Coffee Cups by hour.");
        const broken = yield* render({
          show: { kind: "cell", cell: "broken", format: "html" },
        });
        expect(new TextDecoder().decode(broken.data)).toContain("ValueError: no cups");
        expect(broken.metadata.alt).toBe("broken failed with ValueError: no cups");
      }),
    );

    it.effect("says why a skipped cell shows nothing, and which cell failed", () =>
      Effect.gen(function* () {
        const after = yield* render({
          show: { kind: "cell", cell: "after", format: "html" },
        });
        const why = "Skipped: broken failed upstream with ValueError: no cups";
        expect(new TextDecoder().decode(after.data)).toContain(why);
        expect(after.metadata.alt).toBe(`after: ${why}`);
        expect(after.metadata.notes).toContain(`after did not run. ${why}.`);
      }),
    );

    it.effect("says what to do when an output needs a browser it doesn't have", () =>
      Effect.gen(function* () {
        const problem = yield* Effect.flip(
          render({ show: { kind: "cell", cell: "notes" } }),
        );
        expect(problem.title).toBe("This output needs a browser to render");
      }),
    );

    it.effect("draws a Vega-Lite chart as SVG, titled from its spec", () =>
      Effect.gen(function* () {
        const rendered = yield* render({ show: { kind: "cell", cell: "altair" } });
        expect(rendered.metadata).toMatchObject({
          renderer: "resvg",
          alt: "Cups by hour",
        });
        const svg = yield* render({
          show: { kind: "cell", cell: "altair", format: "svg" },
        });
        expect(new TextDecoder().decode(svg.data)).toContain(
          "<title>Cups by hour</title>",
        );
      }),
    );

    it.effect("draws the SVG a bundle carries beside its HTML", () =>
      Effect.gen(function* () {
        const rendered = yield* render({ show: { kind: "cell", cell: "charted" } });
        expect(rendered.metadata).toMatchObject({
          renderer: "resvg",
          alt: "Fireflies at dusk. Twelve lights over a field",
        });
      }),
    );

    it.effect("names an unknown cell", () =>
      Effect.gen(function* () {
        const problem = yield* Effect.flip(
          render({ show: { kind: "cell", cell: "missing" } }),
        );
        expect(problem.title).toBe("Unknown cell");
      }),
    );

    it.effect("keeps a render by what it depends on, and answers it again", () =>
      Effect.gen(function* () {
        const light = yield* render({
          show: { kind: "cell", cell: "scene", width: 300 },
        });
        const again = yield* render({
          show: { kind: "cell", cell: "scene", width: 300 },
        });
        const dark = yield* render({
          show: { kind: "cell", cell: "scene", width: 300 },
          theme: "dark",
        });
        expect(light.metadata.cached).toBe(false);
        expect(again.metadata).toEqual({ ...light.metadata, cached: true });
        expect(again.data).toEqual(light.data);
        expect(dark.metadata).toMatchObject({ cached: false });
        expect(dark.metadata.key).not.toBe(light.metadata.key);
      }),
    );

    it.effect("draws a large picture at one device pixel per CSS pixel", () =>
      Effect.gen(function* () {
        const rendered = yield* render({
          show: { kind: "cell", cell: "noise", width: 760 },
        });
        expect(rendered.metadata.bytes).toBeLessThanOrEqual(Render.maxBytes);
        expect(rendered.metadata.scale).toBe(1);
        expect(rendered.metadata.notes.join(" ")).toContain("one device pixel");
      }),
    );
  });
});

/** A browser that draws every page as a 4 by 2 image and records what it was given. */
const pages = () => {
  const drawn: Array<Raster.Page> = [];
  const page: Raster.Interface["page"] = (shown, options) =>
    Effect.sync(() => {
      drawn.push(shown);
      return {
        png: Png.encode(new Uint8Array(4 * 2 * 4).fill(255), 4, 2),
        width: 4,
        height: 2,
        scale: options.scale,
        clipped: false,
        next: null,
        total: 1,
        missing: [],
      };
    });
  return { drawn, page };
};

/** The renderer over a browser that draws pages with `page`, from the web build `build`. */
const drawingIn = (page: Raster.Interface["page"], build = "web") =>
  Render.layer.pipe(
    Layer.provide([
      Layer.effect(Raster.Service, Raster.make({ page, build: Effect.succeed(build) })),
      Cache.layerMemory,
    ]),
    Layer.provideMerge(Gateway.layer({ origin: "http://127.0.0.1:9" })),
  );

describe("an SVG that crashes resvg", () => {
  it.effect("fails the draw and leaves the renderer running", () =>
    Effect.gen(function* () {
      const raster = yield* Raster.Service;
      const crash = yield* Effect.flip(
        raster.svg(physics, { width: 900, scale: 1.74, theme: "light", offset: 0 }),
      );
      expect(crash).toMatchObject({ _tag: "@mori/render/Crashed" });
      expect(crash.detail).toContain("resvg panicked");
      expect(
        (yield* render({ show: { kind: "cell", cell: "scene" } })).metadata.renderer,
      ).toBe("resvg");
    }).pipe(Effect.provide(RenderLive), Effect.provide(Raster.layerSvg)),
  );

  it.effect("draws the output in the browser instead", () =>
    Effect.gen(function* () {
      const browser = pages();
      const rendered = yield* render({
        show: { kind: "cell", cell: "physics", width: 900 },
      }).pipe(Effect.provide(drawingIn(browser.page)));
      expect(rendered.metadata).toMatchObject({ format: "png", renderer: "chromium" });
      expect(rendered.metadata.alt).toBe(
        "Bouncing balls at gravity 240. 7 balls of radius 12 units in a 640 by 280 box, losing 14% of their speed at each bounce.",
      );
      expect(rendered.metadata.notes.join(" ")).toContain("resvg failed");
      expect(browser.drawn).toHaveLength(1);
    }),
  );

  it.effect("says why when no browser can draw it either", () =>
    Effect.gen(function* () {
      const problem = yield* Effect.flip(
        render({ show: { kind: "cell", cell: "physics", width: 900 } }),
      );
      expect(problem.title).toBe("The SVG did not render");
      expect(problem.detail).toContain("resvg");
    }).pipe(Effect.provide(RenderLive)),
  );
});

/** The fixture with a frame of the scene beside the notes, the scene `width` wide. */
const framed = (width: number) => ({
  ...fixture,
  canvas: {
    ...fixture.canvas,
    frames: [
      {
        id: "glance",
        title: "At a glance",
        layout: { row: [{ cell: "scene", width }, "notes"] },
      },
    ],
  },
});

/** Renders the frame of `snapshot`. */
const glance = (snapshot: typeof fixture) =>
  Effect.flatMap(Render.Service, (renderer) =>
    renderer.render({
      target: { host: "h", notebook: "n" },
      snapshot,
      request: { show: { kind: "frame", frame: "glance" } },
    }),
  );

describe("a frame's picture", () => {
  it.effect("draws again after a canvas patch widens a tile", () => {
    // The trace an agent hit: render a frame, widen a tile, render the frame again.
    const browser = pages();
    return Effect.gen(function* () {
      const narrow = yield* glance(framed(400));
      const wide = yield* glance(framed(940));
      expect(narrow.metadata.cached).toBe(false);
      expect(wide.metadata).toMatchObject({ cached: false });
      expect(wide.metadata.key).not.toBe(narrow.metadata.key);
      expect(browser.drawn).toHaveLength(2);
      expect((yield* glance(framed(940))).metadata.cached).toBe(true);
    }).pipe(Effect.provide(drawingIn(browser.page)));
  });

  it.effect("draws its own picture when a patch lands while the old one draws", () => {
    // The trace tla-ts found: a render after the patch joined the one before it.
    const browser = pages();
    return Effect.gen(function* () {
      const gate = yield* Deferred.make<void>();
      const renderer = Context.get(
        yield* Layer.build(
          drawingIn((shown, options) =>
            Effect.andThen(Deferred.await(gate), browser.page(shown, options)),
          ),
        ),
        Render.Service,
      );
      const draw = (snapshot: typeof fixture) =>
        renderer.render({
          target: { host: "h", notebook: "n" },
          snapshot,
          request: { show: { kind: "frame", frame: "glance" } },
        });
      const narrow = yield* Effect.forkChild(draw(framed(400)));
      yield* Effect.yieldNow;
      const wide = yield* Effect.forkChild(draw(framed(940)));
      yield* Effect.yieldNow;
      yield* Deferred.succeed(gate, undefined);
      const drawn = [yield* Fiber.join(narrow), yield* Fiber.join(wide)];
      expect(drawn.map((rendered) => rendered.metadata.cached)).toEqual([false, false]);
      expect(browser.drawn).toHaveLength(2);
    }).pipe(Effect.provide(Gateway.layer({ origin: "http://127.0.0.1:9" })));
  });
});

/** A cell whose table a host keeps, as `mori.relation.query` serves it. */
const table = (operations: ReadonlyArray<string>) => ({
  ...notebook([
    {
      id: "sales",
      output: {
        mimetype: "text/plain",
        data: "",
        relation: {
          id: Schemas.ItemId.make("table-1"),
          execution_id: Schemas.ExecutionId.make("run-sales"),
          revision: Relations.Revision.make("r1"),
          columns: [{ name: "cups", type: "INTEGER" }],
          rows: 3,
        },
      },
    },
    { id: "chart", output: { mimetype: "image/svg+xml", data: scene } },
  ]),
  operations,
});

/** An HTTP output whose response stays fresh until ten past midnight in 1970. */
const fetched = {
  mimetype: "application/json",
  data: "{}",
  exchange: {
    method: "GET",
    url: "http://shop.test/orders",
    status: 200,
    content_type: "application/json",
    bytes: 2,
    started_at: Schemas.Timestamp.make("1970-01-01T00:00:00Z"),
    duration_ms: 3,
    first_byte_ms: 2,
    requests: 1,
    cache: {
      etag: null,
      last_modified: null,
      expires_at: Schemas.Timestamp.make("1970-01-01T00:10:00Z"),
      revalidated: false,
    },
  },
};

/** The key of a render, and the pages the browser drew for it. */
const key = (
  snapshot: typeof fixture,
  request: Api.Request,
  browser = pages(),
  build = "web",
) =>
  Effect.gen(function* () {
    const renderer = yield* Render.Service;
    const rendered = yield* renderer.render({
      target: { host: "h", notebook: "n" },
      snapshot,
      request,
    });
    return { key: rendered.metadata.key, drawn: browser.drawn };
  }).pipe(Effect.provide(drawingIn(browser.page, build)));

/** `snapshot` with one field changed at a time, and each field of its first cell. */
const variants = (snapshot: Snapshot.Snapshot) => {
  const other: Snapshot.Snapshot = {
    ...Snapshot.empty,
    phase: "replay",
    name: "other",
    path: "other.mori",
    operations: ["mori.relation.query"],
    appConfigEtag: "other",
    guide: "other",
    composite: !snapshot.composite,
    language: "other",
    custom: [{ id: "c1", type: "note", time: 0, data: "{}" }],
    attachments: [
      { id: "a1", kind: "agent", name: null, identity: null, createdAt: 0 },
    ],
  };
  const [cell, ...rest] = snapshot.cells;
  const { cells: _cells, canvas: _canvas, ...plain } = other;
  const changed: Partial<Snapshot.Cell> = {
    index: 9,
    name: "other",
    code: "other",
    label: "other",
    layer: 3,
    engine: "lua",
    status: "outdated",
    reason: "edited",
    residency: "ended",
    detail: "Its code changed",
    execution: "run-other",
    output: { mimetype: "text/plain", data: "other" },
    console: [{ id: "l1", seq: 0, stream: "stdout", text: "hi", media: null }],
    error: { name: null, message: "other" },
    startedAt: 0,
    completedAt: 9000,
  };
  return [
    ...Object.entries(plain).map(([field, value]) => ({
      field,
      snapshot: { ...snapshot, [field]: value },
    })),
    ...Object.entries(changed).map(([field, value]) => ({
      field: `cell.${field}`,
      snapshot: {
        ...snapshot,
        cells: cell === undefined ? rest : [{ ...cell, [field]: value }, ...rest],
      },
    })),
  ];
};

describe("a picture's key", () => {
  const base = {
    ...framed(400),
    composite: true,
    edges: [{ from: "scene", to: "notes", names: ["scene"], cyclic: false }],
  };
  it.effect(
    "follows the edges a canvas draws and the operations its tables read by",
    () =>
      Effect.gen(function* () {
        const canvas = yield* key(base, { show: { kind: "canvas" } });
        const unlinked = yield* key(
          { ...base, edges: [] },
          { show: { kind: "canvas" } },
        );
        expect(unlinked.key).not.toBe(canvas.key);
        const queried = yield* key(table(["mori.relation.query"]), {
          show: { kind: "canvas" },
        });
        const plain = yield* key(table([]), { show: { kind: "canvas" } });
        expect(plain.key).not.toBe(queried.key);
      }),
  );

  it.effect.each<Api.Request>([
    { show: { kind: "cell", cell: "notes" } },
    { show: { kind: "frame", frame: "glance" } },
    { show: { kind: "canvas" } },
  ])(
    "changes with whatever the page is given, and with nothing else ($show.kind)",
    (asked) =>
      Effect.gen(function* () {
        const drawable = {
          ...base,
          cells: base.cells.filter(({ id }) => id === "notes"),
        };
        const first = yield* key(drawable, asked);
        for (const { field, snapshot } of variants(drawable)) {
          const next = yield* key(snapshot, asked);
          const given = JSON.stringify(next.drawn) !== JSON.stringify(first.drawn);
          if (given) {
            expect(next.key, field).not.toBe(first.key);
          }
          if (["attachments", "custom", "path", "guide", "phase"].includes(field)) {
            expect(next.key, field).toBe(first.key);
          }
        }
      }),
  );

  it.effect("changes with the web build that draws the page", () =>
    Effect.gen(function* () {
      const before = yield* key(base, { show: { kind: "frame", frame: "glance" } });
      const after = yield* key(
        base,
        { show: { kind: "frame", frame: "glance" } },
        pages(),
        "newer",
      );
      expect(after.key).not.toBe(before.key);
    }),
  );

  it.effect("changes once an HTTP response outlives its lifetime", () =>
    Effect.gen(function* () {
      const snapshot = notebook([{ id: "orders", output: fetched }]);
      const fresh = yield* key(snapshot, { show: { kind: "cell", cell: "orders" } });
      yield* TestClock.adjust("9 minutes");
      expect(
        (yield* key(snapshot, { show: { kind: "cell", cell: "orders" } })).key,
      ).toBe(fresh.key);
      yield* TestClock.adjust("2 minutes");
      expect(
        (yield* key(snapshot, { show: { kind: "cell", cell: "orders" } })).key,
      ).not.toBe(fresh.key);
    }),
  );
});

describe("a picture whose data did not load", () => {
  it.effect("says what is missing and draws again", () => {
    const browser = pages();
    let failing = true;
    return Effect.gen(function* () {
      const renderer = yield* Render.Service;
      const draw = renderer.render({
        target: { host: "h", notebook: "n" },
        snapshot: fixture,
        request: { show: { kind: "cell", cell: "notes" } },
      });
      const partial = yield* draw;
      expect(partial.metadata).toMatchObject({ partial: true, cached: false });
      expect(partial.metadata.notes.join(" ")).toContain(
        "Part of the picture could not load: the host answered 502 to a table's query.",
      );
      failing = false;
      const whole = yield* draw;
      expect(whole.metadata).toMatchObject({ partial: false, cached: false });
      expect((yield* draw).metadata.cached).toBe(true);
      expect(browser.drawn).toHaveLength(2);
    }).pipe(
      Effect.provide(
        drawingIn((page, options) =>
          Effect.map(browser.page(page, options), (image) => ({
            ...image,
            missing: failing ? ["the host answered 502 to a table's query"] : [],
          })),
        ),
      ),
    );
  });

  it.effect("is not kept as html when the server could not read a table", () =>
    Effect.gen(function* () {
      const renderer = yield* Render.Service;
      const draw = renderer.render({
        target: { host: "h", notebook: "n" },
        snapshot: table(["mori.relation.query"]),
        request: { show: { kind: "cell", cell: "sales", format: "html" } },
      });
      const partial = yield* draw;
      expect(partial.metadata).toMatchObject({ partial: true, cached: false });
      expect((yield* draw).metadata.cached).toBe(false);
    }).pipe(Effect.provide(RenderLive)),
  );
});

describe("a time in a picture", () => {
  const show = { kind: "cell", cell: "orders" } as const;
  const snapshot = notebook([{ id: "orders", output: fetched }]);
  const target = { host: "h", notebook: "n" };

  it.effect("is written in the zone of whoever looks", () =>
    Effect.gen(function* () {
      const renderer = yield* Render.Service;
      const text = (zone: string) =>
        Effect.map(
          renderer.render({
            target,
            snapshot,
            request: { show: { ...show, format: "html" }, zone },
          }),
          ({ data }) => new TextDecoder().decode(data),
        );
      expect(yield* text("Asia/Tokyo")).toContain("since 09:10:00");
      expect(yield* text("Europe/Vienna")).toContain("since 01:10:00");
    }).pipe(Effect.provide(RenderLive)),
  );

  it.effect("has the same zone in the page a browser draws", () => {
    const browser = pages();
    return Effect.gen(function* () {
      const renderer = yield* Render.Service;
      yield* renderer.render({
        target,
        snapshot,
        request: { show, zone: "Asia/Tokyo" },
      });
      expect(browser.drawn).toMatchObject([{ zone: "Asia/Tokyo" }]);
      expect(browser.drawn[0]?.html).toContain("since 09:10:00");
    }).pipe(Effect.provide(drawingIn(browser.page)));
  });

  it("keeps the machine's zone once a worker moved the process to UTC", async () => {
    const before = process.env.TZ;
    try {
      process.env.TZ = "Asia/Tokyo";
      vi.resetModules();
      const Scene = await import("../src/Scene.ts");
      process.env.TZ = "UTC";
      const scene = await Effect.runPromise(
        Scene.of({ target, snapshot, request: { show } }, new Date(0)),
      );
      expect(scene.clock.zone).toBe("Asia/Tokyo");
    } finally {
      if (before === undefined) {
        delete process.env.TZ;
      } else {
        process.env.TZ = before;
      }
    }
  });
});

describe("a render nobody waits for", () => {
  it.effect("stops when its last request leaves, and not before", () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const stopped = yield* Deferred.make<void>();
      const renderer = Context.get(
        yield* Layer.build(
          drawingIn(() =>
            Effect.andThen(Deferred.succeed(started, undefined), Effect.never).pipe(
              Effect.onInterrupt(() => Deferred.succeed(stopped, undefined)),
            ),
          ),
        ),
        Render.Service,
      );
      const draw = renderer.render({
        target: { host: "h", notebook: "n" },
        snapshot: framed(400),
        request: { show: { kind: "frame", frame: "glance" } },
      });
      const first = yield* Effect.forkChild(draw);
      yield* Deferred.await(started);
      const second = yield* Effect.forkChild(draw);
      for (let round = 0; round < 50; round++) {
        yield* Effect.yieldNow;
      }
      yield* Fiber.interrupt(first);
      expect(yield* Deferred.isDone(stopped)).toBe(false);
      yield* Fiber.interrupt(second);
      expect(yield* Deferred.isDone(stopped)).toBe(true);
    }).pipe(Effect.provide(Gateway.layer({ origin: "http://127.0.0.1:9" }))),
  );
});
