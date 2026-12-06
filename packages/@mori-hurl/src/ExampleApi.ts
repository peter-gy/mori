/**
 * A small HTTP API on loopback for the Hurl examples and tests, which answer the same
 * way on every machine and never reach the internet.
 *
 * It serves a coffee roaster's shop from memory: products with pagination and
 * validators, a login that returns a bearer token and sets a session cookie, orders a
 * token creates, changes, and deletes, a GraphQL endpoint with queries and mutations,
 * a slow endpoint, chosen error statuses, and an echo. Every server starts from the
 * same data, so a fresh server answers the same requests with the same bodies.
 *
 * | Route                         | Answers                                                                |
 * | ----------------------------- | ---------------------------------------------------------------------- |
 * | `GET /health`                 | `{"ok":true}`                                                          |
 * | `POST /echo`                  | the request body, with its content type                               |
 * | `POST /login`                 | a token and a `session` cookie for `ada` and the server's password     |
 * | `GET /me`                     | the signed-in user, by session cookie or bearer token                  |
 * | `GET /products`               | a page of products, `?page`, `?per_page`, `?category`, `?min_price`    |
 * | `GET /products/:id`           | one product, with `ETag`, `Last-Modified`, and `304` revalidation      |
 * | `GET /catalog`                | every product, with validators and `Cache-Control: max-age=30`         |
 * | `GET, POST /orders`           | the token's orders, or a new one, which takes stock                    |
 * | `GET, PATCH, DELETE /orders/:id` | one order                                                           |
 * | `POST /graphql`               | GraphQL queries and mutations over products and reviews                |
 * | `GET /slow?ms=`               | `{"waited":ms}` after that long                                        |
 * | `GET /status/:code`           | that status with a JSON problem                                        |
 * | `GET /about`                  | an HTML page                                                           |
 * | `GET /badge.svg`              | an SVG image                                                           |
 *
 * @example
 * ```ts
 * import { Effect } from "effect";
 * import * as ExampleApi from "@mori/hurl/ExampleApi";
 *
 * const program = Effect.gen(function* () {
 *   const api = yield* ExampleApi.serve();
 *   const response = yield* Effect.promise(() => fetch(api.url + "/catalog"));
 * }).pipe(Effect.scoped);
 * ```
 *
 * @module
 */
import * as NodeHttp from "node:http";
import * as NodeTimers from "node:timers/promises";
import { Effect, Option, Schema } from "effect";
import * as GraphQL from "graphql";

/** The server could not start. */
export class ExampleApiError extends Schema.TaggedError<ExampleApiError>()(
  "ExampleApiError",
  { message: Schema.String },
) {}

/** The user who can sign in. */
export const username = "ada";

/** The password a server accepts unless its options name another. */
export const defaultPassword = "roast-2026";

/** A running server. */
export interface Served {
  /** The server's origin, such as `http://127.0.0.1:41873`. */
  readonly url: string;
  /** The password `/login` accepts for {@link username}. */
  readonly password: string;
}

/** How to serve the API. */
export interface Options {
  /** The port to listen on. Defaults to any free port. */
  readonly port?: number | undefined;
  /** The password `/login` accepts. Defaults to {@link defaultPassword}. */
  readonly password?: string | undefined;
}

interface Product {
  readonly id: number;
  readonly name: string;
  readonly category: string;
  readonly origin: string;
  readonly price: number;
  stock: number;
}

interface Order {
  readonly id: number;
  readonly product_id: number;
  quantity: number;
  status: "placed" | "roasting" | "shipped" | "cancelled";
  readonly placed_by: string;
}

interface Review {
  readonly id: number;
  readonly productId: number;
  readonly rating: number;
  readonly text: string;
}

