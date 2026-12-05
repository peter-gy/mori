import { afterAll, describe, expect, it } from "@effect/vitest";
import { Host, Http, Protocol } from "@mori/core";
import * as MockBackend from "@mori/core/testing/MockBackend";
import { Context, Effect, Layer } from "effect";
import { Features } from "../src/index.ts";

const token = "files";

/** A project that grants `operation` alone. */
const project = (id: string, operation: string): Protocol.Project => ({
  id: Protocol.Schemas.ProjectId.make(id),
  name: id,
  root: null,
  status: "indexed",
  message: null,
  operations: [operation],
});

const seeded = Layer.effectDiscard(
  Effect.gen(function* () {
    const host = yield* Host.Service;
    for (const granted of [
      project("formats", "mori.files.formats"),
      project("imports", "mori.files.import"),
    ]) {
      yield* host.addProject(granted, {
        backend: MockBackend.make().backend,
        services: Context.make(Features.FileImport, {
          formats: [{ extension: ".csv", label: "CSV" }],
          import: (upload) =>
            host
              .registerNotebook({
                projectId: granted.id,
                name: upload.filename,
                backend: MockBackend.make().backend,
              })
              .pipe(
                Effect.flatMap((notebook) =>
                  Effect.fromNullishOr(host.record(notebook.id)),
                ),
                Effect.orDie,
              ),
        }),
      });
    }
  }),
);

const app = Http.toWebHandler(
  Layer.provideMerge(
    seeded,
    Host.layer({
      operations: [...Host.operations, "mori.files.formats", "mori.files.import"],
      features: [Features.files],
    }),
  ),
  { token },
);
afterAll(() => app.dispose());

const request = (
  projectId: string,
  init: Omit<RequestInit, "headers"> & {
    readonly path?: string;
    readonly headers?: Readonly<Record<string, string>>;
  },
) =>
  app.handler(
    new Request(
      `http://127.0.0.1:2718${Protocol.basePath}/extensions/mori.files/projects/${projectId}${init.path ?? ""}`,
      {
        ...init,
        headers: {
          host: "127.0.0.1:2718",
          authorization: `Bearer ${token}`,
          ...init.headers,
        },
      },
    ),
    { remoteAddress: "127.0.0.1", localPort: 2718 },
  );

const formats = (projectId: string) => request(projectId, { path: "/formats" });

const upload = (projectId: string) =>
  request(projectId, {
    path: "?filename=cities.csv",
    method: "POST",
    headers: {
      "content-type": "application/octet-stream",
      "idempotency-key": crypto.randomUUID(),
    },
    body: "city\nVienna\n",
  });

describe("file import permissions", () => {
  it("lists formats with mori.files.formats alone and refuses an upload", async () => {
    const listed = await formats("formats");
    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({
      formats: [{ extension: ".csv", label: "CSV" }],
    });
    expect((await upload("formats")).status).toBe(403);
  });

  it("imports with mori.files.import alone and refuses the format list", async () => {
    expect((await formats("imports")).status).toBe(403);
    const imported = await upload("imports");
    expect(imported.status).toBe(201);
    expect(await imported.json()).toMatchObject({ name: "cities.csv" });
  });
});
