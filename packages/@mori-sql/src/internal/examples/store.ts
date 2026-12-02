/**
 * Larkspur, an online shop for outdoor and home goods, as a DuckDB database.
 *
 * Three years of customers, orders, order lines, returns, campaigns, and web sessions.
 * Customers order on a seasonal renewal process until they lapse, so cohorts decay,
 * December peaks, and companion categories land in the same basket.
 *
 * @module
 */
import * as Notebook from "./notebook.ts";
import { person } from "./names.ts";
import { Random, round } from "./random.ts";
import { byTime } from "./load.ts";
import type { Database, Value } from "./load.ts";

const start = Date.UTC(2023, 0, 1);
const end = Date.UTC(2026, 0, 1);
const day = 86_400_000;

const countries = [
  ["DE", "Berlin", 0.2],
  ["DE", "Munich", 0.06],
  ["FR", "Lyon", 0.08],
  ["FR", "Paris", 0.08],
  ["NL", "Utrecht", 0.09],
  ["ES", "Valencia", 0.08],
  ["IT", "Turin", 0.08],
  ["SE", "Gothenburg", 0.05],
  ["GB", "Leeds", 0.1],
  ["US", "Denver", 0.1],
  ["US", "Portland", 0.08],
] as const;

const channels = [
  ["search", 0.34],
  ["social", 0.22],
  ["referral", 0.12],
  ["newsletter", 0.14],
  ["direct", 0.18],
] as const;

interface Category {
  readonly id: number;
  readonly name: string;
  readonly parent: number | null;
  readonly price: number;
  readonly nouns: ReadonlyArray<string>;
  readonly returns: number;
  readonly season: "summer" | "winter" | "even";
}

const departments = [
  [1, "Outdoor"],
  [2, "Apparel"],
  [3, "Home"],
  [4, "Garden"],
] as const;

const categories: ReadonlyArray<Category> = [
  {
    id: 10,
    name: "Tents",
    parent: 1,
    price: 220,
    nouns: ["2P Tent", "Dome Tent", "Tarp Shelter", "Bivy"],
    returns: 0.05,
    season: "summer",
  },
  {
    id: 11,
    name: "Sleeping bags",
    parent: 1,
    price: 140,
    nouns: ["Down Bag", "Quilt", "Synthetic Bag", "Liner"],
    returns: 0.06,
    season: "summer",
  },
  {
    id: 12,
    name: "Backpacks",
    parent: 1,
    price: 110,
    nouns: ["Daypack", "40L Pack", "Rolltop", "Hip Pack"],
    returns: 0.07,
    season: "summer",
  },
  {
    id: 13,
    name: "Cookware",
    parent: 1,
    price: 45,
    nouns: ["Stove", "Pot Set", "Mug", "Spork"],
    returns: 0.03,
    season: "summer",
  },
  {
    id: 20,
    name: "Jackets",
    parent: 2,
    price: 180,
    nouns: ["Shell Jacket", "Puffer", "Fleece", "Rain Jacket"],
    returns: 0.14,
    season: "winter",
  },
  {
    id: 21,
    name: "Footwear",
    parent: 2,
    price: 130,
    nouns: ["Trail Shoe", "Hiking Boot", "Camp Slipper", "Approach Shoe"],
    returns: 0.19,
    season: "even",
  },
  {
    id: 22,
    name: "Base layers",
    parent: 2,
    price: 55,
    nouns: ["Merino Tee", "Long Johns", "Zip Neck", "Liner Socks"],
    returns: 0.11,
    season: "winter",
  },
  {
    id: 30,
    name: "Lighting",
    parent: 3,
    price: 70,
    nouns: ["Lantern", "Desk Lamp", "String Lights", "Headlamp"],
    returns: 0.04,
    season: "winter",
  },
  {
    id: 31,
    name: "Textiles",
    parent: 3,
    price: 48,
    nouns: ["Wool Throw", "Cushion", "Picnic Rug", "Hammock"],
    returns: 0.06,
    season: "even",
  },
  {
    id: 32,
    name: "Kitchen",
    parent: 3,
    price: 34,
    nouns: ["Enamel Plate", "Coffee Press", "Bottle", "Bread Tin"],
    returns: 0.03,
    season: "even",
  },
  {
    id: 40,
    name: "Tools",
    parent: 4,
    price: 32,
    nouns: ["Trowel", "Pruner", "Hand Fork", "Hori Knife"],
    returns: 0.04,
    season: "summer",
  },
  {
    id: 41,
    name: "Planters",
    parent: 4,
    price: 26,
    nouns: ["Terracotta Pot", "Raised Bed", "Window Box", "Seed Tray"],
    returns: 0.05,
    season: "summer",
  },
];

