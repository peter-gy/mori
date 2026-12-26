import * as CellsContract from "@mori/core/testing/CellsContract";
import { implementation } from "../src/host.ts";

CellsContract.suite("C++", {
  implementation,
  extension: "cpp",
  comment: "//",
  chain: {
    rate: "int rate = 2;",
    rerate: "int rate = 5;",
    doubled: "auto doubled = rate * 2;",
    tripled: "auto tripled = rate * 3;",
    label: 'format("{} and {}", rate, doubled)',
    other: "int other = 7;",
  },
  values: {
    price: "int price = 17;",
    rows: "struct Row { double x; };\nvector<Row> rows = {{7}, {9}};",
    fn: "auto fn = [](int x) { return x; };",
  },
  live: {
    gravity: 'auto gravity = slider("Gravity", 0, 20, 9.8, 0.1);',
    fall: "auto fall = gravity * 2;",
    label: 'format("Fall: {:.1f}", fall)',
    fixed: "auto gravity = 7.0;",
  },
  console: {
    flood: 'while (true) println("tick");',
    once: 'println("before");\n"after"',
  },
});
