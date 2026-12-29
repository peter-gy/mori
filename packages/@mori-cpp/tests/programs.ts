/**
 * Random notebooks of small C++ cells that use one another in many ways.
 *
 * Each slot of a notebook has a number. A cell only uses slots with a lower number, so
 * there are no cycles, while the page can show the cells in any order.
 */
import type { random } from "./snippets.ts";

/** Picks a number below the one it is given. */
type Next = ReturnType<typeof random>;

/** How other cells get a whole number from what a cell defines. */
interface Use {
  readonly text: string;
  /** Whether it can stand where C++ wants a constant. */
  readonly constant: boolean;
}

interface Made {
  readonly code: string;
  readonly use: Use;
}

/** A cell that makes something of the number `value`, which can use other cells. */
type Maker = (name: string, value: Use, next: Next) => Made;

const uses = (text: string, constant = false): Use => ({ text, constant });

/**
 * A whole number as an `int`. The minus signs reject a cell that has since become a
 * function, whose address would differ between two programs.
 */
const whole = (name: string) => `static_cast<int>(-(-${name}))`;

/** Definitions whose value is a constant when what they are made of is one. */
const constants: ReadonlyArray<Maker> = [
  (name, { text, constant }) => ({
    code: `const int ${name} = ${text};`,
    use: uses(name, constant),
  }),
  (name, { text, constant }) => ({
    code: `const auto ${name} = ${text};`,
    use: uses(name, constant),
  }),
  (name, { text, constant }) => ({
    code: `static const long ${name} = ${text};`,
    use: uses(whole(name), constant),
  }),
  (name, { text, constant }) => ({
    code: `const bool ${name} = ${text} % 2 == 0;`,
    use: uses(`(${name} ? 3 : 4)`, constant),
  }),
  (name, { text }) => ({
    code: `const double ${name} = ${text} / 2.0;`,
    use: uses(`(int)(${name} * 2)`),
  }),
  (name, { text }) => ({
    code: `const string ${name} = to_string(${text});`,
    use: uses(`stoi(${name})`),
  }),
  (name, { text }) => ({
    code: `#define ${name} (${text})`,
    use: uses(name),
  }),
  (name, { text }) => ({
    code: `#define ${name}(x) ((x) + ${text})`,
    use: uses(`${name}(1)`),
  }),
];

/** Definitions that need a constant. */
const strict: ReadonlyArray<Maker> = [
  (name, { text }) => ({
    code: `constexpr int ${name} = ${text};`,
    use: uses(name, true),
  }),
  (name, { text }) => ({
    code: `inline constexpr array<int, 2> ${name} = {${text}, 1};`,
    use: uses(`${name}[0]`, true),
  }),
  (name, { text }) => ({
    code: `enum { ${name} = ${text} };`,
    use: uses(whole(name), true),
  }),
  (name, { text }) => ({
    code: `enum class ${name} { first = ${text}, second };`,
    use: uses(`(int)${name}::second`, true),
  }),
  (name, { text }) => ({
    code: `int ${name}[(${text}) % 50 + 2] = {1, 2};`,
    use: uses(`(int)(sizeof(${name}) / sizeof(int))`, true),
  }),
  (name, { text }) => ({
    code: `using ${name} = array<char, (${text}) % 50 + 1>;`,
    use: uses(`(int)sizeof(${name})`, true),
  }),
  (name, { text }) => ({
    code: `struct ${name} { static constexpr int value = ${text}; };`,
    use: uses(`${name}::value`, true),
  }),
  (name, { text }) => ({
    code: `template <int N> struct ${name} { static constexpr int value = N + ${text}; };`,
    use: uses(`${name}<2>::value`, true),
  }),
  (name, { text }) => ({
    code: `template <class T> constexpr int ${name} = ${text};\ntemplate <> constexpr int ${name}<char> = ${text} + 1;`,
    use: uses(`(${name}<char> + ${name}<int>)`, true),
  }),
  (name, { text }) => ({
    code: `template <int N> int ${name}(array<int, N>) { return N; }`,
    use: uses(`${name}(array<int, (${text}) % 50 + 1>{})`),
  }),
];

