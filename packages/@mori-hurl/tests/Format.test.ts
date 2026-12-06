import { expect, it } from "@effect/vitest";
import { Format } from "../src/index.ts";

const text = [
  '# @app {"width":"medium"}',
  "",
  "# @cell login",
  "POST {{api}}/login",
  "HTTP 200",
  "",
  '# @cell catalog {"hide_code":true}',
  "GET {{api}}/catalog",
  "",
  "# @cell",
  String.raw`# \@cell kept`,
  "",
].join("\n");

it("reads cells, names, settings, and app config", () => {
  expect(Format.parse(text)).toEqual({
    appConfig: { width: "medium" },
    cells: [
      { id: "login", name: "login", code: "POST {{api}}/login\nHTTP 200", config: {} },
      {
        id: "catalog",
        name: "catalog",
        code: "GET {{api}}/catalog",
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
