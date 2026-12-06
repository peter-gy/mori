import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { read } from "@mori/core/testing/ValueContract";
import { describe, expect, it } from "@effect/vitest";
import { notebookFile, open, result } from "./host.ts";

describe("secrets", () => {
  it("never shows a secret value, even when the server echoes it", async () => {
    const cells = {
      login: `POST {{api}}/login\n{"username": "ada", "password": "{{api_password}}"}\nHTTP 200\n[Captures]\ntoken: jsonpath "$.token"`,
      echoed: `POST {{api}}/echo\nX-Password: {{api_password}}\n{"pw": "{{api_password}}", "user": "ada"}\nHTTP 200\n[Captures]\npw: jsonpath "$.pw"\nwhole: jsonpath "$"`,
      checked: `POST {{api}}/echo\n{"pw": "{{api_password}}"}\nHTTP 200\n[Asserts]\njsonpath "$.pw" == "nope"`,
      denied: `POST {{api}}/login\n{"username": "ada", "password": "{{api_password}}x"}\nHTTP 200`,
    };
    const s = await open({ "secret.hurl": notebookFile(cells) });

    try {
      const notebook = await s.notebook("secret.hurl");

      await notebook.start();
      await notebook.run(...Object.keys(cells));
      await notebook.execute(
        `POST {{api}}/echo\n{"again": "{{api_password}}"}\nHTTP 201`,
      );
      const state = await notebook.state();
      const pw = state.variables.find((variable) => variable.name === "pw");
      const value = await read(s.url, "hurl", notebook.id, pw!);

      expect(result(state, "login").outcome?.kind).toBe("succeeded");
      expect(pw?.preview).toBe('"***"');
      expect(await value.json()).toBe("***");
      expect(result(state, "echoed").console).toContain("***");
      expect(result(state, "checked").outcome).toMatchObject({
        kind: "failed",
        error: {
          message: "Assert failure: actual string <***>, expected string <nope>",
        },
      });
      expect(result(state, "denied").outcome?.kind).toBe("failed");
      expect(state.analysis?.cells.login?.refs).toEqual([]);
      expect(JSON.stringify(state)).not.toContain(s.password);
      expect(
        await NodeFs.readFile(NodePath.join(s.root, "secret.hurl"), "utf8"),
      ).not.toContain(s.password);
    } finally {
      await s.close();
    }
  });
});
