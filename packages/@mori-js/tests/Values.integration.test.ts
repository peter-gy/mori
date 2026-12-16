import { read, table } from "@mori/core/testing/ValueContract";
import { expect, it } from "vite-plus/test";
import { open, cellFile } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const notebookFile = cellFile("//");

it("serves a JSON value or an Arrow table at the published revision", async () => {
  const host = await open(implementation, {
    "values.js": notebookFile({
      price: "const price = 17;",
      rows: "const rows = [{x: 7}, {x: 9}];",
    }),
  });
  try {
    const nb = await host.notebook("values.js");
    await nb.start();
    await nb.run("price", "rows");
    const vars = (await nb.state()).variables;
    const price = vars.find((v) => v.name === "price");
    const rows = vars.find((v) => v.name === "rows");
    if (!price || !rows) {
      throw new Error("Missing bindings");
    }
    const response = await read(host.url, host.token, nb.id, price);
    expect(response.status).toBe(200);
    expect(response.headers.get("mori-capture")).toBe("sample");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toBe(17);
    const refused = await read(
      host.url,
      host.token,
      nb.id,
      price,
      "application/json;q=0, */*;q=1",
    );
    expect(refused.status).toBe(406);
    expect(await refused.json()).toMatchObject({ encodings: ["json"] });
    const arrow = await read(host.url, host.token, nb.id, rows);
    expect(arrow.headers.get("content-type")).toContain(
      "application/vnd.apache.arrow.stream",
    );
    expect((await table(arrow)).getChild("x")?.toArray()).toEqual(
      new Float64Array([7, 9]),
    );
    await nb.run("price");
    const stale = await read(host.url, host.token, nb.id, price);
    expect(stale.status).toBe(412);
    expect(await stale.json()).toMatchObject({
      type: "urn:mori:problem:stale-revision",
      variable: { name: "price" },
    });
  } finally {
    await host.close();
  }
});

it("refuses a JSON value larger than the producer limit", async () => {
  const host = await open(implementation, {
    "large.js": notebookFile({ data: 'const data = "a".repeat(16 * 1024 * 1024);' }),
  });
  try {
    const nb = await host.notebook("large.js");
    await nb.start();
    await nb.run("data");
    const [variable] = (await nb.state()).variables;
    const reply = await read(host.url, host.token, nb.id, variable);
    expect(reply.status).toBe(406);
    expect(await reply.json()).toMatchObject({
      encodings: [],
      detail: expect.stringContaining("16777216"),
    });
  } finally {
    await host.close();
  }
});
