/**
 * Writes example notebooks that show reactive JavaScript computation graphs.
 *
 * `pricing.js` forecasts subscription revenue from literal parameters and a live
 * churn rate, `epidemic.js` simulates an SIR outbreak, and `pipeline.js` cleans,
 * enriches, and aggregates an inline order dataset. Each has parameter cells that feed
 * computed tables, SVG charts, and a Markdown summary, so editing a parameter reruns
 * its descendants.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as Protocol from "@mori/core/Protocol";
import * as Format from "./Format.ts";

type Example = ReadonlyArray<readonly [name: string, code: string]>;

const pricing: Example = [
  [
    "intro",
    `md\`# Subscription forecast

Edit a parameter below and every table, chart, and summary that depends on it
runs again. The model compounds monthly growth, subtracts churn, and compares
recurring revenue with costs.\``,
  ],
  ["startingCustomers", "const startingCustomers = 1200;"],
  [
    "growth",
    "// Monthly growth of new signups, as a share of current customers.\nconst growth = 0.08;",
  ],
  [
    "churn",
    "// Monthly churn, adjustable while the runtime runs.\nconst churn = mori.live(0.025, { min: 0, max: 0.2, step: 0.005 });",
  ],
  ["price", "const price = 49;"],
  ["months", "const months = 24;"],
  [
    "costs",
    "// Serving cost per customer, and fixed monthly costs.\nconst costPerCustomer = 11;\nconst fixedCosts = 52_000;",
  ],
  [
    "customers",
    `const customers = Array.from({ length: months }, (_, month) =>
  Math.round(startingCustomers * (1 + growth - churn) ** month),
);`,
  ],
  [
    "revenue",
    `const revenue = customers.map((count, index) => ({
  month: index + 1,
  customers: count,
  mrr: count * price,
}));`,
  ],
  [
    "margin",
    `const margin = revenue.map((row) => {
  const spend = fixedCosts + row.customers * costPerCustomer;

  return { ...row, costs: spend, profit: row.mrr - spend };
});`,
  ],
  ["breakEven", "const breakEven = margin.find((row) => row.profit > 0) ?? null;"],
  ["quarterly", "margin.filter((row) => row.month % 3 === 0)"],
  [
    "trend",
    `chart.line(margin, {
  x: "month",
  y: ["mrr", "costs"],
  labels: { mrr: "Recurring revenue", costs: "Costs" },
  title: "Monthly recurring revenue and costs",
})`,
  ],
  [
    "summary",
    `const _last = margin.at(-1);

md\`## Summary

With **\${(growth * 100).toFixed(1)}%** monthly growth and **\${(churn * 100).toFixed(1)}%**
churn, the business reaches \${_last.customers.toLocaleString("en-US")} customers
after \${months} months. \${
  breakEven
    ? "It breaks even in month **" + breakEven.month + "**."
    : "It does not break even within the forecast."
}\``,
  ],
];

const epidemic: Example = [
  [
    "intro",
    `md\`# SIR outbreak

A susceptible, infected, recovered model integrated one day at a time.
Raise \\\`beta\\\` to make the outbreak spread faster, or \\\`gamma\\\` to make
people recover sooner.\``,
  ],
  ["population", "const population = 100_000;"],
  ["initialInfected", "const initialInfected = 25;"],
  [
    "beta",
    "// Contacts that transmit, per infected person per day.\nconst beta = 0.32;",
  ],
  ["gamma", "// Share of infected people who recover each day.\nconst gamma = 0.1;"],
  ["days", "const days = 160;"],
  [
    "r0",
    "const r0 = beta / gamma;\n\nmd`Each case first infects **${r0.toFixed(2)}** others.`",
  ],
  [
    "series",
    `const series = [];
let _s = population - initialInfected;
let _i = initialInfected;
let _r = 0;

for (let day = 0; day <= days; day++) {
  series.push({ day, susceptible: Math.round(_s), infected: Math.round(_i), recovered: Math.round(_r) });
  const infections = (beta * _s * _i) / population;
  const recoveries = gamma * _i;
  _s -= infections;
  _i += infections - recoveries;
  _r += recoveries;
}`,
  ],
  [
    "incidence",
    `const incidence = series.slice(1).map((today, index) => ({
  day: today.day,
  cases: Math.max(0, series[index].susceptible - today.susceptible),
}));`,
  ],
  [
    "weekly",
    `const weekly = [];

for (const { day, cases } of incidence) {
  const week = Math.floor((day - 1) / 7) + 1;
  const last = weekly.at(-1);

  if (last?.week === week) last.cases += cases;
  else weekly.push({ week, cases });
}`,
  ],
  [
    "peakWeek",
    "const peakWeek = weekly.reduce((top, row) => (row.cases > top.cases ? row : top));",
  ],
  [
    "curves",
    `chart.line(series, {
  x: "day",
  y: ["susceptible", "infected", "recovered"],
  title: "Population by state",
})`,
  ],
  [
    "cases",
    `chart.bar(weekly, { x: "week", y: "cases", title: "New cases per week" })`,
  ],
  [
    "summary",
    `const _final = series.at(-1);

md\`## Summary

The basic reproduction number is **\${r0.toFixed(2)}**. New cases peak in week
**\${peakWeek.week}** at \${peakWeek.cases.toLocaleString("en-US")}, and
\${((_final.recovered / population) * 100).toFixed(1)}% of the population has been
infected by day \${days}.\``,
  ],
];

const orders = [
  [1001, "2026-01-04", " Lisbon ", "online", "129.90", "EUR", "Desk lamp"],
  [1002, "2026-01-06", "Leeds", "retail", "54.00", "GBP", "Notebook set"],
  [1003, "2026-01-09", "Austin", "online", "310.00", "USD", "Monitor arm"],
  [1003, "2026-01-09", "Austin", "online", "310.00", "USD", "Monitor arm"],
  [1004, "2026-01-15", "Berlin", "retail", "", "EUR", "Desk lamp"],
  [1005, "2026-01-21", "Denver", "online", "89.50", "USD", "Cable kit"],
  [1006, "2026-02-02", "Lisbon", "retail", "240.00", "EUR", "Chair cushion"],
  [1007, "2026-02-05", "Leeds", "online", "72.25", "GBP", "Notebook set"],
  [1008, "2026-02-11", "Austin", "retail", "415.00", "USD", "Standing mat"],
  [1009, "2026-02-14", "berlin", "online", "158.00", "EUR", "Monitor arm"],
  [1010, "2026-02-20", "Denver", "retail", "n/a", "USD", "Cable kit"],
  [1011, "2026-02-27", "Lisbon", "online", "99.00", "EUR", "Desk lamp"],
  [1012, "2026-03-03", "Leeds", "retail", "185.40", "GBP", "Chair cushion"],
  [1013, "2026-03-08", "Austin", "online", "520.00", "USD", "Monitor arm"],
  [1014, "2026-03-12", "Berlin", "retail", "64.90", "EUR", "Notebook set"],
  [1015, "2026-03-18", "Denver", "online", "275.00", "USD", "Standing mat"],
  [1016, "2026-03-25", "Lisbon", "online", "143.00", "EUR", "Cable kit"],
  [1017, "2026-04-01", "Leeds", "online", "98.00", "GBP", "Desk lamp"],
  [1018, "2026-04-07", "Austin", "retail", "360.00", "USD", "Chair cushion"],
  [1019, "2026-04-13", "Berlin", "online", "212.50", "EUR", "Monitor arm"],
  [1020, "2026-04-19", " Denver", "retail", "133.00", "USD", "Notebook set"],
  [1021, "2026-04-26", "Lisbon", "retail", "305.00", "EUR", "Standing mat"],
  [1022, "2026-05-02", "Leeds", "online", "146.80", "GBP", "Cable kit"],
  [1023, "2026-05-09", "Austin", "online", "610.00", "USD", "Monitor arm"],
  [1024, "2026-05-16", "Berlin", "retail", "178.00", "EUR", "Desk lamp"],
  [1025, "2026-05-23", "Denver", "online", "390.00", "USD", "Chair cushion"],
  [1026, "2026-05-30", "Lisbon", "online", "-15.00", "EUR", "Cable kit"],
  [1027, "2026-06-04", "Leeds", "retail", "260.00", "GBP", "Standing mat"],
  [1028, "2026-06-11", "Austin", "online", "455.00", "USD", "Standing mat"],
  [1029, "2026-06-18", "Berlin", "online", "232.00", "EUR", "Chair cushion"],
  [1030, "2026-06-25", "Denver", "retail", "199.00", "USD", "Desk lamp"],
];

const rows = orders
  .map(
    ([id, date, store, channel, amount, currency, product]) =>
      "  { id: " +
      String(id) +
      ", date: " +
      JSON.stringify(date) +
      ", store: " +
      JSON.stringify(store) +
      ", channel: " +
      JSON.stringify(channel) +
      ", amount: " +
      JSON.stringify(amount) +
      ", currency: " +
      JSON.stringify(currency) +
      ", product: " +
      JSON.stringify(product) +
      " },",
  )
  .join("\n");

const pipeline: Example = [
  [
    "intro",
    `md\`# Order pipeline

Raw orders from four stores arrive with stray whitespace, duplicates, and
amounts that do not parse. The cells below clean them, convert currencies,
and aggregate revenue by region, month, and product.\``,
  ],
  ["raw", "const raw = [\n" + rows + "\n];"],
  ["preview", "raw.slice(0, 8)"],
  [
    "regions",
    `const regions = {
  lisbon: "Europe",
  berlin: "Europe",
  leeds: "United Kingdom",
  austin: "North America",
  denver: "North America",
};`,
  ],
  [
    "rates",
    "// US dollars per unit of each currency.\nconst rates = { EUR: 1.08, GBP: 1.27, USD: 1 };",
  ],
  [
    "cleaned",
    `const _seen = new Set();
const cleaned = [];

for (const order of raw) {
  const amount = Number.parseFloat(order.amount);

  if (_seen.has(order.id) || !Number.isFinite(amount) || amount <= 0) continue;
  _seen.add(order.id);
  cleaned.push({ ...order, store: order.store.trim().toLowerCase(), amount });
}`,
  ],
  ["rejected", "const rejected = raw.length - cleaned.length;"],
  [
    "enriched",
    `const enriched = cleaned.map((order) => ({
  ...order,
  region: regions[order.store] ?? "Other",
  month: order.date.slice(0, 7),
  usd: Math.round(order.amount * rates[order.currency] * 100) / 100,
}));`,
  ],
  [
    "byRegion",
    `const byRegion = Object.entries(Object.groupBy(enriched, (order) => order.region))
  .map(([region, list]) => ({
    region,
    orders: list.length,
    revenue: Math.round(list.reduce((sum, order) => sum + order.usd, 0)),
  }))
  .sort((a, b) => b.revenue - a.revenue);`,
  ],
  [
    "byMonth",
    `const byMonth = Object.entries(Object.groupBy(enriched, (order) => order.month)).map(
  ([month, list]) => ({
    month,
    online: Math.round(list.filter((o) => o.channel === "online").reduce((s, o) => s + o.usd, 0)),
    retail: Math.round(list.filter((o) => o.channel === "retail").reduce((s, o) => s + o.usd, 0)),
  }),
);`,
  ],
  [
    "products",
    `Object.entries(Object.groupBy(enriched, (order) => order.product))
  .map(([product, list]) => ({ product, units: list.length, revenue: Math.round(list.reduce((s, o) => s + o.usd, 0)) }))
  .sort((a, b) => b.revenue - a.revenue)`,
  ],
  [
    "regionChart",
    `chart.bar(byRegion, { x: "region", y: "revenue", title: "Revenue by region, USD" })`,
  ],
  [
    "monthChart",
    `chart.bar(byMonth, { x: "month", y: ["online", "retail"], title: "Monthly revenue by channel, USD" })`,
  ],
  [
    "summary",
    `const _total = byRegion.reduce((sum, row) => sum + row.revenue, 0);

md\`## Summary

\${enriched.length} of \${raw.length} orders passed cleaning, and \${rejected} were
rejected as duplicates or unusable amounts. They brought in
**$\${_total.toLocaleString("en-US")}**, led by \${byRegion[0].region} with
\${Math.round((byRegion[0].revenue / _total) * 100)}% of revenue.\``,
  ],
];

const examples = {
  "pricing.js": pricing,
  "epidemic.js": epidemic,
  "pipeline.js": pipeline,
};

/**
 * Writes the example notebooks into `directory`, creating it if needed, and returns their paths.
 *
 * Fails without writing over a file that already exists.
 */
export async function writeExamples(directory: string): Promise<ReadonlyArray<string>> {
  await NodeFs.mkdir(directory, { recursive: true });
  const written: Array<string> = [];

  for (const [file, cells] of Object.entries(examples)) {
    const path = NodePath.join(directory, file);
    const text = Format.format({
      cells: cells.map(([name, code]) => ({
        id: Protocol.Schemas.CellId.make(name),
        name,
        code,
      })),
      appConfig: {},
    });

    await NodeFs.writeFile(path, text, { flag: "wx" });
    written.push(path);
  }

  return written;
}
