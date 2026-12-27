import { Api as stableApi, referencePolicy } from "@marimo-team/host-protocol/Host";
import { Host as Experimental } from "@marimo-team/host-protocol/experimental";
import { Effect, Schema } from "effect";
import { OpenApi } from "effect/http-api";
import { describe, expect, it } from "vite-plus/test";
import {
  Api,
  basePath,
  ClientApi,
  decodeUnknownProblem,
  FilesApi,
  SqlApi,
  UnknownProblem,
  UnknownStreamEvent,
} from "../src/Contract.ts";
import * as Proxy from "../src/Proxy.ts";
import { exportMediaTypes } from "../src/extensions/relations.ts";
import { mediaTypes } from "../src/extensions/values.ts";

describe("mori's host contract", () => {
  const document = OpenApi.fromApi(Api, { referencePolicy });
  it("keeps every stable operation at marimo's path", () => {
    const stable = OpenApi.fromApi(stableApi.prefix(basePath), { referencePolicy });
    for (const [path, methods] of Object.entries(stable.paths)) {
      expect(document.paths[path]).toEqual(methods);
    }
  });
  it("publishes the revision precondition and both value encodings", () => {
    const operation =
      document.paths[basePath + "/extensions/mori.value/notebooks/{notebook_id}/value"]
        ?.get;
    expect(operation?.operationId).toBe("mori.value.read");
    expect(operation?.parameters?.map((p) => p.name)).toEqual(
      expect.arrayContaining(["name", "execution_id", "update"]),
    );
    expect(Object.keys(operation?.responses["200"].content ?? {})).toEqual(
      expect.arrayContaining(Object.values(mediaTypes)),
    );
    const success = operation?.responses["200"];
    expect(success?.content?.[mediaTypes.arrow]?.schema).toMatchObject({
      format: "binary",
    });
    expect(success?.content?.[mediaTypes.json]?.schema).toEqual({
      $ref: "#/components/schemas/MoriJsonValue",
    });
    expect(document.components.schemas.MoriJsonValue).toMatchObject({
      anyOf: expect.arrayContaining([
        { type: "null" },
        { type: "boolean" },
        { type: "number" },
        { type: "string" },
        expect.objectContaining({ type: "array" }),
        expect.objectContaining({ type: "object" }),
      ]),
    });
    expect(success?.headers).toMatchObject({
      "mori-capture": { required: true, schema: { enum: ["sample", "snapshot"] } },
      "mori-digest": {
        required: true,
        schema: {
          description: "SHA-256 of the response bytes in lowercase hexadecimal.",
        },
      },
      "mori-captured-at": {
        required: true,
        schema: { $ref: "#/components/schemas/Timestamp" },
      },
    });
    expect(operation?.responses).toHaveProperty("412");
  });

  it("mounts everything mori adds under the extension its operation names", () => {
    const stable = new Set(
      Object.keys(
        OpenApi.fromApi(Experimental.Api.prefix(basePath), { referencePolicy }).paths,
      ),
    );
    const everything = Api.addHttpApi(SqlApi).addHttpApi(FilesApi);
    const added = Object.entries(
      OpenApi.fromApi(everything, { referencePolicy }).paths,
    ).filter(([path]) => !stable.has(path));
    expect(added.length).toBeGreaterThan(0);
    for (const [path, item] of added) {
      const name = /^\/api\/marimo\/v1\/extensions\/(mori\.[a-z]+)\//.exec(path)?.[1];
      expect(name, path).toBeDefined();
      for (const operation of [
        item.get,
        item.post,
        item.put,
        item.patch,
        item.delete,
      ]) {
        if (operation !== undefined) {
          expect(operation.operationId).toMatch(new RegExp(`^${name}\\.`));
        }
      }
    }
  });

  it("includes marimo host extensions in ClientApi and derives gateway allowlists", () => {
    const clientDoc = OpenApi.fromApi(ClientApi, { referencePolicy });
    expect(
      clientDoc.paths["/extensions/marimo.configuration/notebooks/{notebook_id}"]
        ?.patch,
    ).toBeDefined();
    expect(
      clientDoc.paths["/extensions/marimo.breakpoints/notebooks/{notebook_id}"]?.put,
    ).toBeDefined();

    expect(Proxy.allowlist.requestHeaders).toEqual(
      expect.arrayContaining([
        "accept",
        "content-type",
        "idempotency-key",
        "if-match",
        "last-event-id",
        "marimo-attachment-identity",
        "marimo-attachment-kind",
        "marimo-attachment-name",
        "marimo-session-id",
      ]),
    );
    expect(Proxy.allowlist.responseHeaders).toEqual(
      expect.arrayContaining([
        "cache-control",
        "content-type",
        "etag",
        "location",
        "mori-capture",
        "mori-captured-at",
        "mori-digest",
      ]),
    );
    expect(Proxy.allowlist.mediaTypes.has(exportMediaTypes.parquet)).toBe(true);
    expect(Proxy.allowlist.mediaTypes.has(exportMediaTypes.sql)).toBe(true);
    expect(Proxy.allowlist.mediaTypes.has(mediaTypes.arrow)).toBe(true);
    expect(Proxy.allowlist.mediaTypes.has("application/json")).toBe(true);
    expect(Proxy.allowlist.mediaTypes.has("application/problem+json")).toBe(true);
    expect(Proxy.allowlist.mediaTypes.has("text/event-stream")).toBe(true);
    expect(Proxy.allowlist.mediaTypes.has("text/html")).toBe(false);
  });

  it("decodes forward-compatible unknown stream events and problem payloads", () => {
    const event = Schema.decodeUnknownSync(UnknownStreamEvent)({
      event: "future.widget",
      id: "1-42",
      data: { value: 3 },
    });
    expect(event).toEqual({
      event: "future.widget",
      id: "1-42",
      data: { value: 3 },
    });

    const problem = Effect.runSync(
      decodeUnknownProblem({
        type: "urn:marimo:problem:future-limit",
        title: "Rate limited",
        status: 429,
        detail: "Slow down",
        retry_after: 5,
      }),
    );
    expect(Schema.is(UnknownProblem)(problem)).toBe(true);
    expect(problem).toMatchObject({
      _tag: "UnknownProblem",
      type: "urn:marimo:problem:future-limit",
      status: 429,
      detail: "Slow down",
      extensions: { retry_after: 5 },
    });
  });
});
