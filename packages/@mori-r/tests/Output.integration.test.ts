import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers/promises";
import { expect, it } from "@effect/vitest";
import * as Engine from "../src/internal/engine.ts";

// An `Rscript` that answers its first request before one stream carried its output, as
// the system may deliver them, since each travels through a pipe of its own.
const script = (late: 1 | 2) => `#!/bin/sh
echo '{"kind":"ready","version":"R"}' >&3
read -r request <&3
echo "\${MORI_R_MARK}1" >&${3 - late}
echo '{"kind":"done","id":1,"status":"succeeded"}' >&3
sleep 0.3
printf 'late\\n%s1\\n' "$MORI_R_MARK" >&${late}
cat <&3 >/dev/null
`;

/** Starts an engine whose `Rscript` is `source`, with what it reports in `seen`. */
async function fake(source: string) {
  const directory = await NodeFs.mkdtemp(
    NodePath.join(NodeOs.tmpdir(), "mori-r-fake-"),
  );
  const path = process.env.PATH;
  const seen: Array<string> = [];

  await NodeFs.writeFile(NodePath.join(directory, "Rscript"), source, { mode: 0o755 });
  process.env.PATH = directory + NodePath.delimiter + (path ?? "");
  const spawned = Engine.spawn(
    {
      console: (_executionId, from, text) => seen.push(`${from}: ${text}`),
      reset: () => seen.push("reset"),
      exit: () => seen.push("exit"),
    },
    [],
  );

  process.env.PATH = path;
  const engine = await spawned;

  return {
    engine,
    seen,
    run: () =>
      engine.run({
        kind: "run",
        executionId: "ex-1",
        run: 1,
        source: "",
        inputs: [],
        outputs: [],
        track: [],
      }),
    stop: async () => {
      await engine.stop();
      await NodeFs.rm(directory, { recursive: true });
    },
  };
}

it.each([
  ["stdout", 1],
  ["stderr", 2],
] as const)("completes a cell only once its %s arrived", async (stream, late) => {
  const { run, seen, stop } = await fake(script(late));

  try {
    const { result } = await run();

    seen.push(result.status);
    expect(seen).toEqual([`${stream}: late\n`, "succeeded"]);
  } finally {
    await stop();
  }
});

it("keeps a worker whose answer to an interrupted cell takes long to arrive", async () => {
  // Answers with a line whose second half comes after the interrupt's grace period.
  const { engine, run, seen, stop } = await fake(`#!/bin/sh
trap '' INT
echo '{"kind":"ready","version":"R"}' >&3
read -r request <&3
printf '%s1\\n' "$MORI_R_MARK"
printf '%s1\\n' "$MORI_R_MARK" >&2
printf '{"kind":"done","id":1,' >&3
sleep 2.5
echo '"status":"succeeded"}' >&3
cat <&3 >/dev/null
`);

  try {
    const answered = run();

    await NodeTimers.setTimeout(300);
    engine.interrupt();
    seen.push((await answered).result.status);
    expect(seen).toEqual(["cancelled"]);
  } finally {
    await stop();
  }
});
