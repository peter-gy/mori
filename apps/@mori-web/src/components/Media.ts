/**
 * Renders what a cell produced without letting the host's markup act on this page.
 *
 * HTML, and the HTML marimo sends for `mo.md` under `text/markdown`, renders in an
 * iframe whose `sandbox` leaves out `allow-same-origin`, so its document has an
 * opaque origin. The frame is created once its place comes near the visible part of
 * the pane, so a long notebook holds frames only for the outputs someone reaches. It can't read this page, its session token in `sessionStorage`, or
 * call the gateway as this tab, which refuses the `null` origin such a frame sends.
 * SVG and other images render as `<img>`, which never runs script, Markdown text
 * through `effect/ui`'s parser, which keeps raw HTML as text, JSON indented, and
 * other text as it came.
 *
 * @module
 */
import { Component, Mount } from "effect/ui";
import type { Html } from "effect/ui/html";
import { Markdown, MarkdownParser } from "effect/ui/html";
import type { Accepted, Target } from "@mori/view/Notebook";
import type * as Snapshot from "@mori/view/Snapshot";
import * as Table from "@mori/view/Table";
import { Effect, Option, Schema, Stream } from "effect";
import { near } from "./Approach.ts";
import { RelationTable } from "./relation/RelationTable.ts";
import "./media.css";

const blocked =
  "script, iframe, object, embed, frame, frameset, base, meta, link, noscript, template";
const urlAttributes = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "xlink:href",
  "srcdoc",
  "poster",
]);

// The frame can't see the page's styles, so this mirrors `md-prose` from
// `@mori/design` for prose, and draws tables as a ledger of hairlines.
const sheet = `
html { display: flow-root; color: #3b3e47; font: 15px/1.65 "Inter Variable", Inter, system-ui, sans-serif; font-feature-settings: "cv11"; -webkit-font-smoothing: antialiased; }
body { margin: 0; overflow-x: auto; }
* { max-width: 100%; }
body > :first-child, body > :first-child > :first-child { margin-top: 0; }
body > :last-child, body > :last-child > :last-child { margin-bottom: 0; }
h1, h2, h3, h4 { color: #111a4a; font-weight: 600; letter-spacing: -0.015em; line-height: 1.2; margin: 1.3em 0 0.4em; text-wrap: balance; }
h1 { font-size: 26px; letter-spacing: -0.022em; } h2 { font-size: 20px; } h3 { font-size: 16px; } h4 { font-size: 15px; }
p, ul, ol { margin: 0.6em 0; max-width: 640px; text-wrap: pretty; }
ul, ol { padding-left: 1.3em; }
strong { color: #111a4a; font-weight: 600; }
code, pre, kbd { font-family: "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace; font-feature-settings: normal; }
code { padding: 0.1em 0.3em; border-radius: 4px; background: #f7f8fa; color: #167e6c; font-size: 0.86em; }
pre { margin: 0.6em 0; padding: 10px 14px; border-radius: 6px; background: #f7f8fa; font-size: 13px; line-height: 20px; overflow-x: auto; }
pre code { padding: 0; background: none; color: #353a46; font-size: inherit; }
table { display: block; width: max-content; overflow-x: auto; border-collapse: collapse; font-variant-numeric: tabular-nums; margin: 2px 0; font-size: 12.5px; line-height: 1.4; }
th, td { padding: 6px 16px 6px 0; border-bottom: 1px solid #eef0f3; text-align: left; white-space: nowrap; }
th:last-child, td:last-child { padding-right: 0; }
thead th { border-bottom-color: #d8dae0; color: #6f737d; font-size: 11.5px; font-weight: 500; white-space: normal; text-wrap: balance; }
td { color: #023247; font-family: "JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace; font-size: 12px; font-feature-settings: normal; }
tr:last-child td { border-bottom: 0; }
a { color: #111a4a; text-decoration-color: #d8dae0; text-underline-offset: 3px; }
summary { width: max-content; color: #6f737d; font-size: 12px; cursor: pointer; }
img, svg { height: auto; }
.mori-placeholder { display: inline-flex; gap: 6px; align-items: center; padding: 6px 10px; border-radius: 6px; background: #f7f8fa; color: #6f737d; font-size: 12px; box-shadow: inset 0 0 0 1px #e9eaee; }
@media (prefers-color-scheme: dark) {
  html { color: #c2c6d2; }
  h1, h2, h3, h4, strong, a { color: #e4e7f3; }
  a { text-decoration-color: #353b48; }
  code { background: #1e222b; color: #62d2a8; }
  pre { background: #11141b; }
  pre code { color: #c9ced9; }
  th, td { border-bottom-color: #272c37; }
  thead th { border-bottom-color: #353b48; color: #8f95a5; }
  td { color: #9fd6e8; }
  summary { color: #8f95a5; }
  .mori-placeholder { background: #1e222b; color: #8f95a5; box-shadow: inset 0 0 0 1px #272c37; }
}
`;