/** Definitions of functions, types and values that take any number. */
const others: ReadonlyArray<Maker> = [
  (name, { text }) => ({
    code: `int ${name} = ${text};`,
    use: uses(name),
  }),
  (name, { text }) => ({
    code: `int ${name}(int x) { return x + ${text}; }`,
    use: uses(`${name}(1)`),
  }),
  (name, { text, constant }) => ({
    code: `constexpr int ${name}(int x) { return x * 2 + ${text}; }`,
    use: uses(`${name}(1)`, constant),
  }),
  (name, { text }) => ({
    code: `int ${name}(int x = ${text}) { return x; }`,
    use: uses(`${name}()`),
  }),
  (name, { text }) => ({
    code: `template <class T> T ${name}(T x) { return x + ${text}; }`,
    use: uses(`${name}(1)`),
  }),
  (name, { text }) => ({
    code: `auto ${name} = [](int x) { return x + ${text}; };`,
    use: uses(`${name}(1)`),
  }),
  (name, { text }) => ({
    code: `auto ${name} = [held = ${text}](auto x) { return x + held; };`,
    use: uses(`${name}(1)`),
  }),
  (name, { text }) => ({
    code: `function<int(int)> ${name} = [n = ${text}](int x) { return x + n; };`,
    use: uses(`${name}(1)`),
  }),
  (name, { text }) => ({
    code: `function<int(int, int)> ${name} = plus<int>();\nint ${name}_by = ${text};`,
    use: uses(`${name}(1, ${name}_by)`),
  }),
  (name, { text }) => ({
    code: `function<int(int, int)> ${name} = multiplies<>();\n${name}(${text}, 2)`,
    use: uses(`${name}(2, 3)`),
  }),
  (name, { text }) => ({
    code: `int ${name}_of(int x) { return x - ${text}; }\nint (*${name})(int) = ${name}_of;`,
    use: uses(`${name}(1)`),
  }),
  (name, { text }) => ({
    code: `struct ${name} { int v = ${text}; int get() const { return v; } };`,
    use: uses(`${name}{}.get()`),
  }),
  (name, { text }) => ({
    code: `struct ${name}_base { virtual int f() const = 0; virtual ~${name}_base() = default; };\nunique_ptr<${name}_base> ${name}_make() { struct Local : ${name}_base { int f() const override { return ${text}; } }; return make_unique<Local>(); }\nauto ${name} = ${name}_make();`,
    use: uses(`${name}->f()`),
  }),
  (name, { text }) => ({
    code: `struct ${name}_local { int ${name}_v = ${text}; };\n${name}_local ${name};`,
    use: uses(`${name}.${name}_v`),
  }),
  (name, { text }) => ({
    code: `struct ${name}_t { int v; };\n${name}_t operator+(${name}_t a, ${name}_t b) { return {a.v + b.v + ${text}}; }\n${name}_t ${name} = {1};`,
    use: uses(`(${name} + ${name}).v`),
  }),
  (name, { text }) => ({
    code: `namespace ${name} { int v = ${text}; int get() { return v; } }`,
    use: uses(`${name}::get()`),
  }),
  (name, { text }) => ({
    code: `vector<int> ${name};\nfor (int i = 0; i < 3; i++) ${name}.push_back(i + ${text});`,
    use: uses(`${name}.back()`),
  }),
  (name, { text }) => ({
    code: `map<string, int> ${name} = {{"a", ${text}}};\nint* ${name}_at = &${name}["a"];`,
    use: uses(`*${name}_at`),
  }),
  (name, { text }) => ({
    code: `auto [${name}, ${name}_b] = pair{${text}, "text of ${name}"s};`,
    use: uses(`(${name} + (int)${name}_b.size())`),
  }),
  (name, { text }) => ({
    code: `any ${name} = ${text};`,
    use: uses(`any_cast<int>(${name})`),
  }),
  (name, { text }) => ({
    code: `exception_ptr ${name};\nstruct ${name}_error { int code; };\ntry { throw ${name}_error{${text}}; } catch (...) { ${name} = current_exception(); }\nint ${name}_code() { try { rethrow_exception(${name}); } catch (const ${name}_error& e) { return e.code; } }`,
    use: uses(`${name}_code()`),
  }),
];

/** What a cell shows, most of them without a semicolon, so its last word counts. */
const shows: ReadonlyArray<(use: string, next: Next) => string> = [
  (use) => use,
  (use) => `10 * ${use}`,
  (use) => `${use};`,
  (use) => `println("{}", ${use});`,
  (use) => `[] { return ${use}; }()`,
  (use) => `stat("Shown", ${use});`,
  (use, next) => `function<int(int, int)>(plus<int>())(${next(9)}, ${use})`,
];

const names = ["n0", "n1", "n2", "n3", "n4", "n5"];

/** What a cell of a random notebook defines, and its code. */
export interface Slot extends Made {
  readonly id: string;
}

/** A notebook with one cell in each slot. */
export function notebook(next: Next): Array<Slot> {
  const slots: Array<Slot> = [];

  for (const id of names) {
    slots.push(cell(id, slots, next));
  }

  return slots;
}

const pick = <A>(from: ReadonlyArray<A>, next: Next): A => {
  const item = from[next(from.length)];

  if (item === undefined) {
    throw new Error("There is nothing to pick from");
  }

  return item;
};

/** A random cell for the slot `id`, which uses some of `below`. */
function cell(id: string, below: ReadonlyArray<Slot>, next: Next): Slot {
  const plain = uses(String(1 + next(9)), true);
  const from = below.length > 0 && next(4) > 0 ? pick(below, next).use : plain;
  const value =
    next(3) === 0 ? uses(`(${from.text} + ${1 + next(9)})`, from.constant) : from;
  const kinds = value.constant ? [constants, strict, others] : [constants, others];
  const made = pick(pick(kinds, next), next)(id, value, next);
  // Some cells show what they made or what another one did.
  const shown =
    next(2) === 0
      ? ""
      : `\n${pick(shows, next)(next(2) === 0 || below.length === 0 ? made.use.text : pick(below, next).use.text, next)}`;

  return { id, use: made.use, code: made.code + shown };
}

/**
 * The notebook after a random edit of one cell. What the cell offers can change its kind,
 * and then the cells that use it change with it, as a person would mend them.
 */
export function edited(slots: ReadonlyArray<Slot>, next: Next) {
  const at = next(slots.length);
  const old = slots[at];

  if (old === undefined) {
    throw new Error("The notebook has no cells");
  }
  // Most edits only change a number, which nothing but the compiler notices. An index
  // stays, since C++ says nothing about an element past the end.
  const numbers = [...old.code.matchAll(/(?<![\w"[])\d(?![\w"])/g)];
  const tweak = next(3) > 0 ? numbers[next(Math.max(1, numbers.length))] : undefined;
  const changed =
    tweak === undefined
      ? cell(old.id, slots.slice(0, at), next)
      : {
          ...old,
          code: `${old.code.slice(0, tweak.index)}${1 + ((Number(tweak[0]) + next(8)) % 9)}${old.code.slice(tweak.index + 1)}`,
        };

  return slots.map((slot, place) =>
    place === at
      ? changed
      : place > at && changed.use.text !== old.use.text
        ? { ...slot, code: slot.code.replaceAll(old.use.text, changed.use.text) }
        : slot,
  );
}
