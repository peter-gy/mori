/**
 * SVG renders against golden images. resvg draws with the faces this package ships and
 * no system fonts, so a render looks the same on every machine up to anti-aliasing,
 * which the tolerance allows for. Set `MORI_GOLDEN=write` to write the images again
 * after a change that is meant to change them.
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import { PNG } from "pngjs";
import { Effect } from "effect";
import * as Raster from "../src/Raster.ts";

const golden = (name: string) =>
  NodePath.join(import.meta.dirname, "golden", `${name}.png`);

/** A Lua scene, as `draw.canvas` writes one: shapes, a gradient, and text in Inter. */
const scene = `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="200" viewBox="0 0 360 200" font-family="Inter,system-ui,sans-serif" font-size="12"><title>Dusk</title><defs><linearGradient id="sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#111a4a"/><stop offset="1" stop-color="#167e6c"/></linearGradient></defs><rect width="360" height="200" fill="url(#sky)"/><circle cx="80" cy="70" r="18" fill="#f5c542"/><path d="M0 170 Q 90 130 180 160 T 360 150 V 200 H 0 Z" fill="#0b3b2e"/><text x="20" y="190" fill="#ffffff" font-weight="600">Fireflies at dusk</text><text x="250" y="30" fill="#e4e7f3" font-family="JetBrains Mono,monospace">t = 4.2 s</text></svg>`;

/** A chart, as `chart.bar` draws one: axes, bars, and labels. */
const chart = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" font-family="system-ui,sans-serif" font-size="11"><text x="40" y="16" font-size="13" font-weight="600" fill="#111a4a">Cups by hour</text><line x1="40" y1="150" x2="300" y2="150" stroke="#d8dae0"/>${[
  40, 78, 30, 22, 46,
]
  .map(
    (cups, index) =>
      `<rect x="${52 + index * 50}" y="${150 - cups * 1.5}" width="30" height="${cups * 1.5}" fill="#167e6c"/><text x="${58 + index * 50}" y="166" fill="#6f737d">${8 + index}</text>`,
  )
  .join("")}</svg>`;

/** The share of pixels whose color differs by more than a few levels. */
function differs(a: PNG, b: PNG) {
  let count = 0;
  for (let at = 0; at < a.data.length; at += 4) {
    const delta =
      Math.abs((a.data[at] ?? 0) - (b.data[at] ?? 0)) +
      Math.abs((a.data[at + 1] ?? 0) - (b.data[at + 1] ?? 0)) +
      Math.abs((a.data[at + 2] ?? 0) - (b.data[at + 2] ?? 0));
    if (delta > 24) {
      count += 1;
    }
  }
  return count / (a.width * a.height);
}

const check = (name: string, svg: string) =>
  Effect.gen(function* () {
    const raster = yield* Raster.Service;
    const image = yield* raster.svg(svg, {
      width: 720,
      scale: 2,
      theme: "light",
      offset: 0,
    });
    if (process.env.MORI_GOLDEN === "write") {
      yield* Effect.promise(() => NodeFs.writeFile(golden(name), image.png));
    }
    const drawn = PNG.sync.read(Buffer.from(image.png));
    const expected = PNG.sync.read(
      yield* Effect.promise(() => NodeFs.readFile(golden(name))),
    );
    expect([drawn.width, drawn.height]).toEqual([expected.width, expected.height]);
    expect(differs(drawn, expected)).toBeLessThan(0.005);
  }).pipe(Effect.provide(Raster.layerSvg));

describe("SVG renders against golden images", () => {
  it.effect("draws a scene with its gradient and both faces", () =>
    check("scene", scene),
  );
  it.effect("draws a bar chart with its labels", () => check("chart", chart));
});