/**
 * The frame's policy. Only the script carrying this frame's nonce runs, so the host's
 * scripts, event handler attributes, and `javascript:` URLs don't, and nothing loads
 * from the network.
 */
const policy = (nonce: string) =>
  [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    "style-src 'unsafe-inline'",
    "img-src data: blob:",
    "media-src data: blob:",
    "font-src data:",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");

/**
 * Reports the document's height to the page whenever it changes, and whether the
 * pointer is over the document.
 *
 * A frame with an opaque origin can't be measured from outside, so the frame measures
 * itself. Chromium can run such a frame in a process of its own, and then the page
 * loses its hover while the pointer is over the frame, so the frame reports the
 * pointer moving over it, at most every 100 ms, and leaving it. The sandbox allows
 * scripts only for this one, which the policy pins by nonce. It captures the root and
 * the parent before the host's markup is parsed, so markup that shadows `document` or
 * `window` properties by name can't redirect it.
 */
const reporter = `(() => {
  const root = document.documentElement;
  const target = parent;
  let last = -1;
  new ResizeObserver(() => {
    const height = Math.ceil(root.getBoundingClientRect().height);
    if (height !== last) {
      last = height;
      target.postMessage({ height }, "*");
    }
  }).observe(root);
  let moved = -Infinity;
  root.addEventListener("pointermove", () => {
    const now = performance.now();
    if (now - moved > 100) {
      moved = now;
      target.postMessage({ pointer: true }, "*");
    }
  }, { passive: true });
  root.addEventListener("pointerleave", () => {
    moved = -Infinity;
    target.postMessage({ pointer: false }, "*");
  });
})();`;

/** Parses in a template so output resources stay inert before the frame policy applies. */
function sanitize(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  const parsed = template.content;

  for (const element of parsed.querySelectorAll(blocked)) {
    element.remove();
  }

  for (const element of parsed.querySelectorAll("*")) {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim().toLowerCase();

      if (
        name.startsWith("on") ||
        (urlAttributes.has(name) &&
          (value.startsWith("javascript:") || value.startsWith("data:text/html")))
      ) {
        element.removeAttribute(attribute.name);
      }
    }

    // A link opens in a tab of its own rather than replacing the output.
    if (element.tagName.toLowerCase() === "a" && element.hasAttribute("href")) {
      element.setAttribute("target", "_blank");
      element.setAttribute("rel", "noopener noreferrer");
    }

    if (
      element.tagName.toLowerCase().startsWith("marimo-") &&
      element.textContent.trim() === "" &&
      element.children.length === 0
    ) {
      const placeholder = parsed.ownerDocument.createElement("span");
      placeholder.className = "mori-placeholder";
      placeholder.textContent = `Interactive ${element.tagName.toLowerCase().replace("marimo-", "")} · open in marimo to use it`;
      element.replaceWith(placeholder);
    }
  }

  return template.innerHTML;
}

/** The frame's whole document: the policy first, then the reporter, then the output. */
function frameDocument(html: string, nonce: string): string {
  const body = sanitize(html);

  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy(nonce)}"><meta name="referrer" content="no-referrer"><meta name="color-scheme" content="light dark"><style>${sheet}</style><script nonce="${nonce}">${reporter}</script></head><body>${body}</body></html>`;
}

/** The tallest a frame grows, so content sized by the frame's own height settles. */
const maxHeight = 4000;

const FrameSize = Schema.Struct({ height: Schema.Finite });
const decodeFrameSize = Schema.decodeUnknownOption(FrameSize);
const FramePointer = Schema.Struct({ pointer: Schema.Boolean });
const decodeFramePointer = Schema.decodeUnknownOption(FramePointer);

