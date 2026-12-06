/**
 * Reads what an SVG document says about itself without a DOM: its `<title>`,
 * `<desc>`, the kind of drawing its root names, and the pixel size of its root.
 *
 * The web reads these in the browser and the renderer reads them on a server, so both
 * call the same scanner and give the same `<img>` the same `alt`, description, and
 * size. The scan reads only the document's head, where SVG writers put the root and
 * its labels, so a large plot costs no more than a small one.
 *
 * @example
 * ```ts
 * import * as Svg from "@mori/render/Svg";
 *
 * Svg.metadata('<svg width="120" height="40"><title>Cups by hour</title></svg>');
 * // { title: "Cups by hour", width: 120, height: 40 }
 * ```
 *
 * @module
 */
import * as Chart from "@mori/design/Chart";

/** What an SVG root declares about itself. */
export interface Metadata {
  /** The text of the root's own `<title>`, or its `aria-label`, whitespace collapsed. */
  readonly title?: string;
  /** The text of the root's own `<desc>`, whitespace collapsed. */
  readonly description?: string;
  /** What the drawing is, such as "bar chart", from the root's `aria-roledescription`. */
  readonly kind?: string;
  /** The root's `width`, when it and `height` are plain pixel lengths. */
  readonly width?: number;
  readonly height?: number;
}

type Mutable = { -readonly [K in keyof Metadata]: Metadata[K] };

/** How much of the document the scan reads. */
export const headLimit = 16 * 1024;

const named = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
  ["nbsp", "\u00a0"],
  ["middot", "\u00b7"],
  ["ndash", "\u2013"],
  ["mdash", "\u2014"],
  ["hellip", "\u2026"],
  ["times", "\u00d7"],
  ["deg", "\u00b0"],
  ["rarr", "\u2192"],
  ["larr", "\u2190"],
]);

/** Text with its character references replaced by the characters they name. */
export const decodeText = (text: string) =>
  text.replaceAll(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (reference, body: string) => {
    if (body.startsWith("#")) {
      const code =
        body[1] === "x" || body[1] === "X"
          ? Number.parseInt(body.slice(2), 16)
          : Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10_ff_ff
        ? String.fromCodePoint(code)
        : reference;
    }
    return named.get(body.toLowerCase()) ?? reference;
  });

const pixels = (value: string | undefined) =>
  value !== undefined && /^\s*\d+(\.\d+)?\s*(px)?\s*$/.test(value)
    ? Math.round(Number.parseFloat(value))
    : undefined;

const attribute = (tag: string, name: string) =>
  new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i")
    .exec(tag)
    ?.slice(1)
    .find((value) => value !== undefined);

