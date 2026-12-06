import { expect, it } from "@effect/vitest";
import { Format } from "../src/index.ts";

const text = [
  '# @app {"width":"medium"}',
  "",
  "# @cell create",
  "POST {{js_api}}/notebooks",
  "HTTP 200",
  "",
  '# @cell repo {"hide_code":true}',
  "GET {{github}}/repos/marimo-team/marimo",
  "",
  "# @cell",
  String.raw`# \@cell kept`,
  "",
].join("\n");

it("reads cells, names, settings, and app config", () => {
  expect(Format.parse(text)).toEqual({
    appConfig: { width: "medium" },
    cells: [
      {
        id: "create",
        name: "create",
        code: "POST {{js_api}}/notebooks\nHTTP 200",
        config: {},
      },
      {
        id: "repo",
        name: "repo",
        code: "GET {{github}}/repos/marimo-team/marimo",
        config: { hide_code: true },
      },
      { id: "cell-3", name: "_", code: "# @cell kept", config: {} },
    ],
  });
});

it("writes a file that reads back byte for byte", () => {
  expect(Format.format(Format.parse(text))).toBe(text);
});

it("reads a plain Hurl file without markers as one cell", () => {
  expect(Format.parse("GET https://example.org\nHTTP 200\n").cells).toEqual([
    {
      id: "cell-1",
      name: "_",
      code: "GET https://example.org\nHTTP 200",
      config: {},
    },
  ]);
});
