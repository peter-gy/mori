/** Publishes a trusted Markdown article and its browser modules as one HTML file. @module */
import { build, escapeHTML, markdown } from "bun";
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { fileURLToPath } from "node:url";

const [input, output] = process.argv.slice(2);
if (!input || !output || !input.endsWith(".md") || !output.endsWith(".html")) {
  throw new Error("Use publish.mjs <article.md> <output.html>");
}
const [source, articleCss, vangleCss, bundle] = await Promise.all([
  NodeFs.readFile(input, "utf8"),
  NodeFs.readFile(new URL("./article.css", import.meta.url), "utf8"),
  NodeFs.readFile(new URL(import.meta.resolve("koaning-vangle/tangle.css")), "utf8"),
  build({
    entrypoints: [fileURLToPath(import.meta.resolve("./figure.js"))],
    target: "browser",
    minify: true,
  }),
]);
if (!bundle.success) {
  throw new AggregateError(bundle.logs, "Could not bundle the article widgets");
}
const title = source.match(/^# (.+)$/m)?.[1] ?? NodePath.basename(input);
const moduleUrl =
  "data:text/javascript;base64," +
  Buffer.from(await bundle.outputs[0].arrayBuffer()).toString("base64");
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHTML(title)}</title><style>${vangleCss}\n${articleCss}</style></head>
<body><main><t-scope>${markdown.html(source)}</t-scope></main>
<script type="module" src="${moduleUrl}"></script></body></html>`;
const temporary = await NodeFs.mkdtemp(
  NodePath.join(NodePath.dirname(output), ".mori-publish-"),
);
try {
  const staged = NodePath.join(temporary, "article.html");
  await NodeFs.writeFile(staged, html);
  await NodeFs.rename(staged, output);
} finally {
  await NodeFs.rm(temporary, { recursive: true, force: true });
}
