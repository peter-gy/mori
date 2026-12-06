/**
 * What an agent needs to know to work with Hurl notebooks.
 *
 * @module
 */
import type * as Guide from "@mori/protocol/Guide";

/** The guide a Hurl host publishes as `mori.guide`. */
export const guide: Guide.Guide = {
  id: "mori.hurl",
  layer: "host",
  project_id: null,
  languages: null,
  source: "@mori/hurl",
  title: "HTTP requests as Hurl notebooks",
  body: `A cell holds Hurl entries: a request line such as \`GET {{github}}/repos/marimo-team/marimo\`, headers, a body, and an optional response section that starts with \`HTTP 200\` and holds \`[Captures]\` and \`[Asserts]\`. A capture, such as \`token: jsonpath "$.token"\`, defines a variable later cells read as \`{{token}}\`, and \`variable: page=2\` in an \`[Options]\` section defines one too, which notebook_edit set_parameter rewrites. The host provides some names, such as \`{{github}}\`, and secrets, such as \`{{js_token}}\`, whose values you never see: outputs, variables, and errors show them as \`***\`.

A GET, HEAD, OPTIONS, or GraphQL query cell reruns when its inputs change. A POST, PUT, PATCH, DELETE, or GraphQL mutation cell is manual: it runs only when runtime_run names it, never as a dependent, never from runtime_run without cells, and never from notebook_edit with \`run: true\`. A cell that reads its captures while it is not current shows \`waits_for\` and keeps its last result, and naming it skips it with reason \`manual\` until the manual cell ran. Name a manual cell only when the person asked for that change on the server.

A JSON array of objects shows as a table you query with relation_query. Each result's \`http\` holds its output's \`mori.http\` metadata: the status, timings, and \`cache.expires_at\`, after which the server's copy may have changed, so run the cell again to fetch it. A cell's output line in notebook_read starts with the method, status, and that time. A failed assert or a 4xx or 5xx status that a \`HTTP 200\` line rejects fails the cell with the assert's message and still shows the response. The runtime keeps one cookie jar, so a login's session cookie reaches later requests until the runtime stops. runtime_execute runs scratch Hurl against the current values. A cell of comment lines alone renders as Markdown.`,
};
