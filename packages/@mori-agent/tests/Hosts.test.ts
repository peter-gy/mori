import { expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { vi } from "vite-plus/test";
import * as Hosts from "../src/Hosts.ts";

it.live("names the agent in a page served over plain HTTP", () =>
  Effect.gen(function* () {
    // Outside a secure context, a browser's crypto has getRandomValues only.
    const { getRandomValues } = globalThis.crypto;
    vi.stubGlobal("crypto", {
      getRandomValues: getRandomValues.bind(globalThis.crypto),
    });
    yield* Effect.addFinalizer(() => Effect.sync(() => vi.unstubAllGlobals()));

    const hosts = yield* Hosts.make({ name: "Browser agent" }, Effect.succeed([]));

    expect(hosts.identity).toMatch(/^agent-[0-9a-f]{8}$/);
    expect(hosts.key()).toMatch(new RegExp(`^${hosts.identity}:[0-9a-f]{32}$`));
    expect(hosts.key()).not.toBe(hosts.key());
  }).pipe(Effect.scoped),
);
