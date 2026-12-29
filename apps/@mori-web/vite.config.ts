import * as NodeFs from "node:fs/promises";
import { createRequire } from "node:module";
import * as NodePath from "node:path";
import stylex from "@stylexjs/unplugin/vite";
import * as Vite from "vite-plus";
import { install } from "./install.ts";
import client from "../../vendor/client/package.json";
import { compress } from "./build/compress.ts";
import { page } from "./build/page.ts";
import { worker } from "./build/worker.ts";

const workspaceRoot = NodePath.resolve(import.meta.dirname, "../..");

function gatewayProxy() {
  const url = URL.parse(process.env.MORI_GATEWAY_URL ?? "");

  if (
    url === null ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username !== "" ||
    url.password !== "" ||
    url.href !== url.origin + "/"
  ) {
    throw new Error(
      "Set MORI_GATEWAY_URL to the origin of a running mori web gateway.",
    );
  }

  process.stdout.write(`mori dev proxies /api to ${url.origin}\n`);

  return { "/api": { target: url.origin, changeOrigin: true } };
}

const noticesPlugin: Vite.Plugin = {
  name: "mori-asset-notices",
  async generateBundle() {
    const design = createRequire(
      new URL("../../packages/@mori-design/package.json", import.meta.url),
    );
    const notices = [
      [
        "Python, JavaScript, C++, R, DuckDB and SQLite marks by Devicon",
        "./src/logos/LICENSE-devicon",
      ],
      [
        "marimo mark, redrawn from marimo's MarimoIcon with a heavier ring and rounded coordinates. Copyright 2026 Marimo. All rights reserved.",
        "./src/logos/LICENSE-marimo",
      ],
      ["Lua logo", "./src/logos/NOTICE-lua"],
      ["Malloy mark", "./src/logos/LICENSE-malloy"],
      ["Hurl mark", "./src/logos/LICENSE-hurl"],
      ["Mojo icon by Material Icon Theme", "./src/logos/LICENSE-material-icon-theme"],
      ["Lucide icons", "lucide/LICENSE"],
      ["Malloy syntax grammar", "@malloydata/syntax-highlight/LICENSE"],
      ["Inter", "@fontsource-variable/inter/LICENSE"],
      ["JetBrains Mono", "@fontsource-variable/jetbrains-mono/LICENSE"],
    ] as const;
    const sections = await Promise.all(
      notices.map(
        async ([asset, license]) =>
          asset + "\n\n" + (await NodeFs.readFile(design.resolve(license), "utf8")),
      ),
    );
    this.emitFile({
      type: "asset",
      fileName: "THIRD-PARTY-NOTICES.txt",
      source: sections.join("\n\n"),
    });
  },
};

const gatewayPlugin: Vite.Plugin = {
  name: "mori-gateway",
  config(_config, { command, isPreview }) {
    if (command === "serve" && isPreview !== true) {
      return { server: { proxy: gatewayProxy() } };
    }

    return undefined;
  },
};

export default Vite.defineConfig({
  // Bun retains the same file-dependency lockfile entry when setup vendors a new revision.
  cacheDir: `node_modules/.vite/${client.version}`,
  plugins: [
    stylex({
      useCSSLayers: false,
      propertyValidationMode: "throw",
      unstable_moduleResolution: { type: "commonJS", rootDir: workspaceRoot },
      // Target the shared chunk loaded by both index.html and render.html so both
      // entries receive StyleX rules and base design CSS stays ahead of app.css.
      cssInjectionTarget: (filepath) => /Bridge/i.test(filepath),
    }),
    noticesPlugin,
    install,
    gatewayPlugin,
    page,
    compress,
  ],
  worker,
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rolldownOptions: {
      // render.html is the page a renderer loads into headless Chromium to hydrate one
      // server-rendered cell, frame or canvas.
      input: { index: "index.html", render: "render.html" },
    },
  },
});
