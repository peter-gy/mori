import { read } from "@mori/core/testing/ValueContract";
import { expect, it } from "vite-plus/test";
import { open, cellFile } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";

const notebookFile = cellFile("//");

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