const products = (): Array<Product> =>
  [
    ["Huila Washed", "single origin", "Colombia", 17, 42],
    ["Yirgacheffe Natural", "single origin", "Ethiopia", 19.5, 18],
    ["Cerrado Pulped", "single origin", "Brazil", 14, 64],
    ["Kiambu AA", "single origin", "Kenya", 21, 12],
    ["Antigua Honey", "single origin", "Guatemala", 16.5, 30],
    ["Sumatra Wet Hulled", "single origin", "Indonesia", 15, 26],
    ["House Espresso", "blend", "Brazil, Ethiopia", 13, 80],
    ["Morning Filter", "blend", "Colombia, Kenya", 12.5, 55],
    ["Dark Harbour", "blend", "Indonesia, Brazil", 12, 47],
    ["Decaf Sugarcane", "decaf", "Colombia", 15.5, 22],
    ["Decaf Swiss Water", "decaf", "Peru", 16, 9],
    ["Cold Brew Coarse", "blend", "Brazil, Colombia", 13.5, 38],
    ["Gesha Lot 7", "single origin", "Panama", 38, 4],
    ["Tarrazu Red Honey", "single origin", "Costa Rica", 18, 21],
    ["Rwanda Nyamasheke", "single origin", "Rwanda", 17.5, 16],
    ["Holiday Spice", "seasonal", "Guatemala, Ethiopia", 14.5, 33],
    ["Harvest Moon", "seasonal", "Kenya, Colombia", 15, 27],
    ["Espresso Forte", "blend", "India, Brazil", 12, 61],
  ].map(([name, category, origin, price, stock], index) => ({
    id: index + 1,
    name: String(name),
    category: String(category),
    origin: String(origin),
    price: Number(price),
    stock: Number(stock),
  }));

const schema = GraphQL.buildSchema(`
  type Review { id: Int!, productId: Int!, rating: Int!, text: String! }
  type Product {
    id: Int!
    name: String!
    category: String!
    origin: String!
    price: Float!
    stock: Int!
    reviews: [Review!]!
  }
  type Query {
    products(category: String, first: Int): [Product!]!
    product(id: Int!): Product
    categories: [String!]!
  }
  type Mutation {
    addReview(productId: Int!, rating: Int!, text: String!): Review!
    restock(productId: Int!, quantity: Int!): Product!
  }
`);

/** The epoch every `Last-Modified` counts from, so validators repeat across runs. */
const epoch = Date.parse("2026-12-01T09:00:00Z");

type Reply = {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | undefined;
};

const Login = Schema.Struct({ username: Schema.String, password: Schema.String });
const NewOrder = Schema.Struct({ product_id: Schema.Number, quantity: Schema.Number });
const OrderChange = Schema.Struct({
  status: Schema.optionalKey(Schema.Literals(["roasting", "shipped", "cancelled"])),
});
const GraphQLRequest = Schema.Struct({
  query: Schema.String,
  variables: Schema.optionalKey(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Json)),
  ),
  operationName: Schema.optionalKey(Schema.NullOr(Schema.String)),
});

const json = (
  status: number,
  value: unknown,
  headers: Readonly<Record<string, string>> = {},
): Reply => ({
  status,
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(value),
});

const problem = (status: number, message: string) => json(status, { status, message });

