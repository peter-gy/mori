import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { read } from "@mori/core/testing/ValueContract";
import { describe, expect, it } from "@effect/vitest";
import { cellFile, result } from "@mori/core/testing/Served";
import { open } from "./host.ts";

const notebookFile = cellFile("#");

/** Creates a document on the JavaScript host whose path holds `name`, which the host echoes. */
const create = (name: string, status = 201) =>
  `POST {{js_api}}/notebooks\nAuthorization: Bearer {{js_token}}\nIdempotency-Key: {{newUuid}}\nX-Token: {{js_token}}\n{"project_id": "js", "path": "${name}.js"}\nHTTP ${status}`;

describe("secrets", () => {
  it("never shows a secret value, even when the server echoes it", async () => {
    const cells = {
      created: `${create("{{js_token}}")}\n[Captures]\npath: jsonpath "$.path"\nwhole: jsonpath "$"`,
      checked: `${create("checked-{{js_token}}")}\n[Asserts]\njsonpath "$.path" == "nope"`,
      denied: create("denied").replace("Bearer {{js_token}}", "Bearer {{js_token}}x"),
    };
    const s = await open(
      { "secret.hurl": notebookFile(cells) },
      {},
      { protocol: true },
    );

    try {
      const notebook = await s.notebook("secret.hurl");

      await notebook.start();
      await notebook.run(...Object.keys(cells));
      await notebook.execute(`${create("again-{{js_token}}", 200)}`);
      const state = await notebook.state();
      const path = state.variables.find((variable) => variable.name === "path");
      const value = await read(s.url, s.token, notebook.id, path!);

      expect(result(state, "created").outcome?.kind).toBe("succeeded");
      expect(path?.preview).toBe('"***.js"');
      expect(await value.json()).toBe("***.js");
      expect(result(state, "created").console).toContain("***");
      expect(result(state, "checked").outcome).toMatchObject({
        kind: "failed",
        error: {
          message:
            "Assert failure: actual string <checked-***.js>, expected string <nope>",
        },
      });
      expect(result(state, "denied").outcome).toMatchObject({
        kind: "failed",
        error: { message: expect.stringContaining("actual value is <401>") },
      });
      expect(state.analysis?.cells.created?.refs).toEqual([]);
      expect(JSON.stringify(state)).not.toContain(s.js!.token);
      expect(
        await NodeFs.readFile(NodePath.join(s.root, "secret.hurl"), "utf8"),
      ).not.toContain(s.js!.token);
    } finally {
      await s.close();
    }
  });
});
