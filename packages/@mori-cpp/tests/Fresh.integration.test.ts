/** However it came about, a notebook shows what a fresh run of the same document shows. */
import * as Vitest from "@effect/vitest";
import type { Notebook } from "@mori/core/testing/Served";
import { cellFile, open, result } from "@mori/core/testing/Served";
import { implementation } from "../src/host.ts";
import * as Programs from "./programs.ts";
import { random, typed } from "./snippets.ts";

/** What each cell of a notebook shows, with what a client reads of its variables. */
const shown = async (notebook: Notebook, ids: ReadonlyArray<string>) => {
  const state = await notebook.state();

  return Object.fromEntries(
    ids.map((id) => {
      const { outcome, output, console, variables } = result(state, id);

      return [
        id,
        outcome?.kind === "succeeded"
          ? {
              output: output?.data,
              console,
              variables: variables
                .map(({ name, type, preview }) => `${name}: ${type} = ${preview}`)
                .toSorted(),
            }
          : null,
      ];
    }),
  );
};

/** How many edits a seed makes. `MORI_CPP_EDITS` plays longer sequences. */
const edits = Number(process.env["MORI_CPP_EDITS"] ?? 12);
/** How many states of the code on the way from one text to another are tried. */
const keys = 6;
const [first = 1, last = first] = (process.env["MORI_CPP_SEEDS"] ?? "1-4")
  .split("-")
  .map(Number);
const seeds = Array.from({ length: last - first + 1 }, (_, at) => first + at);

Vitest.it.each(seeds)(
  "shows what a fresh run shows after every edit, seed %i",
  { timeout: edits * 5000 },
  async (seed) => {
    const next = random(seed);
    let slots: ReadonlyArray<Programs.Slot> = Programs.notebook(next);
    // The order on the page says nothing about the order of a program.
    const page = slots
      .map((slot) => [next(1000), slot] as const)
      .toSorted(([a], [b]) => a - b)
      .map(([, slot]) => slot);
    const ids = page.map(({ id }) => id);
    const file = cellFile("//")(
      Object.fromEntries(page.map(({ id, code }) => [id, code])),
    );
    const served = await open(implementation, {
      "edited.cpp": file,
      "fresh.cpp": file,
    });

    try {
      const [living, fresh] = await Promise.all([
        served.notebook("edited.cpp"),
        served.notebook("fresh.cpp"),
      ]);

      await Promise.all([living.start(), fresh.start()]);
      await living.run(...ids);
      const steps = [slots.map(({ id, code }) => `[${id}]\n${code}`).join("\n")];
      /** Compares the two, and answers what the notebook shows. */
      const compare = async () => {
        await fresh.run(...ids);
        const [is, should] = await Promise.all([shown(living, ids), shown(fresh, ids)]);

        // A cell that has no value in the document as it is may still show an old one.
        const known = ids.filter((id) => should[id] !== null);

        Vitest.expect(
          known.map((id) => [id, is[id]]),
          steps.join("\n\n"),
        ).toEqual(known.map((id) => [id, should[id]]));

        return is;
      };
      /** Types a cell's code, whose broken states must leave everything as it was. */
      const type = async (id: string, from: string, code: string) => {
        let before = await shown(living, ids);

        for (const text of typed(from, code, next, keys)) {
          const tried = await living.type(id, text);

          steps.push(`type [${id}] ${tried.kind}\n${text}`);
          if (tried.kind === "accepted") {
            // An earlier edit can have broken cells that do not read from this one.
            const without = ids.filter((cell) => before[cell] === null);

            await Promise.all([
              without.length > 0 ? living.run(...without) : Promise.resolve(),
              fresh.replace(id, text),
              fresh.restart(),
            ]);
            before = await compare();
          } else {
            Vitest.expect(await shown(living, ids), steps.join("\n\n")).toEqual(before);
          }
        }
      };

      for (let turn = 0; turn <= edits; turn++) {
        const is = await compare();
        const after = Programs.edited(slots, next);
        const changed = after.filter(({ code }, at) => code !== slots[at]?.code);

        if (turn % 3 === 0) {
          for (const { id, code } of changed) {
            const cell = slots.find((slot) => slot.id === id);

            await type(id, cell?.code ?? "", code);
          }
        }
        slots = after;
        for (const { id, code } of changed) {
          await Promise.all([living.replace(id, code), fresh.replace(id, code)]);
          steps.push(`edit [${id}]\n${code}`);
        }
        // Two cells with the same name stop each other. The other one runs again too, once
        // the edit has parted them.
        const without = ids.filter((id) => is[id] === null);
        const again = new Set([...changed.map(({ id }) => id), ...without]);

        await Promise.all([
          again.size > 0 ? living.run(...again) : Promise.resolve(),
          fresh.restart(),
        ]);
      }
    } finally {
      await served.close();
    }
  },
);
