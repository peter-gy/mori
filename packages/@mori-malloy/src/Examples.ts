/**
 * Writes the example Malloy project that `mori demo` serves.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import { DuckDBInstance } from "@duckdb/node-api";

const examples = new URL("../examples/", import.meta.url);

/**
 * The shop's data as SQL. Each value derives from its row number, so every call
 * writes the same rows.
 */
const tables = {
  customers: `
    SELECT
      i AS id,
      ['Ada', 'Ben', 'Chloe', 'Dev', 'Eun', 'Femi', 'Gus', 'Hana',
       'Ivo', 'June', 'Kofi', 'Lena', 'Mateo', 'Nia', 'Omar', 'Priya'][1 + i % 16]
        || ' ' ||
      ['Moss', 'Reyes', 'Sato', 'Okafor', 'Lund', 'Varga', 'Costa', 'Ng',
       'Silva', 'Novak', 'Haddad', 'Kim', 'Bauer', 'Duarte', 'Ito'][1 + (i // 16) % 15]
        AS name,
      ['North', 'South', 'East', 'West'][1 + (i * 3) % 4] AS region,
      ['Regular', 'Office', 'Student'][1 + (i * 5) % 3] AS segment,
      DATE '2023-01-01' + CAST((i * 37) % 540 AS INTEGER) AS signed_up
    FROM range(1, 241) AS t(i)`,
  products: `
    SELECT
      i AS id,
      ['Espresso beans', 'Filter roast', 'Decaf', 'Green tea', 'Chai', 'Oolong',
       'Pour-over kit', 'Grinder', 'Kettle', 'Shortbread', 'Brownie', 'Granola'][i] AS name,
      ['Coffee', 'Coffee', 'Coffee', 'Tea', 'Tea', 'Tea',
       'Brewing', 'Brewing', 'Brewing', 'Snacks', 'Snacks', 'Snacks'][i] AS category,
      [14.5, 12.0, 13.0, 9.5, 8.0, 11.0, 32.0, 58.0, 45.0, 4.5, 3.5, 6.0][i] AS price
    FROM range(1, 13) AS t(i)`,
  orders: `
    SELECT
      i AS id,
      -- A few regulars order most days, and most customers now and then.
      1 + CAST(floor(239 * pow(((i * 2654435761) % 4294967296) / 4294967296.0, 1.6)) AS INTEGER)
        AS customer_id,
      1 + ((i * 104729) % 97) % 12 AS product_id,
      1 + (i * 31) % 4 AS quantity,
      TIMESTAMP '2024-01-01 08:00:00'
        + to_days(CAST((i * 7) % 366 AS INTEGER))
        + to_minutes(CAST((i * 53) % 600 AS INTEGER)) AS ordered_at,
      CASE WHEN i % 17 = 0 THEN 'returned' ELSE 'complete' END AS status
    FROM range(1, 6001) AS t(i)`,
};

/** Writes the shop's tables as Parquet files in `directory`. */
async function writeData(directory: string) {
  await NodeFs.mkdir(directory, { recursive: true });
  const instance = await DuckDBInstance.create(":memory:");

  try {
    const connection = await instance.connect();

    try {
      for (const [name, sql] of Object.entries(tables)) {
        const path = NodePath.join(directory, name + ".parquet").replaceAll("'", "''");

        await connection.run(`COPY (${sql}) TO '${path}' (FORMAT PARQUET)`);
      }
    } finally {
      connection.closeSync();
    }
  } finally {
    instance.closeSync();
  }
}

/** Copies the files under `from` into `to`, keeping their relative paths. */
async function copy(from: URL, to: string) {
  for (const entry of await NodeFs.readdir(from, { withFileTypes: true })) {
    const target = NodePath.join(to, entry.name);

    if (entry.isDirectory()) {
      await NodeFs.mkdir(target, { recursive: true });
      await copy(new URL(entry.name + "/", from), target);
    } else {
      await NodeFs.copyFile(new URL(entry.name, from), target);
    }
  }
}

/**
 * Writes the example project into `directory`, creating it when it is missing, and
 * answers the directory.
 *
 * A directory that already has files is left as it is, so edits made in the browser
 * survive the next call. `models/catalog.malloy` describes customers and products,
 * `models/orders.malloy` imports it and joins both onto every order, and
 * `shop.malloynb` queries the orders under two givens. The orders, customers, and
 * products are Parquet files in `data/`.
 */
export async function writeExamples(directory: string): Promise<string> {
  await NodeFs.mkdir(directory, { recursive: true });

  if ((await NodeFs.readdir(directory)).length === 0) {
    await copy(examples, directory);
    await writeData(NodePath.join(directory, "data"));
  }

  return directory;
}
