/**
 * The spool bytes a link run adopts: the run holds what it commits and releases every
 * sample it read for a commit that never happens.
 */
import { expect, it } from "vite-plus/test";
import { linked } from "./linked.ts";

it("releases the sample of one name when the read of the next name fails", async () => {
  const link = await linked({ names: "rate = growth\nlimit = ceiling" });
  await link.source.run("growth");

  expect((await link.runLink())._tag).toBe("Failure");
  expect(link.spool.resident()).toBe(0);
}, 30_000);

it("holds the samples of a run that reads every name", async () => {
  const link = await linked({ names: "rate = growth\nagain = growth" });
  await link.source.run("growth");

  expect((await link.runLink())._tag).toBe("Success");
  expect(link.spool.resident()).toBeGreaterThan(0);
}, 30_000);
