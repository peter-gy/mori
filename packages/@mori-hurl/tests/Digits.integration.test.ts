import * as NodeHttp from "node:http";
import { afterAll, beforeAll, expect, it } from "@effect/vitest";
import { cellFile, result } from "@mori/core/testing/Served";
import { read, table } from "@mori/core/testing/ValueContract";
import { open } from "./host.ts";

/** Each number as the server writes it, and as Hurl holds it, whose decimals are doubles. */
const numbers = {
  id: ["9007199254740993", "9007199254740993"],
  low: ["-9223372036854775808", "-9223372036854775808"],
  huge: ["12345678901234567890123", "12345678901234567890123"],
  part: ["0.12345678901234567890123", "0.12345678901234568"],
  cost: ["1234.5678", "1234.5678"],
} as const;
const names = Object.keys(numbers);
const each = (text: (name: string) => string) => names.map(text).join("|");
const wanted = Object.values(numbers)
  .map(([, held]) => held)
  .join("|");

/** What each request to `/echo` sent: its query, header, and body. */
let seen: Array<ReadonlyArray<string | null | undefined>> = [];
const server = NodeHttp.createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  let body = "";

  request.setEncoding("utf8").on("data", (chunk: string) => (body += chunk));
  request.on("end", () => {
    if (url.pathname === "/echo") {
      seen.push([
        url.searchParams.get("v"),
        request.headers["x-ids"]?.toString(),
        body,
      ]);
    }
    response.setHeader("content-type", "application/json");
    response.end(
      `{${Object.entries(numbers)
        .map(([name, [written]]) => `"${name}":${written}`)
        .join(",")},"rows":[{"id":7},{"id":9007199254740993}]}`,
    );
  });
});
let origin = "";

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();

  origin = `http://127.0.0.1:${typeof address === "object" ? address?.port : ""}`;
});
afterAll(() => {
  server.close();
});

const echo = (templates: string) =>
  `GET {{server}}/echo\nX-Ids: ${templates}\n[Query]\nv: ${templates}\n\`${templates}\`\nHTTP 200`;
const captured = `[Captures]\n${names.map((name) => `${name}: jsonpath "$.${name}"`).join("\n")}\nrows: jsonpath "$.rows"`;

it("sends a captured number back with the digits it came with", async () => {
  const templates = each((name) => `{{${name}}}`);
  const s = await open(
    {
      "digits.hurl": cellFile("#")({
        read: `GET {{server}}/\nHTTP 200\n${captured}\n\n${echo(templates)}`,
        again: echo(templates),
        given: echo("{{account}}"),
        option: `GET {{server}}/\n[Options]\nvariable: chosen=9007199254740995\nHTTP 200`,
        chosen: echo("{{chosen}}"),
      }),
    },
    { variables: { server: origin, account: 9_007_199_254_740_997n } },
  );

  try {
    const notebook = await s.notebook("digits.hurl");

    await notebook.start();
    for (const round of ["first", "after a restart"]) {
      seen = [];
      await notebook.run("read", "again");
      expect([round, ...seen]).toEqual([
        round,
        [wanted, wanted, wanted],
        [wanted, wanted, wanted],
      ]);
      await notebook.restart();
    }
    seen = [];
    await notebook.run("given");
    await notebook.run("option");
    await notebook.run("chosen");
    expect(new Set(seen.flat())).toEqual(
      new Set(["9007199254740997", "9007199254740995"]),
    );
    await notebook.run("read");
    const state = await notebook.state();
    const { variables } = result(state, "read");

    expect(variables.find(({ name }) => name === "id")?.preview).toBe(numbers.id[1]);
    const rows = variables.find(({ name }) => name === "rows");

    expect(rows).toBeDefined();
    if (rows !== undefined) {
      const sample = await table(await read(s.url, s.token, notebook.id, rows));

      expect([...(sample.getChild("id") ?? [])]).toEqual([7n, 9_007_199_254_740_993n]);
    }
  } finally {
    await s.close();
  }
});
