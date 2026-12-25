/**
 * What lets a person add mori to a home screen: a web app manifest, the app's icons, and
 * the color of the browser's own bars in each theme.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import { pictures } from "@mori/brand/Files";
import { darkPalette, lightPalette } from "@mori/design/Tokens";
import type { Plugin } from "vite-plus";

const assets = new URL("../../packages/@mori-brand/assets/", import.meta.url);

const icon = (name: keyof typeof pictures, purpose: "any" | "maskable") => ({
  src: `/${name}`,
  sizes: `${pictures[name].width}x${pictures[name].width}`,
  type: "image/png",
  purpose,
});

const manifest = {
  name: "mori",
  short_name: "mori",
  description: "Reactive notebooks from every engine, in one place.",
  id: "/",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: lightPalette.surface,
  theme_color: lightPalette.surface,
  icons: [
    icon("app-icon-192.png", "any"),
    icon("app-icon-512.png", "any"),
    icon("app-icon-maskable-512.png", "maskable"),
  ],
};

const meta = (name: string, content: string, media?: string) => ({
  tag: "meta",
  attrs: { name, content, ...(media === undefined ? null : { media }) },
});

/** Adds the manifest and its icons to a build, and links them from `index.html`. */
export const install: Plugin = {
  name: "mori-install",
  apply: "build",
  async generateBundle() {
    this.emitFile({
      type: "asset",
      fileName: "manifest.json",
      source: JSON.stringify(manifest),
    });
    for (const fileName of Object.keys(pictures)) {
      this.emitFile({
        type: "asset",
        fileName,
        source: await NodeFs.readFile(new URL(fileName, assets)),
      });
    }
  },
  transformIndexHtml: (_html, { filename }) =>
    filename.endsWith("/index.html")
      ? [
          { tag: "link", attrs: { rel: "manifest", href: "/manifest.json" } },
          {
            tag: "link",
            attrs: { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
          },
          meta("theme-color", lightPalette.surface, "(prefers-color-scheme: light)"),
          meta("theme-color", darkPalette.surface, "(prefers-color-scheme: dark)"),
          meta("apple-mobile-web-app-title", "mori"),
        ]
      : [],
};
