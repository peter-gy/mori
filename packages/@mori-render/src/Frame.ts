/**
 * Renders untrusted HTML in a sandboxed frame without letting it act on this page.
 *
 * HTML, and the HTML marimo sends for `mo.md` under `text/markdown`, renders in an
 * iframe whose `sandbox` leaves out `allow-same-origin`, so its document has an
 * opaque origin. It can't read this page, its session token in `sessionStorage`, or
 * call the gateway as this tab, which refuses the `null` origin such a frame sends.
 * The frame is created once its place comes near the visible part of the pane, as
 * {@link Approach.Near} decides, so a long notebook holds frames only for the outputs
 * someone reaches. The node carries `data-settled` once its document has reported its
 * height, which tells a renderer the frame is ready to capture.
 *
 * @module
 */
import { Component, Mount } from "effect/ui";
import { Effect, Option, Schema, Stream } from "effect";
import * as Chart from "@mori/design/Chart";
import { darkPalette, fonts, lightPalette } from "@mori/design/Tokens";
import * as Approach from "./Approach.ts";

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

const ld = (light: string, dark: string) => `light-dark(${light}, ${dark})`;

// The frame can't see the page's styles, so this mirrors `md-prose` from
// `@mori/design/Tokens` for prose, and draws tables as a ledger of hairlines.
// `light-dark()` follows both `@media (prefers-color-scheme: dark)` and explicit
// `color-scheme` overrides, and `Chart.stylesheet` themes inline SVGs.
const sheet = `
html { color-scheme: light dark; display: flow-root; color: ${ld(lightPalette.inkBody, darkPalette.inkBody)}; font: 15px/1.65 ${fonts.sans}; font-feature-settings: "cv11"; -webkit-font-smoothing: antialiased; }
body { margin: 0; overflow-x: auto; }
* { max-width: 100%; }
body > :first-child, body > :first-child > :first-child { margin-top: 0; }
body > :last-child, body > :last-child > :last-child { margin-bottom: 0; }
h1, h2, h3, h4 { color: ${ld(lightPalette.ink, darkPalette.ink)}; font-weight: 600; letter-spacing: -0.015em; line-height: 1.2; margin: 1.3em 0 0.4em; text-wrap: balance; }
h1 { font-size: 26px; letter-spacing: -0.022em; } h2 { font-size: 20px; } h3 { font-size: 16px; } h4 { font-size: 15px; }
p, ul, ol { margin: 0.6em 0; max-width: 640px; text-wrap: pretty; }
ul, ol { padding-left: 1.3em; }
strong { color: ${ld(lightPalette.ink, darkPalette.ink)}; font-weight: 600; }
code, pre, kbd { font-family: ${fonts.mono}; font-feature-settings: normal; }
code { padding: 0.1em 0.3em; border-radius: 4px; background: ${ld(lightPalette.codeSurface, darkPalette.codeSurface)}; color: ${ld(lightPalette.data, darkPalette.data)}; font-size: 0.86em; }
pre { margin: 0.6em 0; padding: 10px 14px; border-radius: 6px; background: ${ld(lightPalette.codeSurface, darkPalette.codeSurface)}; font-size: 13px; line-height: 20px; overflow-x: auto; }
pre code { padding: 0; background: none; color: ${ld(lightPalette.codePlain, darkPalette.codePlain)}; font-size: inherit; }
table { display: block; width: max-content; overflow-x: auto; border-collapse: collapse; font-variant-numeric: tabular-nums; margin: 2px 0; font-size: 12.5px; line-height: 1.4; }
th, td { padding: 6px 16px 6px 0; border-bottom: 1px solid ${ld(lightPalette.hairline, darkPalette.hairline)}; text-align: left; white-space: nowrap; }
th:last-child, td:last-child { padding-right: 0; }
thead th { border-bottom-color: ${ld(lightPalette.hairlineStrong, darkPalette.hairlineStrong)}; color: ${ld(lightPalette.inkMuted, darkPalette.inkMuted)}; font-size: 11.5px; font-weight: 500; white-space: normal; text-wrap: balance; }
td { color: ${ld(lightPalette.codeInk, darkPalette.codeInk)}; font-family: ${fonts.mono}; font-size: 12px; font-feature-settings: normal; }
tr:last-child td { border-bottom: 0; }
a { color: ${ld(lightPalette.ink, darkPalette.ink)}; text-decoration-color: ${ld(lightPalette.hairlineStrong, darkPalette.hairlineStrong)}; text-underline-offset: 3px; }
summary { width: max-content; color: ${ld(lightPalette.inkMuted, darkPalette.inkMuted)}; font-size: 12px; cursor: pointer; }
img, svg { height: auto; }
.mori-placeholder { display: inline-flex; gap: 6px; align-items: center; padding: 6px 10px; border-radius: 6px; background: ${ld(lightPalette.surfaceSunken, darkPalette.surfaceSunken)}; color: ${ld(lightPalette.inkMuted, darkPalette.inkMuted)}; font-size: 12px; box-shadow: inset 0 0 0 1px ${ld(lightPalette.hairline, darkPalette.hairline)}; }
${Chart.stylesheet}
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
  // A finger that scrolls the page is taken away before it moves here.
  root.addEventListener("pointerdown", () => {
    target.postMessage({ pointer: true }, "*");
  }, { passive: true });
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
export function sanitize(html: string) {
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

/** The policy of a static frame, which runs no script at all. */
const staticPolicy = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "font-src data:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

/** An empty `marimo-*` element, which needs marimo's frontend to show anything. */
const marimoElement = /<(marimo-[a-z0-9-]+)\b[^>]*>\s*<\/\1>/gi;

/**
 * A frame's whole document for a page that runs no mori code, such as a rendered
 * notebook saved as HTML: no script runs in it, so it needs no sanitizing, and it
 * keeps the frame's sheet and the placeholders that name what needs marimo.
 */
export function staticDocument(html: string): string {
  const body = html.replaceAll(
    marimoElement,
    (_element, tag: string) =>
      `<span class="mori-placeholder">Interactive ${tag.toLowerCase().replace("marimo-", "")} · open in marimo to use it</span>`,
  );
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${staticPolicy}"><meta name="referrer" content="no-referrer"><meta name="color-scheme" content="light dark"><style>${sheet}</style></head><body>${body}</body></html>`;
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
  // The frame gets no `allow` attribute: without `allow="tools"` its opaque origin
  // falls outside the page's `tools=(self)` policy, so cell output cannot register
  // WebMCP tools beside the page's.
  frame.setAttribute(
    "sandbox",
    "allow-scripts allow-popups allow-popups-to-escape-sandbox",
  );
  frame.referrerPolicy = "no-referrer";
  return frame;
};

/** How long a loaded document waits for its reporter before it shows, or counts as settled, anyway. */
const settleAfterLoad = 400;

/**
 * Creates a sandboxed frame in the node once it comes near the visible part of the
 * pane, loads sanitized HTML into it, and sizes the frame to the height its reporter
 * sends. While the pointer is over the frame shown, the node carries `data-pointer`,
 * which the notebook reads as hover over the cell. A press marks it too, so the page
 * learns of a finger that scrolls it from inside the frame.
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
      let readying: ReturnType<typeof setTimeout> | undefined;
      const near = yield* Approach.Near;

      const ready = () => {
        clearTimeout(readying);
        node.setAttribute("data-settled", "");
      };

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
        ready();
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
          frame.addEventListener(
            "load",
            () => {
              clearTimeout(readying);
              readying = setTimeout(ready, settleAfterLoad);
            },
            { once: true },
          );
          frame.srcdoc = frameDocument(html, nonce);
          return;
        }
        node.removeAttribute("data-settled");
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
          ready();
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
            clearTimeout(readying);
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
