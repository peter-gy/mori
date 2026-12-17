import { describe, expect, it } from "vite-plus/test";
import { UiSchema } from "effect/ui";
import { Html, HtmlServer } from "effect/ui/html";
import { Effect, Schema } from "effect";
import * as Chart from "../src/Chart.ts";
import { sx } from "../src/sx.ts";
import { darkPalette, lightPalette } from "../src/tokens.ts";

describe("@mori/design tokens and StyleX bridge", () => {
  it("keeps Chart light and dark palettes aligned with @mori/design/Tokens", () => {
    expect(Chart.light.ink).toBe(lightPalette.ink);
    expect(Chart.light.text).toBe(lightPalette.inkBody);
    expect(Chart.light.muted).toBe(lightPalette.inkMuted);
    expect(Chart.light.grid).toBe(lightPalette.hairline);
    expect(Chart.light.paper).toBe(lightPalette.surface);

    expect(Chart.dark.ink).toBe(darkPalette.ink);
    expect(Chart.dark.text).toBe(darkPalette.inkBody);
    expect(Chart.dark.muted).toBe(darkPalette.inkMuted);
    expect(Chart.dark.grid).toBe(darkPalette.hairline);
    expect(Chart.dark.paper).toBe(darkPalette.surface);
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
