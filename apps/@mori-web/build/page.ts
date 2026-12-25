/**
 * Writes what a first visit needs into `index.html`: the shell a page shows until the
 * app draws, the files of the page the address names, and `src/boot.ts`, which asks for
 * them and sends the first requests.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as Drawing from "@mori/brand/Drawing";
import * as Compact from "@mori/design/Compact";
import * as Vite from "vite-plus";

type Bundle = NonNullable<Vite.IndexHtmlTransformContext["bundle"]>;

/** The logo as `@mori/brand` draws it, in the color of the text around it. */
const logo = (arrangement: Drawing.Arrangement, size: number) => {
  const { viewBox, width, height, shapes } = Drawing.make(arrangement, size);
  const paths = shapes.map(({ d, transform, weight }) => {
    const placed = transform === undefined ? "" : ` transform="${transform}"`;
    const stroke =
      weight === 0 ? "" : ` stroke="currentColor" stroke-width="${weight}"`;
    return `<path d="${d}"${placed}${stroke}/>`;
  });
  return `<svg viewBox="${viewBox}" width="${width}" height="${height}" fill="currentColor" aria-hidden="true">${paths.join("")}</svg>`;
};

/** The search icon as `@mori/design` draws it at 18 pixels. */
const search = `<svg class="md-icon" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="m21 21-4.34-4.34"/><circle cx="11" cy="11" r="8"/></svg>`;

/**
 * The parts of each page that never change, in the app's own classes, so they stand
 * where the app draws them, in a wide window and in a compact one. It says that mori is
 * opening once that takes a while.
 */
const shell = `<div id="shell">
      <style>
        #shell { position: absolute; inset: 0; background: var(--canvas); }
        #shell ~ #root { visibility: hidden; }
        [data-page="launcher"] #shell > .workspace,
        [data-page="document"] #shell > .launcher,
        [data-room="wide"] #shell :is(.workspace[data-compact], .launcher-search),
        [data-room="compact"] #shell > .workspace:not([data-compact]) { display: none; }
        #shell > p { position: absolute; inset: 45% 0 auto; margin: 0; text-align: center; visibility: hidden; animation: shell-wait 0s 1.5s forwards; }
        @keyframes shell-wait { to { visibility: visible; } }
      </style>
      <div class="launcher" inert>
        <header class="app-bar"><span class="app-home">${logo("lockup", 22)}</span></header>
        <div class="launcher-main"><div class="launcher-heading"><h1 class="md-display">Documents</h1><div class="launcher-search">${search}<input class="md-input notebook-filter" type="search" placeholder="Filter documents or hosts" disabled></div></div></div>
      </div>
      <div class="workspace" inert>
        <header class="ws-bar"><div class="ws-crumbs"><span class="app-home">${logo("mark", 20)}</span></div></header>
      </div>
      <div class="workspace" data-compact inert>
        <header class="ws-bar"><span class="app-home">${logo("mark", 24)}</span></header>
      </div>
      <p class="md-caption" role="status">Opening mori…</p>
      <script>
        document.querySelector("#shell > [data-compact]").toggleAttribute("data-landscape", matchMedia("${Compact.landscape}").matches);
      </script>
    </div>`;

/** The files a chunk needs, its own imports and styles included. */
function filesOf(bundle: Bundle, name: string, found = new Set<string>()) {
  const chunk = bundle[name];
  if (chunk?.type !== "chunk" || found.has(name)) {
    return found;
  }
  found.add(name);
  for (const style of chunk.viteMetadata?.importedCss ?? []) {
    found.add(style);
  }
  for (const imported of chunk.imports) {
    filesOf(bundle, imported, found);
  }
  return found;
}

