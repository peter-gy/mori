/**
 * Splits a Vitest run into shards of about equal duration, and records the per-file
 * durations it balances by from JUnit reports.
 *
 * Vitest's own `--shard` gives each shard the same number of files, picked by a hash of
 * their paths, so two of the slowest files can land on one runner while another
 * finishes early. {@link Sequencer} instead hands the slowest remaining file to the
 * shard with the least work so far, weighing each file by its time in
 * [durations.json](durations.json). A file missing from the table weighs as much as
 * the median file of the run.
 *
 * Refresh the table from a CI run's reports after adding a slow file or when the
 * shards drift apart:
 *
 * ```sh
 * gh run download <run> --pattern 'tests-*' --dir .cache/reports
 * bun scripts/shard.ts .cache/reports/*\/tests.xml
 * ```
 *
 * @module
 */
import * as NodeFs from "node:fs";
import * as NodePath from "node:path";
import * as NodeUrl from "node:url";
import { BaseSequencer } from "vite-plus/test/node";
import type { TestSpecification } from "vite-plus/test/node";

const root = NodeUrl.fileURLToPath(new URL("../", import.meta.url));
const table = NodePath.join(root, "scripts/durations.json");

/** Seconds each test file took in CI, by its path from the repository root. */
const durations = (): Map<string, number> => {
  if (!NodeFs.existsSync(table)) {
    return new Map();
  }
  const recorded: unknown = JSON.parse(NodeFs.readFileSync(table, "utf8"));
  return new Map(
    Object.entries(recorded ?? {}).flatMap(([file, seconds]) =>
      typeof seconds === "number" ? [[file, seconds] as const] : [],
    ),
  );
};

/** A test file's path from the repository root, as JUnit reports name it. */
const path = (file: TestSpecification) =>
  NodePath.relative(root, file.moduleId).split(NodePath.sep).join("/");

/**
 * Assigns files to shards longest first, each to the shard with the least recorded
 * time, and keeps the files of the shard Vitest's `--shard=<index>/<count>` names.
 */
export class Sequencer extends BaseSequencer {
  override async shard(files: Array<TestSpecification>) {
    const { shard } = this.ctx.config;
    if (shard === undefined) {
      return files;
    }
    const seconds = durations();
    const known = files
      .flatMap((file) => seconds.get(path(file)) ?? [])
      .sort((a, b) => a - b);
    const median = known[Math.floor(known.length / 2)] ?? 1;
    const weighed = files
      .map((file) => ({
        file,
        path: path(file),
        weight: seconds.get(path(file)) ?? median,
      }))
      .sort((a, b) => b.weight - a.weight || (a.path < b.path ? -1 : 1));
    const loads = Array.from({ length: shard.count }, () => 0);
    const mine: Array<TestSpecification> = [];
    for (const { file, weight } of weighed) {
      const lightest = loads.indexOf(Math.min(...loads));
      loads[lightest] += weight;
      if (lightest === shard.index - 1) {
        mine.push(file);
      }
    }
    return mine;
  }
}

if (import.meta.main) {
  const recorded = durations();
  for (const report of process.argv.slice(2)) {
    const xml = NodeFs.readFileSync(report, "utf8");
    for (const [, attributes = ""] of xml.matchAll(/<testsuite ([^>]*)>/g)) {
      const name = /\bname="([^"]+)"/.exec(attributes)?.[1];
      const time = /\btime="([^"]+)"/.exec(attributes)?.[1];
      if (name !== undefined && time !== undefined) {
        recorded.set(name, Math.round(Number(time) * 10) / 10);
      }
    }
  }
  const sorted = Object.fromEntries(
    [...recorded]
      .filter(([file]) => NodeFs.existsSync(NodePath.join(root, file)))
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  NodeFs.writeFileSync(table, JSON.stringify(sorted, null, 2) + "\n");
}
