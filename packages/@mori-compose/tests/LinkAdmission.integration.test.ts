/**
 * The runs a link asks its notebook for: its own cell once its source binds a name the
 * link waits for, and the cells that read a name once the link holds a new sample. The
 * notebook can decline a request or admit a run that a client cancels before it gets
 * there, and the link keeps asking for what it still lacks.
 */
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { until } from "@mori/core/testing/Served";
import { linked } from "./linked.ts";

const settle = () =>
  new Promise((resolve) => {
    setTimeout(resolve, 200);
  });

it("asks to run a waiting link again after the notebook declined the first request", async () => {
  const link = await linked();
  // The source has not bound `growth`, so the link runs without it and waits.
  await link.runLink();

  await link.source.run("growth");
  await until(async () => link.requests.length > 0);
  link.admit(true);
  link.links.changed();
  await until(async () => link.requests.some((request) => request.run !== null));
  link.links.changed();
  link.links.changed();
  await settle();

  // Every request asks for the link, and the one the notebook admitted is the last.
  expect(link.requests.every((request) => request.cells.join() === "link")).toBe(true);
  expect(link.requests.findIndex((request) => request.run !== null)).toBe(
    link.requests.length - 1,
  );
}, 30_000);

it("asks again for a newer source revision after its admitted run was cancelled", async () => {
  const link = await linked();
  link.admit(true);
  await link.runLink();

  await link.source.run("growth");
  await until(async () => link.requests.length === 1);
  link.complete(link.requests[0]?.run ?? null);
  await settle();
  // The cancelled run does not make the link ask again for the same revision.
  expect(link.requests).toHaveLength(1);

  await link.source.replace("growth", "const growth = 3;");
  await link.source.run("growth");
  await until(async () => link.requests.length === 2);
  expect(link.requests.map((request) => request.cells)).toEqual([["link"], ["link"]]);
}, 30_000);

it("asks again to run the cells that read a new sample after the notebook declined", async () => {
  const link = await linked({ readers: ["reader"] });
  await link.source.run("growth");
  await link.runLink();

  await link.source.replace("growth", "const growth = 3;");
  await link.source.run("growth");
  await until(async () => link.requests.length > 0);
  link.admit(true);
  link.links.changed();
  await until(async () => link.requests.some((request) => request.run !== null));
  link.links.changed();
  await settle();

  // Every request asks for the reader, and the one the notebook admitted is the last.
  expect(link.requests.every((request) => request.cells.join() === "reader")).toBe(
    true,
  );
  expect(link.requests.findIndex((request) => request.run !== null)).toBe(
    link.requests.length - 1,
  );
}, 30_000);

it("waits for an admitted run to complete before asking for a newer revision", async () => {
  const link = await linked();
  link.admit(true);
  await link.runLink();

  await link.source.run("growth");
  await until(async () => link.requests.length === 1);
  await link.source.replace("growth", "const growth = 3;");
  await link.source.run("growth");
  await settle();
  // The admitted run has not completed, so the newer revision waits for it.
  expect(link.requests).toHaveLength(1);

  link.complete(link.requests[0]?.run ?? null);
  await until(async () => link.requests.length === 2);
}, 30_000);

it("runs a link again after its run failed on a read its quiet source refused", async () => {
  const link = await linked();
  link.admit(true);
  await link.source.run("growth");
  const send = globalThis.fetch.bind(globalThis);
  let refusals = 1;
  const requests = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      if (refusals > 0 && new Request(input, init).url.includes("/value")) {
        refusals -= 1;
        return new Response(null, { status: 503 });
      }
      return send(input, init);
    });
  onTestFinished(() => requests.mockRestore());
  expect((await link.runLink())._tag).toBe("Failure");

  await until(async () => link.requests.length === 1);
  expect(link.requests[0]?.cells).toEqual(["link"]);
  expect((await link.runLink())._tag).toBe("Success");
}, 30_000);
