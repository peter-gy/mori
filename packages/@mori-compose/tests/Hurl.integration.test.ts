import * as ExampleApi from "@mori/hurl/ExampleApi";
import { expect, it } from "vite-plus/test";
import { Effect, Exit, Redacted, Scope } from "effect";
import { Engines } from "../src/index.ts";
import { document, follow, latest, open, until } from "./host.ts";

it("feeds a live JavaScript value to a GET, hands its JSON rows to SQL and Lua, and holds a POST for an explicit run", async () => {
  const scope = Scope.makeUnsafe();
  const api = await Effect.runPromise(ExampleApi.serve().pipe(Scope.provide(scope)));
  const source = await open(
    {
      "shop.mori": document({
        floor: "%%js\nconst min_price = 15;",
        products: [
          "%%hurl",
          "GET {{api}}/products",
          "[Query]",
          "per_page: 50",
          "min_price: {{min_price}}",
          "HTTP 200",
          "[Captures]",
          'products: jsonpath "$"',
        ].join("\n"),
        by_category:
          "%%sql\nSELECT category, count(*) AS coffees FROM products GROUP BY category ORDER BY category",
        count: "%%lua\nlocal count = #products",
        order: [
          "%%hurl",
          "POST {{api}}/echo",
          '{"bags": {{count}}}',
          "HTTP 200",
          "[Captures]",
          'bags: jsonpath "$.bags"',
        ].join("\n"),
        doubled: "%%js\nconst doubled = bags * 2;",
      }),
    },
    {
      engines: [
        Engines.sql(),
        Engines.js(),
        Engines.lua(),
        Engines.hurl({
          variables: { api: api.url },
          secrets: { api_password: Redacted.make(api.password) },
        }),
      ],
    },
  );
  const notebook = await source.notebook("shop.mori");
  const stream = follow(notebook.client);
  const variable = (name: string) =>
    [...stream.state.variables.values()].find((item) => item.name === name);

  try {
    await until(() => stream.state.ready);
    await notebook.start();
    await notebook.run("floor");
    await until(() => latest(stream.state, "count").outcome !== undefined);
    expect(latest(stream.state, "products").outcome).toMatchObject({
      kind: "succeeded",
    });
    expect(variable("products")).toMatchObject({ type: "table" });
    expect(latest(stream.state, "by_category").outcome).toMatchObject({
      kind: "succeeded",
    });
    expect(variable("count")?.preview).toBe("11");
    expect(latest(stream.state, "order").execution).toBeUndefined();

    await notebook.run("doubled");
    await until(() => latest(stream.state, "doubled").outcome !== undefined);
    expect(latest(stream.state, "doubled").outcome).toMatchObject({
      kind: "skipped",
      reason: "manual",
    });

    await notebook.run("order");
    await until(() => variable("doubled") !== undefined);
    expect(variable("bags")?.preview).toBe("11");
    expect(variable("doubled")?.preview).toBe("22");
    const ordered = latest(stream.state, "order").execution?.id;

    await notebook.replace("floor", "%%js\nconst min_price = 18;");
    await notebook.run("floor");
    await until(() => variable("count")?.preview === "4");
    expect(latest(stream.state, "order").execution?.id).toBe(ordered);
  } finally {
    stream.close();
    await source.close();
    await Effect.runPromise(Scope.close(scope, Exit.void));
  }
}, 60_000);
