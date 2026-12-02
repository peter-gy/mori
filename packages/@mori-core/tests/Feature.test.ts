import { afterAll, describe, expect, it } from "@effect/vitest";
import * as Problems from "@marimo-team/host-protocol/Problems";
import { NotebookId } from "@marimo-team/host-protocol/Schemas";
import { Context, Effect, Layer, Option, Schema } from "effect";
import {
  HttpApi,
  HttpApiBuilder,
  HttpApiEndpoint,
  HttpApiGroup,
  OpenApi,
} from "effect/http-api";
import type * as Backend from "../src/Backend.ts";
import * as Feature from "../src/Feature.ts";
import * as Host from "../src/Host.ts";
import * as Http from "../src/Http.ts";
import { basePath, Host as Routes, Schemas } from "../src/Protocol.ts";
import { project, projectId } from "./fixtures.ts";
import * as MockBackend from "./MockBackend.ts";

class Greeter extends Context.Service<
  Greeter,
  { readonly greet: Effect.Effect<string> }
>()("test/Greeter") {}

const GreetApi = HttpApi.make("Host")
  .add(
    HttpApiGroup.make("Greet").add(
      HttpApiEndpoint.get("greet", "/notebooks/:notebook_id/greeting", {
        params: Schema.Struct({ notebookId: NotebookId }).pipe(
          Schema.encodeKeys({ notebookId: "notebook_id" }),
        ),
        success: Schema.Struct({ greeting: Schema.String }),
        error: [...Problems.Common.members, Problems.UnsupportedOperationProblem],
      }).annotate(OpenApi.Identifier, "test.greet"),
    ),
  )
  .middleware(Routes.RequestValidation)
  .middleware(Routes.HostToken)
  .prefix(basePath);

const greeting = Feature.make(GreetApi, {
  handlers: HttpApiBuilder.group(GreetApi, "Greet", (handlers) =>
    Effect.gen(function* () {
      const host = yield* Host.Service;
      return handlers.handle("greet", ({ params }) =>
        Effect.flatMap(host.notebook(params.notebookId), (notebook) =>
          notebook.use(Greeter, (greeter) =>
            Effect.map(greeter.greet, (text) => ({ greeting: text })),
          ),
        ),
      );
    }),
  ),
  operations: {
    "test.greet": (services) => Option.isSome(Context.getOption(services, Greeter)),
  },
});

const greets: Backend.Make = (context) =>
  Effect.map(MockBackend.make().backend(context), (backend) => ({
    ...backend,
    services: Context.make(Greeter, { greet: Effect.succeed("hello") }),
  }));

const decodeRecord = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      notebook: Schema.optionalKey(
        Schema.Struct({ id: Schema.String, operations: Schema.Array(Schema.String) }),
      ),
    }),
  ),
);

/** Serves two notebooks, `greets` with a greeter and `silent` without one. */
function serve(features: ReadonlyArray<Feature.Feature>) {
  const seeded = Layer.effectDiscard(
    Effect.gen(function* () {
      const service = yield* Host.Service;
      yield* service.addProject(project, { backend: MockBackend.make().backend });
      yield* service.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make("greets"),
        name: "Greets",
        backend: greets,
      });
      yield* service.registerNotebook({
        projectId,
        id: Schemas.NotebookId.make("silent"),
        name: "Silent",
        backend: MockBackend.make().backend,
      });
    }),
  );
  const host = Layer.provideMerge(
    seeded,
    Host.layer({ operations: [...Host.operations, "test.greet"], features }),
  );
  const app = Http.toWebHandler(host, { token: "t" });
  afterAll(() => app.dispose());

  const get = (path: string) =>
    app.handler(
      new Request(`http://127.0.0.1:2718${basePath}${path}`, {
        headers: { host: "127.0.0.1:2718", authorization: "Bearer t" },
      }),
      { remoteAddress: "127.0.0.1", localPort: 2718 },
    );
  const operations = async (id: string) => {
    const response = await get(`/events?kinds=notebook`);
    const reader = response.body!.getReader();
    let text = "";
    while (!text.includes("event: ready")) {
      const { value } = await reader.read();
      text += new TextDecoder().decode(value);
    }
    await reader.cancel();
    const records = text
      .split("\n")
      .filter((line) => line.startsWith("data: "))
      .map((line) => decodeRecord(line.slice(6)));
    return records.find((record) => record.notebook?.id === id)?.notebook?.operations;
  };
  return { get, operations };
}

describe("host features", () => {
  const served = serve([greeting]);
  const unserved = serve([]);

  it("lists a feature operation only for notebooks whose engine serves it", async () => {
    expect(await served.operations("greets")).toContain("test.greet");
    expect(await served.operations("silent")).not.toContain("test.greet");
  });

  it("answers a feature route through the notebook's engine", async () => {
    const response = await served.get("/notebooks/greets/greeting");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ greeting: "hello" });
  });

  it("refuses a feature route on a notebook that does not list it", async () => {
    expect((await served.get("/notebooks/silent/greeting")).status).toBe(403);
  });

  it("answers 404 for the routes of a feature the host does not serve", async () => {
    expect((await unserved.get("/notebooks/greets/greeting")).status).toBe(404);
  });
});
