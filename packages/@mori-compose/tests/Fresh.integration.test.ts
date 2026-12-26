/**
 * However it came about, a composite notebook shows what a fresh run of it shows.
 *
 * Random edits, reruns of single cells, moves of a slider and runs that are asked for at
 * once are played on one notebook, and after each of them another one runs the same
 * document from the start.
 */
import * as Served from "@mori/core/testing/Served";
import * as Protocol from "@mori/core/Protocol";
import type { NotebookClient } from "@marimo-team/client";
import { Effect } from "effect";
import { expect, it } from "vite-plus/test";
import { Engines } from "../src/index.ts";
import { document, open } from "./host.ts";
import * as Programs from "./programs.ts";

const engines = [Engines.sql, Engines.js, Engines.cpp];

/** Waits until the notebook has nothing left to run, on two looks in a row. */
const idle = async (client: NotebookClient) => {
  let quiet = 0;

  await Served.until(async () => {
    let busy = 0;
    const stream = client.events({ kinds: ["run"] });

    try {
      for await (const event of stream) {
        if (event.event === "ready") {
          break;
        }
        if (event.event === "run" && event.data.run.state.status !== "completed") {
          busy += 1;
        }
      }
    } finally {
      stream.close();
    }
    quiet = busy === 0 ? quiet + 1 : 0;

    return quiet === 2;
  }, 20_000);
};

/** What each cell shows and the values a client sees of it. */
const shown = async (notebook: Served.Notebook, ids: ReadonlyArray<string>) => {
  await idle(notebook.client);
  const state = await notebook.state();

  return ids.map((id) => {
    const { outcome, output, console, relation, variables } = Served.result(state, id);

    return {
      id,
      outcome:
        outcome?.kind === "failed" ? `failed: ${outcome.error.message}` : outcome?.kind,
      // A SQL table says how long its query took.
      output: output?.data.replace(/ · [\d.]+ m?s</, "<"),
      console,
      rows: relation?.rows,
      variables: variables
        .map(({ name, type, preview }) => `${name}: ${type} = ${preview}`)
        .toSorted(),
    };
  });
};

/** `MORI_COMPOSE_STEPS` and `MORI_COMPOSE_SEEDS` play longer. */
const steps = Number(process.env["MORI_COMPOSE_STEPS"] ?? 10);
const [first = 1, last = first] = (process.env["MORI_COMPOSE_SEEDS"] ?? "1-3")
  .split("-")
  .map(Number);
const seeds = Array.from({ length: last - first + 1 }, (_, at) => first + at);

it.each(seeds)(
  "shows what a fresh run shows after every step, seed %i",
  async (seed) => {
    const next = Programs.random(seed);
    let slots = Programs.notebook(next);
    const page = slots
      .map((slot) => [next(1000), slot] as const)
      .toSorted(([a], [b]) => a - b)
      .map(([, slot]) => slot);
    const ids = page.map(({ id }) => id);
    const file = document(Object.fromEntries(page.map(({ id, code }) => [id, code])));
    const source = await open({ "played.mori": file, "fresh.mori": file }, { engines });

    try {
      const attach = async (path: string) =>
        Served.attach(source.client, source.host, (await source.notebook(path)).id);
      const [played, fresh] = await Promise.all([
        attach("played.mori"),
        attach("fresh.mori"),
      ]);
      let level = 5;
      const move = async (notebook: Served.Notebook, value: number) => {
        const handle = await Effect.runPromise(source.host.notebook(notebook.id));
        const [binding] = await Effect.runPromise(handle.bindings);

        if (binding === undefined) {
          throw new Error("The notebook has no slider");
        }
        const { id, runtime_id, revision } = binding;

        await Effect.runPromise(
          source.host.commitBinding({
            key: `move-${runtime_id}-${revision}-${value}`,
            notebookId: Protocol.Schemas.NotebookId.make(notebook.id),
            body: { id, runtime_id, revision, value },
          }),
        );
      };

      await Promise.all([played.start(), fresh.start()]);
      await Promise.all([played.run(...ids), fresh.run(...ids)]);
      const told = [slots.map(({ id, code }) => `[${id}]\n${code}`).join("\n")];

      for (let turn = 0; turn <= steps; turn++) {
        const [is, should] = await Promise.all([shown(played, ids), shown(fresh, ids)]);

        expect(is, told.join("\n\n")).toEqual(should);
        const one = ids[next(ids.length)] ?? Programs.live;
        const two = ids[next(ids.length)] ?? Programs.live;

        switch (next(6)) {
          case 0:
            told.push("run all");
            await played.run(...ids);
            break;
          case 1:
            told.push(`run ${one}`);
            await played.run(one);
            break;
          case 2:
            told.push(`run ${one} and ${two} at once, and all`);
            await Promise.all([played.run(one), played.run(two), played.run(...ids)]);
            break;
          case 3:
            level = next(21);
            told.push(`move to ${level}`);
            await move(played, level);
            break;
          default: {
            const [after, changed] = Programs.edited(slots, next);
            const before = slots.find(({ id }) => id === changed.id)?.code;

            slots = after;
            // Only code of C++ cells runs while it is typed.
            if (before?.startsWith("%%cpp") && changed.code.startsWith("%%cpp")) {
              for (const text of Programs.typed(before, changed.code, next)) {
                const shows = await shown(played, ids);
                const tried = await played.type(changed.id, text);

                told.push(`type [${changed.id}] ${tried.kind}\n${text}`);
                if (tried.kind !== "accepted") {
                  expect(await shown(played, ids), told.join("\n\n")).toEqual(shows);
                }
              }
            }
            told.push(`edit [${changed.id}]\n${changed.code}`);
            await Promise.all([
              played.replace(changed.id, changed.code),
              fresh.replace(changed.id, changed.code),
            ]);
            await played.run(changed.id);
          }
        }
        await fresh.restart();
        await move(fresh, level);
        await fresh.run(...ids);
      }
    } finally {
      await source.close();
    }
  },
  60_000 + steps * 5000,
);
