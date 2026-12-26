/**
 * What the compiler names and numbers never depends on other cells.
 *
 * Values in memory hold the numbers of functions, classes and callables, and the places
 * of variables. They stay right from build to build because each belongs to a name, so a
 * name that counted something over the whole program would break them.
 */
import * as Vitest from "@effect/vitest";
import * as Compiler from "../src/Compiler.ts";
import * as Program from "../src/Program.ts";
import * as Reader from "../src/Reader.ts";
import * as Programs from "./programs.ts";
import { random, snippets } from "./snippets.ts";

/** The names in a build's state, which `Notebook::close` in the compiler writes. */
function namesIn(state: Uint8Array): Array<string> {
  const text = new TextDecoder("latin1").decode(state);
  let at = 0;
  const number = () => {
    const end = text.indexOf(" ", at);
    const value = Number(text.slice(at, end));

    at = end + 1;

    return value;
  };
  const list = (kind: string, before: number) =>
    Array.from({ length: number() }, () => {
      for (let skipped = 0; skipped < before; skipped++) {
        number();
      }
      const size = number();

      at += size;

      return `${kind} ${text.slice(at - size, at)}`;
    });

  number();
  for (let gaps = number(); gaps > 0; gaps--) {
    number();
    number();
  }
  const names = list("place", 3);

  for (const kind of ["function", "class", "subobject", "exception", "callable"]) {
    number();
    names.push(...list(kind, 1));
  }

  // Messages about faults name the first cell that uses a function of the library.
  return names.filter((name) => !name.startsWith("place string "));
}

/** A cell with everything that has no name of its own. */
const nameless = `struct { int q; } first_nameless; enum { nobody = 3 };
namespace { int inside = 1; struct Hidden { virtual int f() { return 1; } virtual ~Hidden() = default; }; }
namespace far { struct Row { int a; }; }
auto other = [] { struct Within { int b; }; return Within{4}.b; };
unique_ptr<Hidden> hides = make_unique<Hidden>();
auto [left, right] = pair{1, "two"s};
other() + hides->f()`;

const namesOf = async (cells: ReadonlyArray<string>) => {
  const { build, errors } = await Program.assemble(
    cells.map((code) => ({ id: code.slice(0, 40), code, cell: Reader.read(code) })),
    Compiler.nowhere,
  );

  return build === null || errors.size > 0 ? null : namesIn(build.state);
};

Vitest.it.each(Array.from({ length: 24 }, (_, at) => at + 1))(
  "adding cells renames nothing, seed %i",
  async (seed) => {
    const next = random(seed);
    const cells = Programs.notebook(next).map(({ code }) => code);
    const one = snippets[next(snippets.length)] ?? "";
    const alone = await namesOf([...cells, nameless]);
    const among = await namesOf([
      one,
      ...cells.slice(0, 3),
      "namespace { int also = 2; }\nauto more = [] { struct Within { int c; }; return Within{5}.c; };\nstruct { int z; } second_nameless;",
      ...cells.slice(3),
      nameless,
    ]);

    // A random cell can be wrong, and then there is nothing to compare.
    if (alone !== null && among !== null) {
      Vitest.expect(alone.filter((name) => !among.includes(name))).toEqual([]);
    }
  },
);
