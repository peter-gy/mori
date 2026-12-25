import { Effect } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { expect, it } from "vite-plus/test";
import * as Client from "../src/Client.ts";
import { ClientApi } from "../src/Contract.ts";

type Built = Effect.Success<ReturnType<typeof Client.make>>;

/** The operations of each group, by name. */
const shape = (client: Built) =>
  Object.entries(client).map(([group, operations]) => [
    group,
    Object.entries(operations).map(([name, operation]) => [name, typeof operation]),
  ]);

it("builds the operations the contract derives, each once", () => {
  const [client, whole] = Effect.runSync(
    Effect.all([
      Client.make("http://127.0.0.1:9"),
      Effect.flatMap(HttpClient.HttpClient, (httpClient) =>
        HttpApiClient.makeWith(ClientApi, {
          baseUrl: "http://127.0.0.1:9",
          httpClient,
        }),
      ),
    ]).pipe(Effect.provide(FetchHttpClient.layer)),
  );
  const isBuilt = () =>
    Object.getOwnPropertyDescriptor(client.Notebook, "events")?.get === undefined;

  expect(isBuilt()).toBe(false);
  const { events } = client.Notebook;
  expect(isBuilt()).toBe(true);
  expect(client.Notebook.events).toBe(events);
  expect(shape(client)).toEqual(shape(whole));
});
