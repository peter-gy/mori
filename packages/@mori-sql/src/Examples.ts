/**
 * Writes the example databases that `mori demo` serves, each with a notebook that
 * explores it.
 *
 * `ecommerce_analytics.duckdb` holds three years of an online shop's orders, returns,
 * campaigns, and web sessions. `city_bikes.duckdb` holds half a year of bike-share
 * trips with station, bike, and weather tables. `research_graph.sqlite` holds an open
 * research graph of papers, authors, institutions, venues, keywords, and citations.
 * Each database gets a `.mori.json` sidecar whose Markdown, parameter, and query cells
 * come before the generated relation cells. The rows come from a seeded generator, so
 * every machine writes the same databases.
 *
 * @module
 */
import * as Path from "node:path";
import { bikes } from "./internal/examples/bikes.ts";
import * as Load from "./internal/examples/load.ts";
import * as Notebook from "./internal/examples/notebook.ts";
import { research } from "./internal/examples/research.ts";
import { store } from "./internal/examples/store.ts";

const examples = [
  { file: "ecommerce_analytics.duckdb", example: store, write: Load.duckdb },
  { file: "city_bikes.duckdb", example: bikes, write: Load.duckdb },
  { file: "research_graph.sqlite", example: research, write: Load.sqlite },
] as const;

/**
 * Writes the example databases and their document sidecars into `directory`: an
 * online store and a bike share in DuckDB, and a research graph in SQLite.
 */
export async function write(directory: string): Promise<void> {
  await Promise.all(
    examples.map(async ({ file, example, write: load }) => {
      const path = Path.join(directory, file);

      await load(path, example.database());
      await Notebook.write(path, example.cells);
    }),
  );
}