/** The height a frame's reporter sends in `event`, clamped, or undefined for any other message. */
const reported = (event: MessageEvent) => {
  const size = decodeFrameSize(event.data);
  return Option.isSome(size)
    ? Math.min(Math.max(Math.ceil(size.value.height), 0), maxHeight)
    : undefined;
};

const randomNonce = () =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

/**
 * The height each document last reported, by a hash of its HTML. A frame mounted again
 * for the same output, as when a pane switches views or a notebook opens again, starts
 * at that height rather than one line tall.
 */
const heights = new Map<number, number>();

/** FNV-1a over the HTML's UTF-16 code units. */
const hashOf = (html: string) => {
  let hash = 0x81_1c_9d_c5;
  for (let index = 0; index < html.length; index++) {
    hash = Math.imul(hash ^ html.charCodeAt(index), 0x01_00_01_93);
  }
  return hash >>> 0;
};

const remember = (html: string | undefined, height: number) => {
  if (html === undefined) {
    return;
  }
  const key = hashOf(html);
  heights.delete(key);
  heights.set(key, height);
  if (heights.size > 500) {
    heights.delete(heights.keys().next().value ?? key);
  }
};

const createFrame = () => {
  const frame = document.createElement("iframe");
  frame.className = "media media-html";
  frame.title = "Cell output";
  frame.setAttribute(
    "sandbox",
    "allow-scripts allow-popups allow-popups-to-escape-sandbox",
  );
  frame.referrerPolicy = "no-referrer";
  return frame;
};

/** How long a loaded replacement waits for its reporter before it shows anyway. */
const settleAfterLoad = 400;

/**
 * Creates a sandboxed frame in the node once it comes near the visible part of the
 * pane, loads sanitized HTML into it, and sizes the frame to the height its reporter
 * sends. While the pointer is over the frame shown, the node carries `data-pointer`,
 * which the notebook reads as hover over the cell.
 *
 * New HTML, as a rerun sends, loads into a second, hidden frame laid over the first.
 * The replacement takes the first one's place once it reports its height, so the
 * output never blanks or collapses while the new document loads.
 *
 * `allow-popups-to-escape-sandbox` lets a link the user clicks open as an ordinary
 * tab, while the frame's own document keeps its opaque origin and its policy. The
 * listener takes messages from this output's frames alone and clamps the height, so
 * a frame can't resize another output or grow without bound.
 */
export const RenderFrame = Mount.make(
  "RenderFrame",
  { args: { html: Schema.String } },
  (node: HTMLElement, _args, changes) =>
    Effect.gen(function* () {
      const nonce = randomNonce();
      let frame = createFrame();
      let incoming: HTMLIFrameElement | undefined;
      let fallback: ReturnType<typeof setTimeout> | undefined;
      let html: string | undefined;
      let placed = false;

      const settle = (height: number | undefined) => {
        const next = incoming;
        if (next === undefined) {
          return;
        }
        clearTimeout(fallback);
        if (height !== undefined) {
          next.style.height = `${height}px`;
          remember(html, height);
        }
        // The replacement stays where it loaded: moving a frame in the document
        // loads it again.
        next.removeAttribute("data-incoming");
        frame.remove();
        frame = next;
        incoming = undefined;
      };

      const load = () => {
        if (!placed || html === undefined) {
          return;
        }
        if (frame.srcdoc === "") {
          const known = heights.get(hashOf(html));
          if (known !== undefined) {
            frame.style.height = `${known}px`;
          }
          frame.srcdoc = frameDocument(html, nonce);
          return;
        }
        if (incoming === undefined) {
          const next = createFrame();
          next.setAttribute("data-incoming", "");
          next.style.height = frame.style.height;
          next.addEventListener("load", () => {
            clearTimeout(fallback);
            fallback = setTimeout(() => settle(undefined), settleAfterLoad);
          });
          node.append(next);
          incoming = next;
        }
        incoming.srcdoc = frameDocument(html, nonce);
      };

      const listen = (event: MessageEvent) => {
        if (event.source === null) {
          return;
        }
        const pointer = decodeFramePointer(event.data);
        if (Option.isSome(pointer)) {
          if (event.source === frame.contentWindow) {
            node.toggleAttribute("data-pointer", pointer.value.pointer);
          }
          return;
        }
        const height = reported(event);
        if (height === undefined) {
          return;
        }
        if (incoming !== undefined && event.source === incoming.contentWindow) {
          settle(height);
        } else if (event.source === frame.contentWindow) {
          frame.style.height = `${height}px`;
          remember(html, height);
        }
      };

      // A frame in a process of its own can miss the pointer leaving it, and the page
      // may still count the pointer over whatever it hovered before. Any move the page
      // receives itself is off the frame, so it clears the mark.
      const elsewhere = (event: PointerEvent) => {
        if (node.hasAttribute("data-pointer") && event.target !== frame) {
          node.removeAttribute("data-pointer");
        }
      };

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          globalThis.addEventListener("message", listen);
          document.addEventListener("pointermove", elsewhere, { passive: true });
        }),
        () =>
          Effect.sync(() => {
            clearTimeout(fallback);
            globalThis.removeEventListener("message", listen);
            document.removeEventListener("pointermove", elsewhere);
          }),
      );

      yield* Effect.forkScoped(
        Effect.andThen(
          near(node),
          Effect.sync(() => {
            node.replaceChildren(frame);
            placed = true;
            load();
          }),
        ),
      );

      yield* Stream.runForEach(changes, (next) =>
        Effect.sync(() => {
          html = next.html;
          load();
        }),
      );

      return Component.noop;
    }),
);