/** Categories that land in the same basket, by the category that started it. */
const companions = new Map<number, ReadonlyArray<number>>([
  [10, [11, 13, 30]],
  [11, [10, 22]],
  [12, [13, 32]],
  [13, [12, 32]],
  [20, [22, 21]],
  [21, [22, 12]],
  [22, [20]],
  [30, [31]],
  [31, [30, 32]],
  [32, [31]],
  [40, [41]],
  [41, [40]],
]);

const qualifiers = [
  "Ridge",
  "Alder",
  "Fjell",
  "Cinder",
  "Harbor",
  "Juniper",
  "Moraine",
  "Tarn",
  "Lumen",
  "Sorrel",
];

const campaigns = [
  ["SPRING23", "Spring kit-up", "newsletter", "2023-03-15", "2023-04-15", 0.1],
  ["TRAIL23", "Trail season", "social", "2023-06-01", "2023-06-30", 0.15],
  ["BF23", "Black Friday", "search", "2023-11-20", "2023-11-30", 0.25],
  ["WINTER23", "Winter layers", "newsletter", "2023-12-05", "2023-12-24", 0.12],
  ["SPRING24", "Spring kit-up", "newsletter", "2024-03-15", "2024-04-15", 0.1],
  ["TRAIL24", "Trail season", "social", "2024-06-01", "2024-06-30", 0.15],
  ["FRIEND24", "Bring a friend", "referral", "2024-09-01", "2024-10-15", 0.2],
  ["BF24", "Black Friday", "search", "2024-11-25", "2024-12-02", 0.25],
  ["SPRING25", "Spring kit-up", "newsletter", "2025-03-15", "2025-04-15", 0.1],
  ["TRAIL25", "Trail season", "social", "2025-06-01", "2025-06-30", 0.15],
  ["GARDEN25", "Grow your own", "newsletter", "2025-04-20", "2025-05-20", 0.12],
  ["BF25", "Black Friday", "search", "2025-11-24", "2025-12-01", 0.3],
] as const;

const returnReasons = {
  Apparel: [
    ["wrong size", 0.55],
    ["not as pictured", 0.2],
    ["changed mind", 0.15],
    ["damaged", 0.1],
  ],
  other: [
    ["damaged", 0.35],
    ["not as pictured", 0.25],
    ["changed mind", 0.3],
    ["wrong size", 0.1],
  ],
} as const;

/** How busy a calendar month is for a season, with December and late November peaks. */
function seasonal(time: number, season: Category["season"] | "all") {
  const date = new Date(time);
  const month = date.getUTCMonth();
  const holiday =
    month === 11 ? 1.9 : month === 10 && date.getUTCDate() >= 20 ? 2.2 : 1;
  const summer =
    [0.6, 0.7, 0.95, 1.2, 1.35, 1.45, 1.4, 1.25, 1, 0.8, 0.7, 0.75][month] ?? 1;
  const winter =
    [1.3, 1.1, 0.9, 0.7, 0.6, 0.5, 0.5, 0.6, 0.85, 1.15, 1.35, 1.45][month] ?? 1;

  return holiday * (season === "summer" ? summer : season === "winter" ? winter : 1);
}

const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);

