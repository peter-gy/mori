import { Api as stableApi, referencePolicy } from "@marimo-team/host-protocol/Host";
import { OpenApi } from "effect/http-api";
import { describe, expect, it } from "vite-plus/test";
import { Api, basePath } from "../src/Contract.ts";
import { mediaTypes } from "../src/features/values.ts";

describe("mori's host contract", () => {
  const document = OpenApi.fromApi(Api, { referencePolicy });
  it("keeps every stable operation at marimo's path", () => {
    const stable = OpenApi.fromApi(stableApi.prefix(basePath), { referencePolicy });
    for (const [path, methods] of Object.entries(stable.paths)) {
      expect(document.paths[path]).toEqual(methods);
    }
  });
  it("publishes the revision precondition and both value encodings", () => {
    const operation = document.paths[basePath + "/notebooks/{notebook_id}/value"]?.get;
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
      "mori-captured-at": { required: true, schema: { format: "date-time" } },
    });
    expect(operation?.description).toContain("nonnegative integer update");
    expect(operation?.responses).toHaveProperty("412");
  });
});