const isBase64 = (data: string) => /^[A-Za-z0-9+/=\s]+$/.test(data.slice(0, 200));

// Read the header even for large plots, leaving the drawing in its image context.
// A template parses character references while its contents stay in an inert document.
const svgHeaderLimit = 16 * 1024;
/** An image's size in CSS pixels, as `<img>` width and height attributes. */
type Size = { width?: string; height?: string };
type SvgImage = Size & {
  src: string;
  alt: string;
  "aria-description"?: string;
};
const svgImages = new WeakMap<Snapshot.Media, SvgImage>();

function svgImage(media: Snapshot.Media) {
  const cached = svgImages.get(media);
  if (cached) {
    return cached;
  }
  const encoded = isBase64(media.data) && !media.data.trimStart().startsWith("<");
  const payload = encoded ? media.data.replaceAll(/\s/g, "") : media.data;
  const src = encoded
    ? `data:image/svg+xml;base64,${payload}`
    : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(payload.toWellFormed())}`;
  const attributes: SvgImage = { src, alt: "SVG output" };
  if (typeof document !== "undefined") {
    let header = payload.slice(0, svgHeaderLimit);
    if (encoded) {
      try {
        const bytes = Uint8Array.from(atob(header), (c) => c.charCodeAt(0));
        header = new TextDecoder().decode(bytes);
      } catch {
        header = "";
      }
    }
    Object.assign(attributes, svgSize(header));
    if (header.includes("</title>") || header.includes("</desc>")) {
      const template = document.createElement("template");
      template.innerHTML = header;
      const root = template.content.firstElementChild;
      if (
        root?.namespaceURI === "http://www.w3.org/2000/svg" &&
        root.localName === "svg"
      ) {
        const label = (tag: "title" | "desc") =>
          header.includes(`</${tag}>`) &&
          root
            .querySelector(`:scope > ${tag}`)
            ?.textContent?.trim()
            .replaceAll(/\s+/g, " ");
        const title = label("title");
        const description = label("desc");
        if (title) {
          attributes.alt = title;
        }
        if (description) {
          attributes["aria-description"] = description;
        }
      }
    }
  }
  svgImages.set(media, attributes);
  return attributes;
}

const pixels = (value: string | undefined) =>
  value !== undefined && /^\s*\d+(\.\d+)?\s*(px)?\s*$/.test(value)
    ? String(Math.round(Number.parseFloat(value)))
    : undefined;

/**
 * The size an SVG's root declares in absolute units. Given to the `<img>`, it
 * reserves the image's box before the image decodes, so a replaced chart keeps its
 * place.
 */
function svgSize(header: string): Size {
  const root = /<svg\b[^>]*>/i.exec(header)?.[0] ?? "";
  const attribute = (name: string) =>
    new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`, "i").exec(root)?.[1];
  const width = pixels(attribute("width"));
  const height = pixels(attribute("height"));
  return width !== undefined && height !== undefined ? { width, height } : {};
}