/** Serves the API until the scope closes. */
export const serve = Effect.fnUntraced(function* (options: Options = {}) {
  const password = options.password ?? defaultPassword;
  const shop = products();
  const orders = new Map<number, Order>();
  const reviews: Array<Review> = [
    { id: 1, productId: 1, rating: 5, text: "Red apple and cane sugar." },
    { id: 2, productId: 2, rating: 4, text: "Blueberry jam, a little wild." },
  ];
  const tokens = new Set<string>();
  const sessions = new Set<string>();
  let version = 1;
  let issued = 0;
  let nextOrder = 1;

  /** The catalog's validators, which change whenever stock or prices change. */
  const validators = () => ({
    etag: `"catalog-${version}"`,
    modified: new Date(epoch + version * 60_000).toUTCString(),
  });
  const changed = () => {
    version += 1;
  };

  const userOf = (request: NodeHttp.IncomingMessage) => {
    const bearer = /^Bearer (\S+)$/.exec(request.headers.authorization ?? "")?.[1];
    const session = /(?:^|;\s*)session=([^;]+)/.exec(request.headers.cookie ?? "")?.[1];

    return (bearer !== undefined && tokens.has(bearer)) ||
      (session !== undefined && sessions.has(session))
      ? username
      : null;
  };

  /** Answers 304 when a conditional request names the current validators. */
  const conditional = (request: NodeHttp.IncomingMessage) => {
    const { etag, modified } = validators();
    const match = request.headers["if-none-match"];
    const since = request.headers["if-modified-since"];

    return match !== undefined
      ? match.split(",").some((tag) => tag.trim() === etag || tag.trim() === "*")
      : since !== undefined && Date.parse(since) >= Date.parse(modified);
  };
  const cached = (request: NodeHttp.IncomingMessage, value: unknown): Reply => {
    const { etag, modified } = validators();
    const headers = {
      etag,
      "last-modified": modified,
      "cache-control": "max-age=30",
    };

    return conditional(request) ? { status: 304, headers } : json(200, value, headers);
  };

  const root = {
    products: (args: { category?: string | null; first?: number | null }) =>
      shop
        .filter(
          (product) =>
            args.category === null ||
            args.category === undefined ||
            product.category === args.category,
        )
        .slice(0, args.first ?? shop.length)
        .map((product) => ({
          ...product,
          reviews: reviews.filter((review) => review.productId === product.id),
        })),
    product: (args: { id: number }) => {
      const found = shop.find((product) => product.id === args.id);

      return found === undefined
        ? null
        : {
            ...found,
            reviews: reviews.filter((review) => review.productId === found.id),
          };
    },
    categories: () => [...new Set(shop.map((product) => product.category))],
    addReview: (args: { productId: number; rating: number; text: string }) => {
      if (!shop.some((product) => product.id === args.productId)) {
        throw new Error(`No product ${args.productId}`);
      }
      if (args.rating < 1 || args.rating > 5) {
        throw new Error("A rating runs from 1 to 5");
      }
      const review = { id: reviews.length + 1, ...args };

      reviews.push(review);
      return review;
    },
    restock: (args: { productId: number; quantity: number }) => {
      const found = shop.find((product) => product.id === args.productId);

      if (found === undefined) {
        throw new Error(`No product ${args.productId}`);
      }
      found.stock += args.quantity;
      changed();
      return { ...found, reviews: [] };
    },
  };

  const route = async (
    request: NodeHttp.IncomingMessage,
    body: string,
    signal: AbortSignal,
  ): Promise<Reply> => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const method = request.method ?? "GET";
    const path = url.pathname;
    const id = Number(/^\/(?:products|orders)\/(\d+)$/.exec(path)?.[1] ?? Number.NaN);
    const parsed = <A>(shape: Schema.Decoder<A>) =>
      Option.getOrUndefined(
        Schema.decodeUnknownOption(Schema.fromJsonString(shape))(body),
      );

    if (method === "GET" && path === "/health") {
      return json(200, { ok: true });
    }
    if (method === "POST" && path === "/echo") {
      return {
        status: 200,
        headers: { "content-type": request.headers["content-type"] ?? "text/plain" },
        body,
      };
    }
    if (method === "POST" && path === "/login") {
      const credentials = parsed(Login);

      if (credentials?.username !== username || credentials.password !== password) {
        return problem(401, "The username or password is wrong");
      }
      issued += 1;
      const token = `tok-${issued}-${username}`;
      const session = `s-${issued}`;

      tokens.add(token);
      sessions.add(session);
      return json(
        200,
        { token, user: username, expires_in: 3600 },
        { "set-cookie": `session=${session}; Path=/; HttpOnly` },
      );
    }
    if (method === "GET" && path === "/me") {
      const user = userOf(request);

      return user === null
        ? problem(401, "Sign in first")
        : json(200, { username: user, name: "Ada Lovelace", role: "buyer" });
    }
    if (method === "GET" && path === "/products") {
      const page = Math.max(1, Number(url.searchParams.get("page") ?? 1) || 1);
      const per = Math.min(
        50,
        Math.max(1, Number(url.searchParams.get("per_page") ?? 6) || 6),
      );
      const category = url.searchParams.get("category");
      const minimum = Number(url.searchParams.get("min_price") ?? 0) || 0;
      const matching = shop.filter(
        (product) =>
          (category === null || category === "" || product.category === category) &&
          product.price >= minimum,
      );
      const pages = Math.max(1, Math.ceil(matching.length / per));
      const next = page < pages ? new URL(url) : null;

      next?.searchParams.set("page", String(page + 1));
      const headers = new Map([
        ["x-total-count", String(matching.length)],
        ["x-page", String(page)],
        ["x-pages", String(pages)],
      ]);

      if (next !== null) {
        headers.set("x-next-page", String(page + 1));
        headers.set("link", `<${next.pathname}${next.search}>; rel="next"`);
      }
      return json(
        200,
        matching.slice((page - 1) * per, page * per),
        Object.fromEntries(headers),
      );
    }
    if (method === "GET" && Number.isInteger(id) && path.startsWith("/products/")) {
      const found = shop.find((product) => product.id === id);

      return found === undefined
        ? problem(404, `No product ${id}`)
        : cached(request, found);
    }
    if (method === "GET" && path === "/catalog") {
      return cached(request, shop);
    }
    if (path === "/orders" || path.startsWith("/orders/")) {
      const user = userOf(request);

      if (user === null) {
        return problem(401, "Sign in first");
      }
      if (method === "GET" && path === "/orders") {
        return json(200, [...orders.values()]);
      }
      if (method === "POST" && path === "/orders") {
        const order = parsed(NewOrder);
        const product = shop.find((item) => item.id === order?.product_id);
        const quantity = order?.quantity ?? 0;

        if (order === undefined) {
          return problem(422, "Send a JSON body with product_id and quantity");
        }
        if (product === undefined) {
          return problem(422, `No product ${order.product_id}`);
        }
        if (!Number.isInteger(quantity) || quantity < 1) {
          return problem(422, "Order a whole number of bags, at least one");
        }
        if (product.stock < quantity) {
          return problem(409, `Only ${product.stock} bags of ${product.name} left`);
        }
        product.stock -= quantity;
        changed();
        const created: Order = {
          id: nextOrder++,
          product_id: product.id,
          quantity,
          status: "placed",
          placed_by: user,
        };

        orders.set(created.id, created);
        return json(201, created, { location: `/orders/${created.id}` });
      }
      const order = orders.get(id);

      if (order === undefined) {
        return problem(404, `No order ${Number.isNaN(id) ? path : id}`);
      }
      if (method === "GET") {
        return json(200, order);
      }
      if (method === "PATCH") {
        const change = parsed(OrderChange);

        if (change === undefined) {
          return problem(422, "A status is roasting, shipped, or cancelled");
        }
        if (change.status !== undefined) {
          order.status = change.status;
        }
        return json(200, order);
      }
      if (method === "DELETE") {
        orders.delete(id);
        const product = shop.find((item) => item.id === order.product_id);

        if (product !== undefined) {
          product.stock += order.quantity;
          changed();
        }
        return { status: 204 };
      }
      return problem(405, `${method} is not allowed on ${path}`);
    }
    if (method === "POST" && path === "/graphql") {
      const query = parsed(GraphQLRequest);

      if (query === undefined) {
        return problem(400, "Send a JSON body with a query");
      }
      const result = await GraphQL.graphql({
        schema,
        source: query.query,
        rootValue: root,
        variableValues: query.variables ?? undefined,
        operationName: query.operationName ?? undefined,
      });

      return json(200, result);
    }
    if (method === "GET" && path === "/slow") {
      const ms = Math.min(
        120_000,
        Math.max(0, Number(url.searchParams.get("ms")) || 0),
      );

      await NodeTimers.setTimeout(ms, undefined, { signal });
      return json(200, { waited: ms });
    }
    const status = /^\/status\/(\d{3})$/.exec(path)?.[1];

    if (method === "GET" && status !== undefined) {
      return problem(Number(status), `The server answered ${status} because you asked`);
    }
    if (method === "GET" && path === "/about") {
      return {
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: `<!doctype html><title>Ember Roasters</title><h1>Ember Roasters</h1><p>${shop.length} coffees, roasted on Tuesdays and shipped on Thursdays.</p>`,
      };
    }
    if (method === "GET" && path === "/badge.svg") {
      const stock = shop.reduce((total, product) => total + product.stock, 0);

      return {
        status: 200,
        headers: { "content-type": "image/svg+xml" },
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="168" height="28" viewBox="0 0 168 28"><rect width="168" height="28" rx="4" fill="#3b2a20"/><text x="12" y="19" font-family="sans-serif" font-size="13" fill="#f6e7d4">${stock} bags in stock</text></svg>`,
      };
    }
    return problem(404, `No route for ${method} ${path}`);
  };

  const server = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: () =>
        new Promise<NodeHttp.Server>((resolve, reject) => {
          const server = NodeHttp.createServer((request, response) => {
            const controller = new AbortController();
            const chunks: Array<Buffer> = [];

            response.on("close", () => controller.abort());
            request.on("data", (chunk: Buffer) => chunks.push(chunk));
            request.on("end", () => {
              route(
                request,
                Buffer.concat(chunks).toString("utf8"),
                controller.signal,
              ).then(
                (reply) => {
                  response.writeHead(reply.status, reply.headers);
                  response.end(reply.body);
                },
                () => {
                  if (!response.headersSent && !controller.signal.aborted) {
                    response.writeHead(500, { "content-type": "application/json" });
                  }
                  response.end();
                },
              );
            });
          });

          server.once("error", reject);
          server.listen(options.port ?? 0, "127.0.0.1", () => resolve(server));
        }),
      catch: (cause) => new ExampleApiError({ message: String(cause) }),
    }),
    (server) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections();
            server.close(() => resolve());
          }),
      ),
  );
  const address = server.address();

  if (address === null || typeof address === "string") {
    return yield* new ExampleApiError({ message: "The server has no TCP address" });
  }
  const served: Served = { url: `http://127.0.0.1:${address.port}`, password };

  return served;
});