/** The files of each page and view beyond those of the entry, which the page always loads. */
function pages(bundle: Bundle) {
  const chunks = Object.values(bundle).filter((file) => file.type === "chunk");
  const entry = chunks.find((chunk) => chunk.isEntry && chunk.name === "index");
  const always = filesOf(bundle, entry?.fileName ?? "");
  const beyond = (suffix: string) => {
    const chunk = chunks.find((candidate) =>
      candidate.facadeModuleId?.endsWith(suffix),
    );
    if (chunk === undefined) {
      throw new Error(`No chunk of the web app starts at ${suffix}.`);
    }
    return [...filesOf(bundle, chunk.fileName)].flatMap((file) =>
      always.has(file) ? [] : [`/${file}`],
    );
  };
  const views = chunks.flatMap(({ facadeModuleId }): Array<[string, Array<string>]> => {
    const [suffix, id] =
      /\/src\/views\/([a-z]+)\/[A-Za-z]+View\.ts$/.exec(facadeModuleId ?? "") ?? [];
    return suffix === undefined || id === undefined ? [] : [[id, beyond(suffix)]];
  });

  return {
    launcher: beyond("/src/pages/LauncherPage.ts"),
    document: [
      ...beyond("/src/pages/h/n/WorkspacePage.ts"),
      `/${font(bundle, "jetbrains-mono")}`,
      // Its code shows at once and takes its colors when the highlighter is here.
      ...beyond("/packages/@mori-design/src/highlighter.ts"),
    ],
    views: Object.fromEntries(views),
  };
}

/** The file that holds a family's Latin letters, which every page shows first. */
function font(bundle: Bundle, family: string) {
  const file = Object.keys(bundle).find((name) =>
    name.startsWith(`assets/${family}-latin-wght-normal`),
  );
  if (file === undefined) {
    throw new Error(`The web app holds no font of ${family}.`);
  }
  return file;
}

/**
 * Runs the app's entry once the browser painted the shell.
 *
 * The entry takes a slow phone longer to run than the shell takes to paint, and a browser
 * that has both runs the entry first. A page in the background paints nothing, so there
 * the wait ends by itself.
 */
const afterPaint = (entry: string) =>
  `await new Promise((resolve) => { requestAnimationFrame(() => setTimeout(resolve)); setTimeout(resolve, 200); }); import(${JSON.stringify(entry)});`;

/** Adds the shell, the boot script and the preloads to `index.html`. */
export const page: Vite.Plugin = {
  name: "mori-page",
  transformIndexHtml: {
    order: "post",
    async handler(html, { bundle, filename }) {
      if (!filename.endsWith("/index.html")) {
        return html;
      }
      const path = new URL("../src/boot.ts", import.meta.url).pathname;
      const { code } = await Vite.transformWithOxc(
        await NodeFs.readFile(path, "utf8"),
        path,
      );
      const files =
        bundle === undefined
          ? { launcher: [], document: [], views: {} }
          : pages(bundle);
      const boot = Vite.minifySync(
        "boot.js",
        `{const moriCompact=${JSON.stringify(Compact.compact)};const moriFiles=${JSON.stringify(files)};${code.replace(/^export \{\};?$/m, "")}}`,
      ).code;

      const entry = /<script type="module" crossorigin src="([^"]+)"><\/script>/;

      return {
        html: html
          .replace(
            entry,
            (_script, src: string) =>
              `<link rel="modulepreload" crossorigin href="${src}">\n    <script type="module">${afterPaint(src)}</script>`,
          )
          .replace(
            '<div id="root"></div>',
            () => `${shell}\n    <div id="root"></div>`,
          ),
        tags: [
          { tag: "script", children: boot, injectTo: "head-prepend" },
          ...(bundle === undefined
            ? []
            : [
                {
                  tag: "link",
                  attrs: {
                    rel: "preload",
                    as: "font",
                    type: "font/woff2",
                    crossorigin: "",
                    href: `/${font(bundle, "inter")}`,
                  },
                  injectTo: "head" as const,
                },
              ]),
        ],
      };
    },
  },
};
