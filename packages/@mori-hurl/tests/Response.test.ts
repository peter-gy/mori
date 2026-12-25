import * as Query from "@mori/relations/Query";
import { expect, it } from "@effect/vitest";
import * as Bundle from "@mori/protocol/Bundle";
import * as Http from "@mori/protocol/Http";
import type * as Hurl from "../src/Hurl.ts";
import * as Response from "../src/internal/response.ts";

const call = (
  type: string,
  headers: Hurl.Call["response"]["headers"] = [],
): Hurl.Call => ({
  request: { method: "GET", url: "http://localhost/", headers: [] },
  response: {
    status: 200,
    http_version: "HTTP/1.1",
    headers: [{ name: "Content-Type", value: type }, ...headers],
  },
  timings: {
    begin_call: "2026-01-01T00:00:00Z",
    end_call: "2026-01-01T00:00:01Z",
    total: 1,
    name_lookup: 0,
    connect: 0,
    app_connect: 0,
    pre_transfer: 0,
    start_transfer: 0,
  },
});

const show = (type: string, body: string) => {
  const { media, rows } = Response.show(
    call(type),
    new TextEncoder().encode(body),
    1,
    (text) => text,
  );

  return { text: Bundle.plainText(media), media, rows };
};

it("cuts text and JSON at the limit and says how much there was", () => {
  const long = "é".repeat(Response.maxShownBytes);

  for (const { text } of [
    show("text/plain", long),
    show("application/json", JSON.stringify({ long })),
  ]) {
    expect(Buffer.byteLength(text ?? "")).toBeLessThan(Response.maxShownBytes + 100);
    expect(text?.endsWith("… The output shows the first 4 MiB of 8 MiB.")).toBe(true);
    expect(text).not.toContain("\uFFFD");
  }
  expect(show("text/plain", "short").text).toBe("short");
});

it("gives the size of HTML and images too large to show, which no cut survives", () => {
  const large = "x".repeat(5 * 1024 * 1024);

  expect(show("text/html", large).text).toBe(
    "5 MiB of text/html, more than the 4 MiB an output shows.",
  );
  expect(show("image/png", large).text).toBe(
    "5 MiB of image/png, more than the 4 MiB an output shows.",
  );
});

it("shows a table past the viewer's limits without its rows and says why", () => {
  const wide = Object.fromEntries(
    Array.from({ length: 3000 }, (_, column) => [`c${column}`, column]),
  );
  const { media, rows } = show("application/json", JSON.stringify([wide]));

  expect(rows).toBeUndefined();
  expect(JSON.stringify(media)).toContain("so this table has no viewer");
});

/** When a text response with one header stops being fresh. */
const expires = (name: string, value: string) => {
  const { media } = Response.show(
    call("text/plain", [{ name, value }]),
    new TextEncoder().encode("kept"),
    1,
    (text) => text,
  );

  expect(Bundle.plainText(media)).toBe("kept");
  return Http.detach(media).exchange?.cache.expires_at;
};

it("shows a response whose lifetime ends past every date", () => {
  expect(expires("Cache-Control", "max-age=9223372036854775807")).toBe(
    "9999-12-31T23:59:59.999Z",
  );
  expect(expires("Cache-Control", "max-age=-9223372036854775808")).toBe(
    "1970-01-01T00:00:00.000Z",
  );
  expect(expires("Expires", "Fri, 01 Jan 20000 00:00:00 GMT")).toBe(
    "9999-12-31T23:59:59.999Z",
  );
});

it("keeps the digits of an id that a JavaScript number would round", () => {
  const id = "1234567890123456789";
  const object = show("application/json", `{"id":${id}}`);
  const table = show("application/json", `[{"id":${id},"p":0.00002}]`);

  expect(object.media.data).toContain(id);
  expect(JSON.stringify(table.media)).toContain(id);
  expect(JSON.stringify(table.media)).toContain("0.00002");
  expect(
    table.rows && Query.query(table.rows, { kind: "page", offset: 0, limit: 10 }),
  ).toMatchObject({ rows: [[id, "0.00002"]] });
});
