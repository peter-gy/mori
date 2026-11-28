/**
 * Writes the example composite notebook that `mori demo` serves.
 *
 * `tier.mori` holds a threshold in DuckDB and a JavaScript cell that reads it, so
 * editing the SQL literal outdates the JavaScript result until the threshold runs
 * again.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as Document from "@mori/core/Document";
import * as Protocol from "@mori/core/Protocol";
import * as Format from "./Format.ts";

const tier: ReadonlyArray<readonly [name: string, code: string]> = [
  [
    "intro",
    `%%md
# Customer tiers

DuckDB holds the threshold and a JavaScript worker assigns the tier. Change
\`threshold\` and the tier goes outdated until the threshold runs again.`,
  ],
  ["threshold", "%%sql\nthreshold = 500"],
  ["tier", '%%js\nconst tier = threshold > 400 ? "premium" : "standard";\ntier'],
];

const revenue: ReadonlyArray<readonly [string, string]> = [
  [
    "ltv",
    "%%link sql:../sql/ecommerce_analytics.duckdb\nltv = analytics__customer_ltv_segments",
  ],
  [
    "assumptions",
    "%%link js:../js/pricing.js\ngrowth = growth\nchurn = churn\nmonths = months",
  ],
  ["threshold", "%%sql\nthreshold = 500"],
  [
    "segments",
    '%%sql\nsegments = mo.sql(f"""SELECT lifetime_revenue > {threshold} AS high, count(*) AS customers, avg(lifetime_revenue)::DOUBLE AS mean_ltv FROM ltv GROUP BY high ORDER BY high""")',
  ],
  [
    "plan",
    "%%js\nconst high = segments.find(row => row.high);\nconst plan = {startingCustomers: high.customers, price: Math.round(high.mean_ltv / 24)};",
  ],
  [
    "customers",
    "%%js\nconst customers = Array.from({length:months}, (_, month) => Math.round(plan.startingCustomers * (1 + growth - churn) ** month));",
  ],
  [
    "margin",
    "%%js\nconst margin = customers.map((count, index) => ({month:index+1, mrr: count * plan.price, costs:count * 11 + 3000, profit:count*(plan.price-11)-3000}));",
  ],
  [
    "trend",
    '%%js\nchart.line(margin, {x:"month", y:["mrr","costs"],title:"Monthly revenue and costs"})',
  ],
];

/** Writes the tier and revenue examples into a composite project. */
export async function writeExamples(directory: string): Promise<ReadonlyArray<string>> {
  await NodeFs.mkdir(directory, { recursive: true });
  const examples = [
    ["tier", tier],
    ["revenue", revenue],
  ] as const;
  const paths: Array<string> = [];
  for (const [title, cells] of examples) {
    const path = NodePath.join(directory, title + ".mori");
    const text = Format.encode({
      cells: cells.map(([name, code]) => ({
        id: Protocol.Schemas.CellId.make(name),
        name,
        code,
        config: Document.defaultConfig,
      })),
    });
    await NodeFs.writeFile(path, text, { flag: "wx" });
    paths.push(path);
  }
  return paths;
}
