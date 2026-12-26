/** Numbers that are the same for the same seed. */
export const random = (seed: number) => {
  let state = seed;

  return (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;

    return (state >>> 8) % below;
  };
};

/** Cells that define and use much of what C++ has, for tests that combine them. */
/**
 * What a cell holds on the way when someone changes `from` into `to` with the keyboard:
 * back to where the two part, and then on key by key. At most `most` steps of it, in
 * order, of which the last is `to`.
 */
export function typed(
  from: string,
  to: string,
  next: ReturnType<typeof random>,
  most: number,
): ReadonlyArray<string> {
  let same = 0;

  while (same < from.length && from[same] === to[same]) {
    same += 1;
  }
  const steps = [
    ...Array.from({ length: from.length - same }, (_, at) =>
      from.slice(0, from.length - 1 - at),
    ),
    ...Array.from({ length: to.length - same }, (_, at) => to.slice(0, same + 1 + at)),
  ];

  while (steps.length > most) {
    steps.splice(next(steps.length - 1), 1);
  }

  return steps;
}

export const snippets = [
  "int plain = 1, *point = &plain, many[3] = {1, 2, 3};",
  "auto early = [](int x) { return x - 1; }; function<int(int)> held = early;",
  "int neighbour(int x) { static int calls = 0; return x + ++calls; }\nneighbour(1)",
  'struct Animal { virtual string name() const { return "animal"; } virtual ~Animal() = default; };\nstruct Cat : Animal { string name() const override { return "cat"; } };\nunique_ptr<Animal> pet = make_unique<Cat>();\npet->name()',
  'map<string, vector<double>> table = {{"a", {1, 2}}, {"b", {}}};',
  "template <class T> struct Box { T value; T get() const { return value; } };\nBox<int> box{4};\nbox.get()",
  String.raw`cout << "text " << 1.5 << '\n';`,
  "#define DOUBLED(x) ((x) * 2)\nint twice = DOUBLED(21);",
  "enum class Side { left, right };\nSide side = Side::right;",
  'auto [first, second] = pair{1, "two"s};',
  "int (*chosen)(int) = +[](int x) { return x * 100; };\nchosen(2)",
  'try { throw out_of_range("far"); } catch (const exception& e) { cerr << e.what(); }',
  "namespace shapes { constexpr double unit = 1.5; double area(double r) { return unit * r * r; } }\nshapes::area(2)",
  "thread_local int local = 5; local += 1;",
  'using Rows = vector<pair<string, int>>;\nRows rows = {{"x", 1}};\nsort(rows.begin(), rows.end(), [](auto& a, auto& b) { return a.second < b.second; });',
  'variant<int, string> either = "now"s;\nvisit([](auto& v) { cout << v; }, either);',
  "optional<int> maybe;\nmaybe.value_or(7)",
  "for (int i = 0; i < 2; i++) { static int seen = 0; seen += i; }",
  'string raw = R"(a "quoted" { text)"; // } not a bracket',
  "for (int i = 0, n = 3; i < n; ++i) { auto show = [i] { return i; }; show(); }",
] as const;