/** Generates every table of the store. */
function database(): Database {
  const random = new Random(20_230_101);
  const products: Array<{
    id: number;
    category: Category;
    price: number;
    cost: number;
    weight: number;
  }> = [];
  const productRows: Array<Array<Value>> = [];

  for (const category of categories) {
    for (let index = 0; index < 34; index++) {
      const id = category.id * 100 + index;
      const price =
        Math.round(Math.max(6, random.lognormal(category.price, 0.35))) - 0.01;
      const cost = round(price * random.uniform(0.32, 0.62));
      const noun = category.nouns[index % category.nouns.length];
      const title =
        random.pick(qualifiers) +
        " " +
        noun +
        (index >= category.nouns.length * 2
          ? " " + ["Lite", "Pro", "Plus", "Classic"][index % 4]
          : "");
      const tags = [category.name.toLowerCase()];

      if (random.chance(0.3)) {
        tags.push("recycled");
      }
      if (random.chance(0.15)) {
        tags.push("bestseller");
      }
      if (price > category.price * 1.4) {
        tags.push("premium");
      }

      // Zipf-like popularity within the category.
      const weight = 1 / (index + 1) ** 0.9;
      products.push({ id, category, price, cost, weight });
      productRows.push([
        id,
        "LK-" + String(id).padStart(5, "0"),
        title,
        category.id,
        price,
        cost,
        new Date(start + random.int(-400, 700) * day),
        tags,
      ]);
    }
  }

  const byCategory = new Map(
    categories.map((category) => [
      category.id,
      products.flatMap((product) =>
        product.category === category ? [[product, product.weight] as const] : [],
      ),
    ]),
  );

  const customerRows: Array<Array<Value>> = [];
  const orderRows: Array<Array<Value>> = [];
  const itemRows: Array<Array<Value>> = [];
  const returnRows: Array<Array<Value>> = [];
  const sessionRows: Array<Array<Value>> = [];
  let orderId = 100_000;
  let sessionId = 1;

  const campaign = (time: number, optIn: boolean) => {
    const iso = isoDay(time);
    const active = campaigns.find(([, , , from, to]) => iso >= from && iso <= to);

    return active && optIn && random.chance(0.45) ? active : undefined;
  };

  for (let id = 1; id <= 6000; id++) {
    // Signups accelerate as the shop grows.
    const signedUp =
      start + Math.floor((end - start - 20 * day) * Math.sqrt(random.next()));
    const [country, city] = random.weighted(
      countries.map(([c, t, w]) => [[c, t] as const, w] as const),
    );
    const channel = random.weighted(channels);
    const optIn = random.chance(channel === "newsletter" ? 0.9 : 0.55);
    const loyalty =
      random.lognormal(1, 0.6) *
      (channel === "referral" ? 1.4 : channel === "social" ? 0.75 : 1);
    const meanGap = 40 / loyalty;
    const lapse = Math.min(0.4, 0.08 + 0.08 / loyalty);
    const favourite = random.weighted(
      categories.map(
        (category) => [category, category.parent === 1 ? 1.4 : 1] as const,
      ),
    );

    customerRows.push([
      id,
      person(random),
      "customer" + id + "@example.com",
      new Date(signedUp),
      country,
      city,
      channel,
      optIn,
    ]);

    let time = signedUp + random.exponential(10) * day;

    while (time < end) {
      // Thinning against the seasonal rate keeps the renewal process seasonal.
      if (random.next() * 2.2 < seasonal(time, "all")) {
        const ordered =
          time + random.int(7, 22) * 3_600_000 + random.int(0, 59) * 60_000;
        if (ordered >= end) {
          break;
        }
        const code = campaign(ordered, optIn);
        const discount = code ? code[5] : 0;
        const fresh = ordered > end - 8 * day;
        const cancelled = !fresh && random.chance(0.025);
        const first = random.chance(0.6)
          ? favourite
          : random.weighted(
              categories.map((c) => [c, seasonal(ordered, c.season)] as const),
            );
        const lines: Array<number> = [first.id];
        const extra = random.poisson(0.85);

        for (let n = 0; n < extra; n++) {
          const pool = companions.get(first.id) ?? [];
          lines.push(
            random.chance(0.5) && pool.length
              ? random.pick(pool)
              : random.pick(categories).id,
          );
        }

        orderId++;
        let returned = false;

        lines.forEach((categoryId, index) => {
          const product = random.weighted(byCategory.get(categoryId) ?? []);
          const quantity =
            product.price < 40 ? 1 + random.poisson(0.6) : random.chance(0.08) ? 2 : 1;
          const unitPrice = round(product.price * (1 - discount));

          itemRows.push([orderId, index + 1, product.id, quantity, unitPrice]);

          const department = product.category.parent === 2 ? "Apparel" : "other";
          if (
            !cancelled &&
            !fresh &&
            random.chance(product.category.returns * (discount > 0.2 ? 1.3 : 1))
          ) {
            returned = true;
            returnRows.push([
              orderId,
              index + 1,
              new Date(ordered + random.int(6, 30) * day),
              random.weighted(returnReasons[department]),
              round(unitPrice * quantity),
            ]);
          }
        });

        const status = cancelled
          ? "cancelled"
          : fresh
            ? "shipped"
            : returned
              ? "returned"
              : "delivered";
        orderRows.push([
          orderId,
          id,
          new Date(ordered),
          status,
          code ? code[0] : null,
          country,
        ]);

        const source = code
          ? code[2]
          : random.chance(0.5)
            ? channel
            : random.weighted(channels);
        sessionRows.push([
          sessionId++,
          id,
          new Date(ordered - random.int(2, 25) * 60_000),
          source,
          first.name,
          random.int(3, 18),
          orderId,
        ]);

        if (random.chance(lapse)) {
          break;
        }
      }
      time += random.exponential((meanGap / 2.2) * 1.6) * day;
    }

    // Browsing sessions that did not end in an order.
    const browsing = random.poisson(4 * loyalty);
    for (let n = 0; n < browsing; n++) {
      const at = signedUp + random.next() * (end - signedUp);
      if (random.next() * 2.2 < seasonal(at, "all")) {
        sessionRows.push([
          sessionId++,
          id,
          new Date(at),
          random.weighted(channels),
          random.pick(categories).name,
          random.int(1, 9),
          null,
        ]);
      }
    }
  }

  // Anonymous visitors.
  for (let n = 0; n < 22_000; n++) {
    const at = start + random.next() * (end - start);
    sessionRows.push([
      sessionId++,
      null,
      new Date(at),
      random.weighted(channels),
      random.pick(categories).name,
      random.int(1, 5),
      null,
    ]);
  }

  sessionRows.sort(byTime(2));
  sessionRows.forEach((row, index) => {
    row[0] = index + 1;
  });

  return {
    schema: `
CREATE SCHEMA shop;
CREATE SCHEMA analytics;
CREATE TABLE shop.categories(id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, parent_id INTEGER REFERENCES shop.categories(id));
CREATE TABLE shop.customers(id INTEGER PRIMARY KEY, name VARCHAR NOT NULL, email VARCHAR NOT NULL, signed_up DATE NOT NULL, country VARCHAR NOT NULL, city VARCHAR NOT NULL, acquisition_channel VARCHAR NOT NULL, marketing_opt_in BOOLEAN NOT NULL);
CREATE TABLE shop.products(id INTEGER PRIMARY KEY, sku VARCHAR NOT NULL UNIQUE, title VARCHAR NOT NULL, category_id INTEGER NOT NULL REFERENCES shop.categories(id), list_price DECIMAL(8,2) NOT NULL, unit_cost DECIMAL(8,2) NOT NULL, launched DATE, tags VARCHAR[]);
CREATE TABLE shop.campaigns(code VARCHAR PRIMARY KEY, name VARCHAR NOT NULL, channel VARCHAR NOT NULL, starts DATE NOT NULL, ends DATE NOT NULL, discount DECIMAL(4,2) NOT NULL);
CREATE TABLE shop.orders(id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES shop.customers(id), placed_at TIMESTAMP NOT NULL, status VARCHAR NOT NULL, campaign_code VARCHAR REFERENCES shop.campaigns(code), ship_country VARCHAR NOT NULL);
CREATE TABLE shop.order_items(order_id INTEGER NOT NULL REFERENCES shop.orders(id), line INTEGER NOT NULL, product_id INTEGER NOT NULL REFERENCES shop.products(id), quantity INTEGER NOT NULL, unit_price DECIMAL(8,2) NOT NULL, PRIMARY KEY(order_id, line));
CREATE TABLE shop.returns(order_id INTEGER NOT NULL, line INTEGER NOT NULL, returned_at TIMESTAMP NOT NULL, reason VARCHAR NOT NULL, refund DECIMAL(9,2) NOT NULL, PRIMARY KEY(order_id, line), FOREIGN KEY(order_id, line) REFERENCES shop.order_items(order_id, line));
CREATE TABLE shop.sessions(id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES shop.customers(id), started_at TIMESTAMP NOT NULL, source VARCHAR NOT NULL, landing_category VARCHAR NOT NULL, pages INTEGER NOT NULL, order_id INTEGER REFERENCES shop.orders(id));
`,
    tables: [
      // Departments load first so their categories can reference them.
      {
        name: "shop.categories",
        rows: departments.map(([id, name]) => [id, name, null]),
      },
      {
        name: "shop.categories",
        rows: categories.map((category) => [
          category.id,
          category.name,
          category.parent,
        ]),
      },
      { name: "shop.customers", rows: customerRows },
      { name: "shop.products", rows: productRows },
      {
        name: "shop.campaigns",
        rows: campaigns.map(([code, name, channel, from, to, discount]) => [
          code,
          name,
          channel,
          new Date(from),
          new Date(to),
          discount,
        ]),
      },
      { name: "shop.orders", rows: orderRows },
      { name: "shop.order_items", rows: itemRows },
      { name: "shop.returns", rows: returnRows },
      { name: "shop.sessions", rows: sessionRows },
    ],
    views: `
CREATE VIEW analytics.order_lines AS
SELECT i.order_id, i.line, o.customer_id, o.placed_at, o.status, o.ship_country AS country,
  d.name AS department, c.name AS category, p.title AS product, i.quantity, i.unit_price,
  i.quantity * i.unit_price AS revenue,
  i.quantity * (i.unit_price - p.unit_cost) AS margin,
  r.order_id IS NOT NULL AS returned, r.reason AS return_reason
FROM shop.order_items i
JOIN shop.orders o ON o.id = i.order_id
JOIN shop.products p ON p.id = i.product_id
JOIN shop.categories c ON c.id = p.category_id
JOIN shop.categories d ON d.id = c.parent_id
LEFT JOIN shop.returns r ON r.order_id = i.order_id AND r.line = i.line;

CREATE VIEW analytics.monthly_revenue AS
SELECT date_trunc('month', placed_at)::DATE AS month,
  count(DISTINCT order_id) AS orders,
  count(DISTINCT customer_id) AS customers,
  sum(revenue) FILTER (WHERE NOT returned) AS net_revenue,
  sum(margin) FILTER (WHERE NOT returned) AS margin,
  round(sum(margin) FILTER (WHERE NOT returned) / sum(revenue) FILTER (WHERE NOT returned), 3) AS margin_rate,
  round(avg(returned::INTEGER), 3) AS return_rate
FROM analytics.order_lines
WHERE status <> 'cancelled'
GROUP BY ALL
ORDER BY month;

CREATE VIEW analytics.customer_ltv_segments AS
SELECT c.id AS customer_id, c.country, c.acquisition_channel,
  min(l.placed_at)::DATE AS first_order, max(l.placed_at)::DATE AS last_order,
  count(DISTINCT l.order_id) AS orders,
  coalesce(sum(l.revenue) FILTER (WHERE NOT l.returned), 0) AS lifetime_revenue,
  CASE
    WHEN coalesce(sum(l.revenue) FILTER (WHERE NOT l.returned), 0) >= 1500 THEN 'vip'
    WHEN coalesce(sum(l.revenue) FILTER (WHERE NOT l.returned), 0) >= 500 THEN 'high'
    ELSE 'standard'
  END AS segment
FROM shop.customers c
JOIN analytics.order_lines l ON l.customer_id = c.id AND l.status <> 'cancelled'
GROUP BY ALL;

CREATE VIEW analytics.cohort_retention AS
WITH firsts AS (
  SELECT customer_id, date_trunc('month', min(placed_at)) AS cohort FROM shop.orders GROUP BY customer_id
), active AS (
  SELECT DISTINCT o.customer_id, f.cohort,
    date_diff('month', f.cohort, date_trunc('month', o.placed_at)) AS months_after
  FROM shop.orders o JOIN firsts f USING (customer_id)
)
SELECT cohort::DATE AS cohort, months_after, count(*) AS customers,
  round(count(*) / first_value(count(*)) OVER (PARTITION BY cohort ORDER BY months_after), 3) AS retained
FROM active GROUP BY cohort, months_after ORDER BY cohort, months_after;

CREATE VIEW analytics.category_returns AS
SELECT department, category, count(*) AS lines,
  count(*) FILTER (WHERE returned) AS returned_lines,
  round(avg(returned::INTEGER), 3) AS return_rate,
  mode(return_reason) AS top_reason
FROM analytics.order_lines WHERE status <> 'cancelled'
GROUP BY ALL ORDER BY return_rate DESC;

CREATE VIEW analytics.funnel AS
SELECT date_trunc('month', started_at)::DATE AS month, source,
  count(*) AS sessions, count(order_id) AS orders,
  round(count(order_id) / count(*), 4) AS conversion
FROM shop.sessions GROUP BY ALL ORDER BY month, source;
`,
  };
}

