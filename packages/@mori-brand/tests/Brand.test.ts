import * as NodeFs from "node:fs/promises";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html, HtmlServer } from "effect/ui/html";
import * as Clearing from "../src/Clearing.ts";
import { files, pictures } from "../src/Files.ts";
import * as Brand from "../src/index.ts";

/** How far each tree reaches in from the edge, as distances from the center. */
const tips = (pixels: number) =>
  [...Clearing.outline(pixels).matchAll(/M([\d.]+) ([\d.]+)/g)].map(([, x, y]) =>
    Math.hypot(Number(x) - 32, Number(y) - 32),
  );

const page = (view: "Mark" | "Lockup" | "Stacked", options: Brand.Options) =>
  HtmlServer.renderToHtml(
    Html.component({
      name: "Sample",
      props: Schema.Struct({}),
      model: Schema.Null,
      message: UiSchema.TaggedEnum({}),
    }).make({
      init: () => null,
      update: {},
      view: (h) => h.div.children(Brand[view](h, options)),
    }),
    {},
  );

describe("the clearing", () => {
  it.each([16, 40, 200])("leaves a round opening at %i pixels", (pixels) => {
    const distances = tips(pixels);

    expect(distances.length).toBeGreaterThan(8);
    expect(Math.max(...distances) - Math.min(...distances)).toBeLessThan(0.02);
  });

  it("has fewer trees when it is small", () => {
    expect(tips(16).length).toBeLessThan(tips(40).length);
    expect(tips(40).length).toBeLessThan(tips(200).length);
  });

  it.each([16, 40, 200])("stays inside its square at %i pixels", (pixels) => {
    const values = (Clearing.outline(pixels).match(/[\d.-]+/g) ?? []).map(Number);

    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeLessThanOrEqual(64);
  });
});

describe("the components", () => {
  it.effect("name the logo when they carry a label", () =>
    Effect.gen(function* () {
      const { html } = yield* page("Lockup", { label: "mori" });

      expect(html).toContain('role="img"');
      expect(html).toContain('aria-label="mori"');
      expect(html).not.toContain("aria-hidden");
    }),
  );

  it.effect("stay silent beside a name", () =>
    Effect.gen(function* () {
      const { html } = yield* page("Mark", {});

      expect(html).toContain('aria-hidden="true"');
      expect(html).not.toContain('role="img"');
    }),
  );

  it.effect("thicken the letters when they are small", () =>
    Effect.gen(function* () {
      expect((yield* page("Lockup", { size: 20 })).html).toContain("stroke-width");
      expect((yield* page("Lockup", { size: 96 })).html).not.toContain("stroke-width");
    }),
  );
});

it("keeps the files in assets as the package draws them", async () => {
  const directory = new URL("../assets/", import.meta.url);

  expect((await NodeFs.readdir(directory)).toSorted()).toEqual(
    [...Object.keys(files), ...Object.keys(pictures)].toSorted(),
  );
  for (const [name, text] of Object.entries(files)) {
    expect(await NodeFs.readFile(new URL(name, directory), "utf8"), name).toBe(text);
  }
  for (const [name, { width }] of Object.entries(pictures)) {
    // A PNG starts with its signature and a header that holds its width and height.
    const png = await NodeFs.readFile(new URL(name, directory));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)], name).toEqual([width, width]);
  }
});
