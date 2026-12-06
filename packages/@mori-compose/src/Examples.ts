/**
 * Writes the example composite notebooks that `mori demo` serves.
 *
 * The notebooks live in the repository's `examples/compose`. `rides.mori` replays a
 * weekday hour of a linked bike-share database on an animated Lua map, with live
 * hour, rain, and temperature values that rerun its DuckDB and JavaScript cells.
 * `fireflies.mori` integrates coupled oscillators in JavaScript, measures the runs in
 * DuckDB, and draws the meadow in Lua. `members.mori` forecasts a membership from a
 * linked DuckDB view and `pricing.js` with a Python Monte Carlo, and `checkout.mori`
 * links `members.mori`, the stock marimo notebook `queueing.py`, and the shop's
 * orders, asks for a till's cost with `input()`, and animates the busiest hour in Lua.
 * `coffee.mori` models a café's day in Malloy over a DuckDB menu and JavaScript
 * orders, draws it in Lua, and links the regulars a Malloy notebook queries.
 * `conference.mori` weighs an in-person conference against an online one with every
 * engine, and links a SQLite database, a JavaScript, a Lua, and a Malloy notebook,
 * `coffee.mori`, and the stock marimo notebook `carbon_budget.py`.
 * `marimo.mori` fetches marimo's releases and the commits to its host protocol from
 * GitHub under a live release count, places each commit in a release with DuckDB,
 * models the changes in Malloy, forecasts the next protocol change in Python, charts
 * and draws in JavaScript and Lua, links a document on every other host including the
 * Hurl notebook `protocol.hurl`, and holds two requests that publish the forecast to
 * the JavaScript host until someone runs them.
 *
 * @module
 */
import * as NodeFs from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";

/** The composite notebooks in the repository's `examples/compose`. */
const examples = NodeUrl.fileURLToPath(
  new URL("../../../examples/compose", import.meta.url),
);

/**
 * Writes the example notebooks into `directory`, creating the directory when it is
 * missing and refusing to replace a file already there. Answers the paths it wrote.
 */
export async function writeExamples(directory: string): Promise<ReadonlyArray<string>> {
  const names = (await NodeFs.readdir(examples)).filter((name) =>
    name.endsWith(".mori"),
  );

  await NodeFs.mkdir(directory, { recursive: true });

  return Promise.all(
    names.toSorted().map(async (name) => {
      const path = NodePath.join(directory, name);

      await NodeFs.copyFile(
        NodePath.join(examples, name),
        path,
        NodeFs.constants.COPYFILE_EXCL,
      );

      return path;
    }),
  );
}
