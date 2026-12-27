import { describe, expect, it } from "@effect/vitest";
import * as Analysis from "../src/Analysis.ts";

describe("manual cells", () => {
  it.each([
    ["GET {{github}}/repos/marimo-team/marimo\nHTTP 200", null],
    ["HEAD {{github}}/repos/marimo-team/marimo", null],
    [
      'POST {{js_api}}/notebooks\n{"project_id": "js", "path": "a.js"}\nHTTP 201',
      "sends a POST request",
    ],
    ["DELETE {{js_api}}/notebooks/{{notebook}}\nHTTP 204", "sends a DELETE request"],
    ["GET {{github}}/a\nHTTP 200\n\nPUT {{github}}/b\nHTTP 200", "sends a PUT request"],
    [
      "POST {{github}}/graphql\n```graphql\nquery { viewer { login } }\n```\nHTTP 200",
      null,
    ],
    [
      "POST {{github}}/graphql\n```graphql\n# a comment\nmutation { addStar(input: { starrableId: $id }) { clientMutationId } }\n```",
      "sends a GraphQL mutation",
    ],
    ["# POST {{js_api}}/notebooks\n# a note", null],
    ["GET {{github}}/x\nETAG : abc\nHTTP 200", null],
    [
      "DELETE {{github}}/graphql\n```graphql\nquery { viewer { login } }\n```",
      "sends a DELETE request",
    ],
    [
      "PUT {{github}}/graphql\n```graphql\nquery { viewer { login } }\n```",
      "sends a PUT request",
    ],
    [
      "POST {{github}}/graphql\n```graphql\nquery A { id } mutation B { addStar(input: { starrableId: $id }) { clientMutationId } }\n```",
      "sends a GraphQL mutation",
    ],
    [
      'POST {{github}}/graphql\n```graphql\nquery { search(text: "mutation") } # mutation\n```',
      null,
    ],
    [
      'POST {{github}}/graphql\n```graphql\nquery { a }\nvariables { "mutation": true }\n```',
      null,
    ],
    // A string of several lines ends at the next three backticks, wherever it began.
    [
      "GET {{a}}\nHTTP 200\n[Asserts]\nbody == ```\none\n```\n\nPOST {{a}}\nHTTP 200",
      "sends a POST request",
    ],
    [
      "GET {{a}}\nHTTP 200\n[Asserts]\nbody == ```json\n{}```\n\nPOST {{a}}\nHTTP 200",
      "sends a POST request",
    ],
    ["GET {{a}}\nHTTP 200\n[Asserts]\nbody == ```\nPOST x\n```", null],
    ["GET {{a}} # not a string: ```\n\nPOST {{a}}", "sends a POST request"],
    [
      "POST {{a}}\n{}\nHTTP 200\n[Asserts]\nbody == ```graphql\nquery { a }\n```",
      "sends a POST request",
    ],
  ])("%s: %s", (code, manual) => {
    expect(Analysis.manual(code)).toBe(manual);
    expect(Analysis.outline(code).manual).toBe(manual);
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

  it("keeps a cell from running whose entries hold a change that its lines do not show", () => {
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

    expect(cell).toMatchObject({
      manual: "sends a DELETE request",
      error: { kind: "hidden-request", severity: "error" },
    });
  });
});
