import { describe, expect, it } from "vite-plus/test";
import { UiSchema } from "effect/ui";
import { Html, HtmlServer } from "effect/ui/html";
import { Effect, Schema } from "effect";
import * as Chart from "../src/Chart.ts";
import { sx } from "../src/sx.ts";
import { darkPalette, lightPalette } from "../src/tokens.ts";

describe("@mori/design tokens and StyleX bridge", () => {
  it("draws charts on the app's surfaces, in its text colors by night", () => {
    expect(Chart.light.paper).toBe(lightPalette.surface);
    expect(Chart.dark.ink).toBe(darkPalette.ink);
    expect(Chart.dark.text).toBe(darkPalette.inkBody);
    expect(Chart.dark.muted).toBe(darkPalette.inkMuted);
    expect(Chart.dark.grid).toBe(darkPalette.hairline);
    expect(Chart.dark.paper).toBe(darkPalette.surface);
  });

  it("gives a drawing in the light theme's published colors its dark ones", () => {
    // Documents hold these values, so another value here would leave their charts dark.
    for (const color of ["#0f2a23", "#38433e", "#68736d", "#b4beb7", "#e6ebe6"]) {
      expect(Chart.stylesheet).toContain(`[fill="${color}"]`);
    }
  });

  it("merges StyleX classes and inline styles without clobbering existing attributes", async () => {
    const Msg = UiSchema.TaggedEnum({});
    const Sample = Html.component({
      name: "SxSample",
      props: Schema.Struct({}),
      model: Schema.Null,
      message: Msg,
    }).make({
      init: () => null,
      update: {},
      view: (h) =>
        sx(h.div.class("base-class").style({ position: "fixed" }), {
          class: "x1 x2",
          style: "--x-gap:8px",
        }).children("Merged"),
    });

    const rendered = await Effect.runPromise(HtmlServer.renderToHtml(Sample, {}));
    expect(rendered.html).toContain('class="base-class x1 x2"');
    expect(rendered.html).toContain("position:fixed");
    expect(rendered.html).toContain("--x-gap:8px");
  });
});
