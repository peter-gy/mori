import { describe, expect, it } from "@effect/vitest";
import * as Analysis from "../src/Analysis.ts";

describe("manual cells", () => {
  it.each([
    ["GET {{github}}/repos/marimo-team/marimo\nHTTP 200", false],
    ["HEAD {{github}}/repos/marimo-team/marimo", false],
    ['POST {{js_api}}/notebooks\n{"project_id": "js", "path": "a.js"}\nHTTP 201', true],
    ["DELETE {{js_api}}/notebooks/{{notebook}}\nHTTP 204", true],
    ["GET {{github}}/a\nHTTP 200\n\nPUT {{github}}/b\nHTTP 200", true],
    [
      "POST {{github}}/graphql\n```graphql\nquery { viewer { login } }\n```\nHTTP 200",
      false,
    ],
    [
      "POST {{github}}/graphql\n```graphql\n# a comment\nmutation { addStar(input: { starrableId: $id }) { clientMutationId } }\n```",
      true,
    ],
    ["# POST {{js_api}}/notebooks\n# a note", false],
    ["GET {{github}}/x\nETAG : abc\nHTTP 200", false],
    ["DELETE {{github}}/graphql\n```graphql\nquery { viewer { login } }\n```", true],
    ["PUT {{github}}/graphql\n```graphql\nquery { viewer { login } }\n```", true],
    [
      "POST {{github}}/graphql\n```graphql\nquery A { id } mutation B { addStar(input: { starrableId: $id }) { clientMutationId } }\n```",
      true,
    ],
    [
      'POST {{github}}/graphql\n```graphql\nquery { search(text: "mutation") } # mutation\n```',
      false,
    ],
    [
      'POST {{github}}/graphql\n```graphql\nquery { a }\nvariables { "mutation": true }\n```',
      false,
    ],
  ])("%s is manual: %s", (code, manual) => {
    expect(Analysis.manual(code)).toBe(manual);
    expect(Analysis.describe(code).manual).toBe(manual);
  });
});

describe("description", () => {
  it("declares [Options] variables set to literals as parameters", () => {
    const code = [
      "GET {{github}}/repos/marimo-team/marimo/releases",
      "[Options]",
      "variable: per_page=6",
      'variable: category="minor"',
      "variable: strict=true",
      "variable: next={{page}}",
      "HTTP 200",
    ].join("\n");

    expect(Analysis.describe(code)).toEqual({
      language: "hurl",
      sql: null,
      manual: false,
      parameters: [
        {
          name: "per_page",
          range: { start: { line: 2, character: 19 }, end: { line: 2, character: 20 } },
          literal: { kind: "number", value: 6, integer: true },
        },
        {
          name: "category",
          range: { start: { line: 3, character: 19 }, end: { line: 3, character: 26 } },
          literal: { kind: "text", value: "minor", quote: '"' },
        },
        {
          name: "strict",
          range: { start: { line: 4, character: 17 }, end: { line: 4, character: 21 } },
          literal: { kind: "boolean", value: true, spelling: ["false", "true"] },
        },
      ],
    });
  });

  it("reads import and export forms", () => {
    expect(Analysis.form('# rows = mori.load("sha256-ab.json")')).toEqual({
      kind: "load",
      name: "rows",
      handle: "sha256-ab.json",
    });
    expect(Analysis.form("# rows = mori.load(null)")).toEqual({
      kind: "load",
      name: "rows",
      handle: null,
    });
    expect(Analysis.form("# mori.export(rows)")).toEqual({
      kind: "export",
      name: "rows",
    });
    expect(Analysis.form("# a note")).toBeNull();
  });

  it("defines captures and option variables, and reads the other templates", () => {
    const cell = Analysis.parseCell(
      "GET {{js_api}}/notebooks/{{notebook}}?d={{newDate}}\n# {{commented}}\nHTTP 200",
      {
        kind: "parsed",
        entries: [
          {
            request: {
              method: "GET",
              url: "{{js_api}}/notebooks/{{notebook}}?d={{newDate}}",
              options: [{ name: "variable", value: "notebook=nb-1" }],
            },
            response: { captures: [{ name: "status" }] },
          },
        ],
        strings: ["{{js_api}}/notebooks/{{notebook}}?d={{newDate}}", "notebook=nb-1"],
      },
    );

    expect(cell.defs).toEqual(["notebook", "status"]);
    expect(cell.reads).toEqual(["js_api"]);
  });

  it("shows a cell of comments as Markdown", () => {
    const cell = Analysis.parseCell("# # Title\n#\n# Some *text*.", {
      kind: "parsed",
      entries: [],
      strings: [],
    });

    expect(cell.markdown).toBe("# Title\n\nSome *text*.");
  });

  it("reads a template only where hurlfmt kept it, as an assert's bare placeholder", () => {
    const cell = Analysis.parseCell(
      'GET {{github}}/repos/marimo-team/marimo # see {{other}}\nHTTP 200\n[Asserts]\njsonpath "$.n" == {{count}}',
      {
        kind: "parsed",
        entries: [
          {
            request: { method: "GET", url: "{{github}}/repos/marimo-team/marimo" },
            response: { asserts: [{ predicate: { value: "count" } }] },
          },
        ],
        strings: ["{{github}}/repos/marimo-team/marimo", "$.n", "count"],
      },
    );

    expect(cell.reads).toEqual(["github", "count"]);
  });

  it("holds back a cell whose parsed entries change the server", () => {
    const cell = Analysis.parseCell("GET {{github}}/a", {
      kind: "parsed",
      entries: [
        {
          request: {
            method: "DELETE",
            url: "{{github}}/a",
            body: { type: "graphql", value: "query { a }" },
          },
        },
      ],
      strings: [],
    });

    expect(cell.changes).toBe("the server");
  });
});
