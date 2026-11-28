import * as Session from "@mori/clients/Session";
import { expect, it } from "vite-plus/test";
import { document, open } from "./host.ts";

it("publishes each notebook's engines in the catalog and follows their runtime state", async () => {
  const host = await open({ "single.mori": document({ rate: "%%sql\nrate = 8" }) });
  const session = new Session.HostSession(
    Session.connect({ url: host.client.url, token: "compose" }),
  );
  try {
    const nb = await host.notebook("single.mori");
    const idle = await session.waitFor(
      (s) => s.composites.get(nb.id)?.engines.sql?.status === "idle",
    );
    expect(Object.keys(idle.composites.get(nb.id)?.engines ?? {})).toEqual(["sql"]);
    await nb.start();
    await nb.run("rate");
    await session.waitFor(
      (s) => s.composites.get(nb.id)?.engines.sql?.status === "ready",
    );
  } finally {
    session.close();
    await host.close();
  }
});
