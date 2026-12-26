/** The quick reader proposes, and the compiler decides. Here they are held against each other. */
import * as Vitest from "@effect/vitest";
import * as Compiler from "../src/Compiler.ts";
import * as Reader from "../src/Reader.ts";
import { snippets } from "./snippets.ts";

Vitest.it("defines the names the compiler finds, cell by cell", async () => {
  const declared = [
    "inline constexpr array<int, 2> pair_of = {1, 2};",
    "inline static vector<int> kept, also_kept;",
    "consteval int early_one() { return 1; }",
    "enum { nothing, something = (nothing + 1, 2) };",
    "enum Colour { red, green = 4 };",
  ];
  const cells = [...snippets, ...declared].map((code, at) => ({
    id: `c${at}`,
    code,
    cell: Reader.read(code),
  }));
  const outcome = await Compiler.compile(
    cells.map(({ id, code }) => Compiler.unit(id, code)),
    Compiler.nowhere,
  );

  if (outcome.kind === "refused") {
    throw new Error(JSON.stringify(outcome.diagnostics, null, 2));
  }
  const { facts } = outcome;

  for (const [at, { id, cell }] of cells.entries()) {
    const found = facts.definitions.flatMap((item) =>
      item.cell === at ? [item.name] : [],
    );

    Vitest.expect({ id, defs: [...cell.defs].sort() }).toEqual({
      id,
      defs: [...cell.macros, ...found].sort(),
    });
    Vitest.expect(cell.error).toBeNull();
  }
});

Vitest.it(
  "mentions every name of another cell that the compiler sees used",
  async () => {
    const uses = [
      "plain + many[0] + *point",
      "held(early(3)) + neighbour(2)",
      "Cat other; Animal& ref = other; ref.name() + pet->name()",
      "Box<double> big{2.5}; double area = shapes::area(big.value);",
      "Rows more = rows; Side which = side; DOUBLED(first)",
      // Names that only look the same.
      "struct Own { int plain = 9; int get() { return plain; } }; Own own; own.get() + own.plain",
      "auto local_name = [](int twice) { return twice; }; local_name(1)",
    ];
    const all = [...snippets, ...uses];
    const outcome = await Compiler.compile(
      all.map((code, at) => Compiler.unit(`c${at}`, code)),
      Compiler.nowhere,
    );

    if (outcome.kind === "refused") {
      throw new Error(JSON.stringify(outcome.diagnostics, null, 2));
    }
    const used = (at: number) =>
      outcome.facts.uses
        .flatMap(([user, , name]) => (user === at ? [name] : []))
        .sort();

    for (const [at, code] of all.entries()) {
      const { mentions } = Reader.read(code);

      Vitest.expect(used(at).filter((name) => !mentions.has(name))).toEqual([]);
    }
    Vitest.expect(uses.map((_, at) => used(snippets.length + at))).toEqual([
      ["many", "plain", "point"],
      ["early", "held", "neighbour"],
      ["Animal", "Cat", "pet"],
      ["Box", "shapes"],
      ["Rows", "Side", "first", "rows", "side"],
      [],
      [],
    ]);
  },
);