/** One token of markup: a tag, a comment or declaration, or text. */
const token =
  /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[!?][^>]*>|<(\/?)([a-zA-Z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^'">])*?)(\/?)>|[^<]+|</g;

/**
 * The title, description, and size an SVG document's root declares.
 *
 * Only `<title>` and `<desc>` that are direct children of the root count, as SVG
 * defines them for the document as a whole. A document whose root isn't `<svg>`
 * declares nothing.
 */
export function metadata(document: string): Metadata {
  const head = document.slice(0, headLimit);
  let depth = 0;
  let root: string | undefined;
  let capture: { tag: "title" | "desc"; depth: number; text: string } | undefined;
  const found = new Map<"title" | "desc", string>();

  for (const match of head.matchAll(token)) {
    const [whole, cdata, closing, name, , selfClosing] = match;
    if (name === undefined) {
      if (
        capture !== undefined &&
        !whole.startsWith("<!--") &&
        !whole.startsWith("<?")
      ) {
        capture.text += cdata ?? (whole.startsWith("<!") ? "" : decodeText(whole));
      }
      continue;
    }
    const local = name.toLowerCase().replace(/^svg:/, "");
    if (closing === "/") {
      if (capture !== undefined && depth === capture.depth && local === capture.tag) {
        const text = capture.text.trim().replaceAll(/\s+/g, " ");
        if (!found.has(capture.tag)) {
          found.set(capture.tag, text);
        }
        capture = undefined;
      }
      depth = Math.max(0, depth - 1);
      if (depth === 0 && root !== undefined) {
        break;
      }
      continue;
    }
    if (root === undefined) {
      if (local !== "svg") {
        return {};
      }
      root = whole;
    } else if (
      capture === undefined &&
      depth === 1 &&
      (local === "title" || local === "desc") &&
      !found.has(local)
    ) {
      capture = { tag: local, depth: 2, text: "" };
    }
    if (selfClosing !== "/") {
      depth += 1;
    }
  }

  if (root === undefined) {
    return {};
  }
  const width = pixels(attribute(root, "width"));
  const height = pixels(attribute(root, "height"));
  const declared: Mutable = {};
  // A chart that labels its root with `aria-label` instead of a `<title>` names itself there.
  const label = attribute(root, "aria-label");
  const title =
    found.get("title") ??
    (label === undefined
      ? undefined
      : decodeText(label).trim().replaceAll(/\s+/g, " "));
  const description = found.get("desc");
  const kind = attribute(root, "aria-roledescription")?.trim();
  if (kind) {
    declared.kind = decodeText(kind);
  }
  if (title) {
    declared.title = title;
  }
  if (description) {
    declared.description = description;
  }
  if (width !== undefined && height !== undefined) {
    declared.width = width;
    declared.height = height;
  }
  return declared;
}

/**
 * The single `<svg>` element an HTML fragment consists of, or undefined when it holds
 * anything else. Python and JavaScript charts often arrive as HTML that is only an
 * inline SVG, which renders as an image without a frame. The image carries
 * `@mori/design/Chart`'s stylesheet, as the frame it stands in for does, so its
 * theme colors follow the reader's theme.
 */
export function only(html: string): string | undefined {
  const trimmed = html.trim();
  if (!/^<svg[\s>]/i.test(trimmed) || !/<\/svg>$/i.test(trimmed)) {
    return undefined;
  }
  // A second root, or markup an image can't show, keeps it HTML.
  if (/<foreignObject[\s/>]/i.test(trimmed) || /<script[\s>]/i.test(trimmed)) {
    return undefined;
  }
  let depth = 0;
  for (const match of trimmed.matchAll(/<(\/?)svg\b[^>]*?(\/?)>/gi)) {
    if (match[1] === "/") {
      depth -= 1;
      if (depth === 0 && match.index + match[0].length !== trimmed.length) {
        return undefined;
      }
    } else if (match[2] !== "/") {
      depth += 1;
    }
  }
  if (depth !== 0) {
    return undefined;
  }
  const rooted = /\sxmlns\s*=/.test(trimmed.slice(0, trimmed.indexOf(">")))
    ? trimmed
    : trimmed.replace(/^<svg/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  return rooted.includes(Chart.stylesheet)
    ? rooted
    : rooted.replace(/^<svg\b[^>]*>/i, (root) => root + Chart.style);
}

/** An `@media (prefers-color-scheme: …)` rule's opening, up to its brace. */
const schemeRule = /@media\s*\(\s*prefers-color-scheme\s*:\s*(light|dark)\s*\)\s*\{/gi;

/**
 * The document with every `@media (prefers-color-scheme: …)` rule resolved for
 * `theme`: the rules for that theme apply unconditionally, and the others are gone.
 *
 * A rasterizer without CSS media queries, such as resvg, then draws the theme it is
 * asked for, as a browser emulating that `prefers-color-scheme` would.
 *
 * @example
 * ```ts
 * import * as Svg from "@mori/render/Svg";
 *
 * Svg.scheme("<svg><style>@media (prefers-color-scheme: dark){rect{fill:#000}}</style></svg>", "dark");
 * // "<svg><style>rect{fill:#000}</style></svg>"
 * ```
 */
export function scheme(document: string, theme: "light" | "dark"): string {
  let resolved = "";
  let from = 0;
  schemeRule.lastIndex = 0;
  for (
    let match = schemeRule.exec(document);
    match !== null;
    match = schemeRule.exec(document)
  ) {
    const open = match.index + match[0].length;
    let depth = 1;
    let close = open;
    while (close < document.length && depth > 0) {
      const char = document[close];
      depth += char === "{" ? 1 : char === "}" ? -1 : 0;
      close += 1;
    }
    if (depth > 0) {
      break;
    }
    const rules = document.slice(open, close - 1);
    resolved +=
      document.slice(from, match.index) +
      (match[1]?.toLowerCase() === theme ? rules : "");
    from = close;
    schemeRule.lastIndex = close;
  }
  return resolved + document.slice(from);
}
