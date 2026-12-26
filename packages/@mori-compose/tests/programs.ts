/**
 * Random composite notebooks of C++, SQL and JavaScript cells that hand each other tables
 * and numbers.
 *
 * Each slot has a number, and a cell only uses slots with a lower one, so there are no
 * cycles, while the page can show the cells in any order.
 */

/** Picks a number below the one it is given. */
export type Next = (below: number) => number;

/** Numbers that are the same for the same seed. */
export const random = (seed: number): Next => {
  let state = seed;

  return (below) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;

    return (state >>> 8) % below;
  };
};

/** Four states of a cell on the way when someone types over the end of `from` with `to`. */
export function typed(from: string, to: string, next: Next): ReadonlyArray<string> {
  let same = 0;

  while (same < from.length && from[same] === to[same]) {
    same += 1;
  }

  return [
    from.slice(0, same + next(from.length - same + 1)),
    ...Array.from({ length: 2 }, () => same + next(to.length - same + 1))
      .toSorted((a, b) => a - b)
      .map((end) => to.slice(0, end)),
    to,
  ];
}

/** What a cell defines under its own name: rows of `id`, `x` and `name`, or one number. */
type Kind = "table" | "number";

/** A cell of a notebook. */
export interface Slot {
  readonly id: string;
  readonly kind: Kind;
  readonly code: string;
  /** Whether it declares the live value a client moves. */
  readonly live: boolean;
}

/** A cell of its kind from a number `k`, and from the slot `from` where it uses one. */
type Maker = (id: string, k: number, from: string) => string;

const row = (id: string) => `struct ${id}_row { double id; double x; string name; };`;

/** Cells that use nothing. */
const sources: Readonly<Record<Kind, ReadonlyArray<Maker>>> = {
  table: [
    (_id, k) =>
      `%%sql\nSELECT i AS id, i * ${k}::DOUBLE AS x, 'r' || i AS name FROM range(1, ${k + 3}) AS t(i) ORDER BY i`,
    (id, k) =>
      `%%js\nconst ${id} = Array.from({ length: ${k + 2} }, (_, i) => ({ id: i, x: i * ${k}.5, name: "j" + i }));`,
    (id, k) =>
      `%%cpp\n${row(id)}\nvector<${id}_row> ${id};\nfor (int i = 0; i < ${k + 2}; i++) ${id}.push_back({(double)i, i * ${k}.5, "c" + to_string(i)});`,
  ],
  number: [
    (id, k) => `%%js\nconst ${id} = ${k};`,
    (id, k) => `%%cpp\ndouble ${id} = ${k};`,
    (id, k) => `%%cpp\nconst int ${id} = ${k};`,
  ],
};

/** Cells that use another one, by the kind they make and the kind they take. */
const users: Readonly<Record<`${Kind} of ${Kind}`, ReadonlyArray<Maker>>> = {
  "table of table": [
    (_id, k, from) =>
      `%%sql\nSELECT id, x + ${k} AS x, name FROM ${from} WHERE id <> ${k} ORDER BY id`,
    (id, k, from) =>
      `%%js\nconst ${id} = ${from}.map((row) => ({ id: Number(row.id), x: row.x + ${k}, name: row.name + "!" }));`,
    (id, k, from) =>
      `%%cpp\n${row(id)}\nvector<${id}_row> ${id};\nfor (auto& r : ${from}) ${id}.push_back({r.id, r.x + ${k}, r.name + "?"});`,
    (id, k, from) =>
      `%%cpp\nauto ${id} = ${from};\nsort(${id}.begin(), ${id}.end(), [](auto& a, auto& b) { return a.x > b.x; });\nif (${id}.size() > ${k}) ${id}.resize(${k});`,
  ],
  "table of number": [
    (id, k, from) =>
      `%%cpp\n${row(id)}\nvector<${id}_row> ${id} = {{1, ${from} + ${k}, "one"}, {2, ${from} * 2.0, "two"}};`,
    (id, k, from) =>
      `%%js\nconst ${id} = [{ id: 1, x: ${from} + ${k}, name: "one" }, { id: 2, x: ${from} * 2, name: "two" }];`,
  ],
  "number of table": [
    (id, k, from) =>
      `%%js\nconst ${id} = ${from}.reduce((sum, row) => sum + row.x, ${k});`,
    (id, k, from) =>
      `%%cpp\ndouble ${id} = ${k};\nfor (auto& r : ${from}) ${id} += r.x * r.id;`,
    (id, k, from) => `%%cpp\nauto ${id} = ${from}.size() + ${k}.0;\n${from}`,
  ],
  "number of number": [
    (id, k, from) => `%%js\nconst ${id} = ${from} * ${k};`,
    (id, k, from) => `%%cpp\ndouble ${id} = ${from} * ${k}.0;`,
    (id, k, from) =>
      `%%cpp\nauto ${id}_by = [](double x) { return x + ${k}; };\ndouble ${id} = ${id}_by(${from});\nstat("Shown", ${id});`,
  ],
};

const pick = <A>(from: ReadonlyArray<A>, next: Next): A => {
  const item = from[next(from.length)];

  if (item === undefined) {
    throw new Error("There is nothing to pick from");
  }

  return item;
};

/** A random cell for the slot `id` that makes a `kind`, mostly of one of `below`. */
function cell(id: string, kind: Kind, below: ReadonlyArray<Slot>, next: Next): Slot {
  const k = 1 + next(8);
  const from = below.length > 0 && next(5) > 0 ? pick(below, next) : undefined;
  const maker: Maker = pick(
    from === undefined ? sources[kind] : users[`${kind} of ${from.kind}`],
    next,
  );

  return { id, kind, live: false, code: maker(id, k, from?.id ?? "") };
}

const kindOf = (next: Next): Kind => (next(5) < 3 ? "table" : "number");

/** The id of the live value that every notebook has. */
export const live = "c0";

/** A notebook whose first cell is a slider, which others mostly use. */
export function notebook(next: Next): ReadonlyArray<Slot> {
  const slots: Array<Slot> = [
    {
      id: live,
      kind: "number",
      live: true,
      code: `%%cpp\nauto ${live} = slider("Level", 0, 20, 5, 1);`,
    },
  ];

  for (const id of ["c1", "c2", "c3", "c4", "c5"]) {
    slots.push(cell(id, kindOf(next), slots, next));
  }

  return slots;
}

/** The notebook after an edit of one cell, which goes on making what others expect of it. */
export function edited(
  slots: ReadonlyArray<Slot>,
  next: Next,
): readonly [slots: ReadonlyArray<Slot>, changed: Slot] {
  const at = 1 + next(slots.length - 1);
  const old = slots[at];

  if (old === undefined) {
    throw new Error("The notebook has no cells");
  }
  const changed = cell(old.id, old.kind, slots.slice(0, at), next);

  return [slots.toSpliced(at, 1, changed), changed];
}
