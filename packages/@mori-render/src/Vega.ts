/**
 * Draws Vega and Vega-Lite specs, as marimo sends Altair charts, to SVG.
 *
 * The spec compiles with Vega-Lite when it is one, and a headless Vega view renders it
 * to an SVG document that names the chart in its `<title>` and `<desc>`. Data comes
 * only from the spec's own values: the loader refuses every URL and file, so a chart
 * never reaches the network or the disk. Text uses mori's faces, which the SVG names.
 *
 * @example
 * ```ts
 * import * as Vega from "@mori/render/Vega";
 *
 * const svg = await Vega.svg({
 *   mimetype: "application/vnd.vegalite.v5+json",
 *   data: JSON.stringify({ mark: "bar", data: { values: [{ a: 1 }] }, encoding: {} }),
 * });
 * ```
 *
 * @module
 */
import * as Chart from "@mori/design/Chart";
import type * as Snapshot from "@mori/view/Snapshot";
import type { Spec as VegaSpec } from "vega";
import type { TopLevelSpec as LiteSpec } from "vega-lite";

/** Whether media is a Vega or Vega-Lite spec. */
export const matches = ({ mimetype }: Pick<Snapshot.Media, "mimetype">) =>
  /^application\/vnd\.vega(lite)?\.v\d+\+json$/.test(mimetype);

const lite = (mimetype: string) => mimetype.startsWith("application/vnd.vegalite");

const escape = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** The spec's title and description, which become the SVG's own. */
function labels(spec: unknown) {
  if (typeof spec !== "object" || spec === null) {
    return {};
  }
  const record = spec as { readonly title?: unknown; readonly description?: unknown };
  const title =
    typeof record.title === "string"
      ? record.title
      : typeof record.title === "object" &&
          record.title !== null &&
          "text" in record.title &&
          typeof record.title.text === "string"
        ? record.title.text
        : undefined;
  const description =
    typeof record.description === "string" ? record.description : undefined;
  return { title, description };
}

// SAFETY: the host sent this JSON as a Vega or Vega-Lite spec, and both compilers
// validate what they read and throw on anything else.
// @ts-expect-error A parsed JSON value stands for the spec the compiler checks.
const liteSpec = (value: unknown): LiteSpec => value;
// @ts-expect-error A parsed JSON value stands for the spec the compiler checks.
const vegaSpec = (value: unknown): VegaSpec => value;

/** Every data load and URL check a chart asks for fails: a chart reads only its spec. */
const refuse = () =>
  Promise.reject(new Error("A chart reads only the data its spec holds."));

const { axis, grid, ink, muted, series, text } = Chart.light;

/** mori's faces and chart colors, which a chart uses wherever its spec names none. */
const config = {
  font: "Inter, system-ui, sans-serif",
  background: "transparent",
  title: { color: ink, subtitleColor: muted },
  axis: {
    domainColor: axis,
    tickColor: axis,
    gridColor: grid,
    labelColor: muted,
    titleColor: text,
  },
  legend: { labelColor: muted, titleColor: text },
  range: { category: [...series] },
};

/** Vega-Lite's config adds a single series' color and the plot's frame. */
const liteConfig = {
  ...config,
  header: { labelColor: text, titleColor: text },
  view: { stroke: grid },
  mark: { color: series[0] },
};

/** Renders a Vega or Vega-Lite spec to an SVG document. Fails on an invalid spec. */
export async function svg(
  media: Pick<Snapshot.Media, "mimetype" | "data">,
): Promise<string> {
  const [vega, vegaLite] = await Promise.all([import("vega"), import("vega-lite")]);
  const parsed: unknown = JSON.parse(media.data);
  const spec: VegaSpec = lite(media.mimetype)
    ? vegaLite.compile(liteSpec(parsed), { config: liteConfig }).spec
    : vegaSpec(parsed);
  const loader = vega.loader();
  loader.load = refuse;
  loader.sanitize = refuse;
  const view = new vega.View(
    vega.parse(spec, lite(media.mimetype) ? undefined : config),
    {
      renderer: "none",
      loader,
    },
  );
  try {
    const drawn = await view.toSVG();
    const { title, description } = labels(parsed);
    const named = [
      title === undefined ? "" : `<title>${escape(title)}</title>`,
      description === undefined ? "" : `<desc>${escape(description)}</desc>`,
    ].join("");
    return drawn.replace(/<svg\b[^>]*>/, (root) => `${root}${named}${Chart.style}`);
  } finally {
    view.finalize();
  }
}