/** A PNG's pixel size from its header, which reserves the image's box as `svgSize` does. */
function imageSize(mimetype: string, data: string): Size {
  if (mimetype !== "image/png") {
    return {};
  }
  try {
    const header = atob(data.slice(0, 32));
    if (!header.startsWith("\u0089PNG")) {
      return {};
    }
    const read = (at: number) =>
      ((header.charCodeAt(at) << 24) |
        (header.charCodeAt(at + 1) << 16) |
        (header.charCodeAt(at + 2) << 8) |
        header.charCodeAt(at + 3)) >>>
      0;
    const width = read(16);
    const height = read(20);
    return width > 0 && height > 0
      ? { width: String(width), height: String(height) }
      : {};
  } catch {
    return {};
  }
}

const pretty = (data: string) => {
  try {
    return JSON.stringify(JSON.parse(data), null, 2);
  } catch {
    return data;
  }
};

/** A cell's output or console media. */
const MediaView = <M>(h: Html.H<M>, media: Snapshot.Media) => {
  const { data, mimetype } = media;

  // marimo sends `mo.md` already rendered, as HTML under `text/markdown`.
  if (
    mimetype === "text/html" ||
    (mimetype === "text/markdown" && data.trimStart().startsWith("<"))
  ) {
    return h.div.class("media media-frame").onMount(RenderFrame({ html: data }));
  }

  if (mimetype === "image/svg+xml") {
    return h.img.class("media media-image").attrs(svgImage(media));
  }

  if (mimetype.startsWith("image/")) {
    return h.img.class("media media-image").attrs({
      src: `data:${mimetype};base64,${data}`,
      alt: "Image output",
      ...imageSize(mimetype, data),
    });
  }

  if (mimetype === "text/markdown") {
    try {
      return Markdown.view(h, MarkdownParser.parseMarkdown(data)).class(
        "media media-markdown md-prose",
      );
    } catch {
      return h.pre.class("media media-text").children(data);
    }
  }

  if (mimetype === "application/json" || mimetype.endsWith("+json")) {
    return h.pre.class("media media-json").children(pretty(data));
  }

  if (mimetype.startsWith("text/")) {
    return h.pre.class("media media-text").children(data);
  }

  return h.p
    .class("media media-other md-caption")
    .children(`${mimetype} output, ${data.length} bytes`);
};

/** Renders a cell's current relation or its ordinary media output. */
export const CellOutputView = <M>(
  h: Html.H<M>,
  target: typeof Target.Type,
  cell: Pick<Snapshot.Cell, "id" | "output" | "label">,
  operations: ReadonlyArray<string>,
  addQuery?: (event: { cell: string; accepted: Accepted }) => M,
  after: string | null = cell.id,
) => {
  if (cell.output === null) {
    return null;
  }
  const data = Table.source(cell.output, operations);
  if (data === null) {
    return MediaView(h, cell.output);
  }
  const props = { target, data, label: cell.label };
  // A rerun that returns the same columns updates the mounted grid, which keeps its
  // column widths, scroll and filters and shows the earlier rows until the new
  // ones load. A result with other columns starts a fresh grid.
  return RelationTable(h, {
    key: JSON.stringify([
      cell.id,
      target.host,
      target.notebook,
      data.source.kind,
      data.columns,
    ]),
    props:
      data.source.kind === "host" && operations.includes("mori.sql.selection")
        ? {
            ...props,
            sqlSelection: {
              after,
              editable: addQuery !== undefined && operations.includes("notebook.edit"),
            },
          }
        : props,
    onEmit: { AddedQueryCell: (event) => addQuery?.(event) },
  });
};

/** One entry an execution wrote: a line of stdout or stderr, or media. */
export const ConsoleEntryView = <M>(h: Html.H<M>, entry: Snapshot.ConsoleEntry) =>
  entry.media === null
    ? h.pre
        .key(entry.id)
        .class("console-line")
        .attr("data-stream", entry.stream)
        .children(entry.text)
    : h.div.key(entry.id).class("console-media").children(MediaView(h, entry.media));
