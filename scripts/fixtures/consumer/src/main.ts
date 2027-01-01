/**
 * Plays a short scenario between the host and its clients, and prints what they saw as
 * JSON. Name another build of `Client.ts` as the argument to play with that one.
 *
 * @module
 */
import { Effect } from "effect";
import * as Records from "mori/core/Records";
import * as Calculator from "./Calculator.ts";

const client: typeof import("./Client.ts") = await import(
  process.argv[2] ?? "./Client.ts"
);
const token = "secret";

/** What happened in the host's process: how each run ended, and what was released. */
const history: Array<string> = [];

/** Adds the numbers of a cell. The code `forever` runs until somebody ends it. */
const evaluate: Calculator.Evaluate = (code) =>
  code === "forever"
    ? Effect.never.pipe(
        Effect.ensuring(Effect.sync(() => void history.push("released"))),
      )
    : Effect.succeed(String(code.split("+").reduce((sum, n) => sum + Number(n), 0)));

/** A `fetch` over a line that can be cut, which ends its streams and its requests. */
const network = () => {
  let line = new AbortController();
  const send: typeof fetch = (input, init) => {
    const signals = [line.signal, ...(init?.signal ? [init.signal] : [])];
    return fetch(input, { ...init, signal: AbortSignal.any(signals) });
  };
  return {
    fetch: send,
    cut: () => line.abort(new TypeError("Network away")),
    restore: () => {
      line = new AbortController();
    },
  };
};

/** The HTTP status that `request` is refused with. */
const refusal = (request: Promise<unknown>) =>
  request.then(
    () => "accepted",
    (error: { readonly status?: number }) => error.status ?? String(error),
  );

const play = async (url: string) => {
  const line = network();
  const session = await client.follow({ url, token, fetch: line.fetch }, "draft");
  await session.settled(await client.run(session, "sum"));
  const first = client.show(session, "sum");
  await client.edit(session, "sum", "4 + 5");
  const edited = client.show(session, "sum");

  line.cut();
  await session.waitFor(({ status }) => status === "connecting");
  const colleague = await client.follow({ url, token }, "draft");
  const missed = await client.run(colleague, "sum");
  await colleague.settled(missed);
  const away = client.show(session, "sum");
  line.restore();
  await session.settled(missed);
  await session.waitFor(({ phase }) => phase === "live");
  const reconnected = client.show(session, "sum");

  await client.edit(session, "sum", "forever");
  const endless = await client.run(session, "sum");
  await session.waitFor(() => client.show(session, "sum").status === "running");
  await session.client.cancel({ runId: endless });
  const { state } = await session.settled(endless);

  const published = await client.follow({ url, token }, "published");
  const refused = {
    permission: await refusal(client.edit(published, "sum", "6")),
    token: await refusal(client.follow({ url, token: "wrong" }, "draft")),
  };
  for (const open of [session, colleague, published]) {
    open.close();
  }

  return {
    first,
    edited,
    away,
    reconnected,
    cancelled: state.status === "completed" ? state.outcome.kind : state.status,
    refused,
  };
};

const program = Effect.gen(function* () {
  const { host, url } = yield* Calculator.serve(evaluate, token);
  yield* host.follow("draft", (written) => {
    const run = Records.recordOf("run", written);
    if (run?.state.status === "completed") {
      history.push(run.state.outcome.kind);
    }
  });
  const seen = yield* Effect.promise(() => play(url));

  return { ...seen, history };
});

console.log(JSON.stringify(await Effect.runPromise(Effect.scoped(program)), null, 2));
