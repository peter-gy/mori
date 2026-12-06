import { describe, expect, it } from "@effect/vitest";
import { Analysis } from "../src/index.ts";

describe("manual cells", () => {
  it.each([
    ["GET {{api}}/catalog\nHTTP 200", false],
    ["HEAD {{api}}/catalog", false],
    ['POST {{api}}/orders\n{"quantity": 1}\nHTTP 201', true],
    ["DELETE {{api}}/orders/1\nHTTP 204", true],
    ["GET {{api}}/a\nHTTP 200\n\nPUT {{api}}/b\nHTTP 200", true],
    ["POST {{api}}/graphql\n```graphql\nquery { categories }\n```\nHTTP 200", false],
    [
      "POST {{api}}/graphql\n```graphql\n# a comment\nmutation { restock(productId: 1, quantity: 1) { stock } }\n```",
      true,
    ],
    ["# POST {{api}}/orders\n# a note", false],
    ["GET {{api}}/x\nETAG : abc\nHTTP 200", false],
    ["DELETE {{api}}/graphql\n```graphql\nquery { categories }\n```", true],
    ["PUT {{api}}/graphql\n```graphql\nquery { categories }\n```", true],
    [
      "POST {{api}}/graphql\n```graphql\nquery A { id } mutation B { restock(productId: 1) { stock } }\n```",
      true,
    ],
    [
      'POST {{api}}/graphql\n```graphql\nquery { search(text: "mutation") } # mutation\n```',
      false,
    ],
    [
      'POST {{api}}/graphql\n```graphql\nquery { a }\nvariables { "mutation": true }\n```',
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
      "GET {{api}}/products",
      "[Options]",
      "variable: per_page=6",
      'variable: category="blend"',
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
          literal: { kind: "text", value: "blend", quote: '"' },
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
      "GET {{api}}/orders/{{order_id}}?d={{newDate}}\n# {{commented}}\nHTTP 200",
      {
        kind: "parsed",
        entries: [
          {
            request: {
              method: "GET",
              url: "{{api}}/orders/{{order_id}}?d={{newDate}}",
              options: [{ name: "variable", value: "order_id=3" }],
            },
            response: { captures: [{ name: "status" }] },
          },
        ],
        strings: ["{{api}}/orders/{{order_id}}?d={{newDate}}", "order_id=3"],
      },
    );

    expect(cell.defs).toEqual(["order_id", "status"]);
    expect(cell.reads).toEqual(["api"]);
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
      'GET {{api}}/catalog # see {{other}}\nHTTP 200\n[Asserts]\njsonpath "$.n" == {{count}}',
      {
        kind: "parsed",
        entries: [
          {
            request: { method: "GET", url: "{{api}}/catalog" },
            response: { asserts: [{ predicate: { value: "count" } }] },
          },
        ],
        strings: ["{{api}}/catalog", "$.n", "count"],
      },
    );

    expect(cell.reads).toEqual(["api", "count"]);
  });

  it("holds back a cell whose parsed entries change the server", () => {
    const cell = Analysis.parseCell("GET {{api}}/a", {
      kind: "parsed",
      entries: [
        {
          request: {
            method: "DELETE",
            url: "{{api}}/a",
            body: { type: "graphql", value: "query { a }" },
          },
        },
      ],
      strings: [],
    });

    expect(cell.manual).toBe(true);
  });
});