/** The notebook that walks through the store. */
const cells: ReadonlyArray<Notebook.Cell> = [
  Notebook.md(
    "intro",
    `
    # Larkspur store

    Larkspur sells outdoor gear and homeware online in eight countries. This database
    holds three years of it: 6,000 customers, roughly 30,000 orders and their lines,
    returns, discount campaigns, and every web session. The \`shop\` schema holds the
    raw tables and \`analytics\` the views the queries below build on.

    Each query reads the parameter cells above it. Change a parameter under
    **Inputs** and every query that reads it runs again.
    `,
  ),
  Notebook.md(
    "months-note",
    `
    ## Revenue and margin by month

    Net revenue leaves out returned lines. Watch the late-November spike from the
    Black Friday campaigns and the summer swell of tents and backpacks.
    `,
  ),
  Notebook.parameter("since", "2024-01-01", "first day the queries look at"),
  Notebook.query(
    "monthly",
    `
    SELECT month, orders, customers, net_revenue, margin, margin_rate, return_rate
    FROM analytics.monthly_revenue
    WHERE month >= {since}::DATE
    ORDER BY month
    `,
  ),
  Notebook.md(
    "lines-note",
    `
    ## Every order line since then

    Tens of thousands of rows. Sort by \`margin\`, read the histogram of
    \`unit_price\` in its header, or select a bar under \`department\` to filter.
    **Selection SQL** turns the filters and sort into a query cell, and the
    downloads in **Table actions** save the rows.
    `,
  ),
  Notebook.query(
    "lines",
    `
    SELECT * FROM analytics.order_lines
    WHERE placed_at >= {since}::DATE
    ORDER BY placed_at
    `,
  ),
  Notebook.md(
    "cohorts-note",
    `
    ## Do customers come back?

    A cohort is the month of a customer's first order. The table shows the share
    of each cohort that ordered again a given number of months later.
    `,
  ),
  Notebook.parameter("months_after", 6, "months after the first order"),
  Notebook.query(
    "retention",
    `
    SELECT cohort,
      max(customers) FILTER (WHERE months_after = 0) AS cohort_size,
      max(retained) FILTER (WHERE months_after = 1) AS after_1_month,
      max(retained) FILTER (WHERE months_after = 3) AS after_3_months,
      max(retained) FILTER (WHERE months_after = {months_after}) AS after_chosen_months
    FROM analytics.cohort_retention
    WHERE cohort >= {since}::DATE
    GROUP BY cohort
    ORDER BY cohort
    `,
  ),
  Notebook.md(
    "baskets-note",
    `
    ## What sells together

    Pairs of categories that share an order. Lift above 1 means the pair appears
    together more often than independent picks would. Raise \`min_orders\` to keep
    only well-supported pairs.
    `,
  ),
  Notebook.parameter("min_orders", 40, "orders a pair needs"),
  Notebook.query(
    "pairs",
    `
    WITH baskets AS (
      SELECT DISTINCT order_id, category FROM analytics.order_lines
      WHERE status <> 'cancelled' AND placed_at >= {since}::DATE
    ), sizes AS (
      SELECT category, count(*) AS orders FROM baskets GROUP BY category
    ), total AS (
      SELECT count(DISTINCT order_id) AS orders FROM baskets
    ), pairs AS (
      SELECT a.category AS first, b.category AS second, count(*) AS together
      FROM baskets a JOIN baskets b ON a.order_id = b.order_id AND a.category < b.category
      GROUP BY ALL
    )
    SELECT first, second, together,
      round(together / x.orders, 3) AS share_of_first,
      round(together * total.orders / (x.orders * y.orders), 2) AS lift
    FROM pairs
    JOIN sizes x ON x.category = first
    JOIN sizes y ON y.category = second
    CROSS JOIN total
    WHERE together >= {min_orders}
    ORDER BY lift DESC
    `,
  ),
  Notebook.md(
    "returns-note",
    `
    ## Where returns eat the margin

    Products whose return rate passes \`return_alert\`, with the margin their
    refunded lines would have earned. Footwear and jackets come back for size.
    `,
  ),
  Notebook.parameter("return_alert", 0.12, "return rate that flags a product"),
  Notebook.query(
    "returns",
    `
    SELECT department, category, product,
      count(*) AS lines,
      round(avg(returned::INTEGER), 3) AS return_rate,
      round(sum(margin) FILTER (WHERE returned), 2) AS margin_lost,
      mode(return_reason) AS top_reason
    FROM analytics.order_lines
    WHERE status <> 'cancelled' AND placed_at >= {since}::DATE
    GROUP BY ALL
    HAVING count(*) >= 20 AND avg(returned::INTEGER) >= {return_alert}
    ORDER BY margin_lost DESC
    `,
  ),
  Notebook.md(
    "value-note",
    `
    ## Which channels bring valuable customers

    \`analytics.customer_ltv_segments\` sums each customer's net revenue. Customers
    at or above \`ltv_threshold\` count as valuable. Compare their share across the
    channels that acquired them.
    `,
  ),
  Notebook.parameter("ltv_threshold", 500, "lifetime revenue of a valuable customer"),
  Notebook.query(
    "channels",
    `
    SELECT acquisition_channel,
      count(*) AS customers,
      count(*) FILTER (WHERE lifetime_revenue >= {ltv_threshold}) AS valuable,
      round(avg((lifetime_revenue >= {ltv_threshold})::INTEGER), 3) AS valuable_share,
      round(median(lifetime_revenue), 2) AS median_ltv,
      round(avg(orders), 2) AS mean_orders
    FROM analytics.customer_ltv_segments
    GROUP BY ALL
    ORDER BY valuable_share DESC
    `,
  ),
  Notebook.md(
    "explore",
    `
    ## Keep exploring

    Open **Database** to browse every table with its keys, definitions, and column
    profiles, and choose **Insert query** to start a query of your own.
    `,
  ),
];

/** The database and the notebook that explores it. */
export const store = { database, cells };
