import * as NodeFs from "node:fs/promises";
import { createRequire } from "node:module";
import * as Vite from "vite-plus";
import client from "../../vendor/client/package.json";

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

export default Vite.defineConfig({
  // Bun retains the same file-dependency lockfile entry when setup vendors a new revision.
  cacheDir: `node_modules/.vite/${client.version}`,
  plugins: [
    {
      name: "mori-asset-notices",
      async generateBundle() {
        const design = createRequire(
          new URL("../../packages/@mori-design/package.json", import.meta.url),
        );
        const notices = [
          [
            "Python, JavaScript, R, DuckDB and SQLite marks by Devicon",
            "./src/logos/LICENSE-devicon",
          ],
          [
            "marimo mark, redrawn from marimo's MarimoIcon with a heavier ring and rounded coordinates. Copyright 2026 Marimo. All rights reserved.",
            "./src/logos/LICENSE-marimo",
          ],
          ["Lua logo", "./src/logos/NOTICE-lua"],
          ["Malloy mark", "./src/logos/LICENSE-malloy"],
          ["Hurl mark", "./src/logos/LICENSE-hurl"],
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
    },
    {
      name: "mori-gateway",
      config(_config, { command, isPreview }) {
        if (command === "serve" && isPreview !== true) {
          return { server: { proxy: gatewayProxy() } };
        }

        return undefined;
      },
    },
  ],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rolldownOptions: {
      // render.html is the page a renderer loads into headless Chromium to hydrate one
      // server-rendered cell, frame or canvas.
      input: { index: "index.html", render: "render.html" },
      output: {
        codeSplitting: {
          groups: [
            {
              name: "marimo-client",
              test: /node_modules\/(?:zod|@marimo-team\/client)\//,
            },
          ],
        },
      },
    },
  },
});
