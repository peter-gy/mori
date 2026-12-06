/**
 * A loopback server that answers GitHub's REST API for `marimo-team/marimo` from
 * responses recorded from api.github.com, so tests run the GitHub examples offline.
 *
 * The recordings in `fixtures/github` keep the fields the examples read. The server
 * pages lists the way GitHub does, with `per_page`, `page`, and a `Link` header whose
 * URLs point back at the server, tags every answer with a weak `ETag` and
 * `Cache-Control: public, max-age=60`, and answers `304 Not Modified` to an
 * `If-None-Match` that names the current tag. An empty `Authorization` header reads as
 * anonymous, a bearer token as signed in, and anything else as `401 Bad credentials`,
 * as GitHub answers them.
 *
 * | Route                                         | Answers                          |
 * | --------------------------------------------- | -------------------------------- |
 * | `GET /repos/marimo-team/marimo`               | the repository                   |
 * | `GET /repos/marimo-team/marimo/releases`      | a page of the latest 100 releases |
 * | `GET /repos/marimo-team/marimo/releases/tags/:tag` | one release, or 404         |
 * | `GET /repos/marimo-team/marimo/contributors`  | a page of the top 100 contributors |
 * | `GET /repos/marimo-team/marimo/commits`       | a page of the commits to `protocols/host` |
 *
 * `/repositories/678526156/...`, the form GitHub's `Link` URLs take, answers the same.
 *
 * @example
 * ```ts
 * import * as GitHub from "@mori/hurl/testing/GitHub";
 *
 * const github = await GitHub.serve();
 * const response = await fetch(github.url + "/repos/marimo-team/marimo/releases?per_page=5");
 * await github.close();
 * ```
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import * as NodeFs from "node:fs";
import * as NodeHttp from "node:http";
import { Schema } from "effect";

const Item = Schema.Record(Schema.String, Schema.Json);

/** A recording in `fixtures/github`, decoded as `schema`. */
const recorded = <A>(name: string, schema: Schema.Codec<A, unknown>): A =>
  Schema.decodeUnknownSync(schema)(
    JSON.parse(
      NodeFs.readFileSync(
        new URL(`fixtures/github/${name}.json`, import.meta.url),
        "utf8",
      ),
    ),
  );

const repository = recorded("repo", Item);
const repositoryId = recorded("repo", Schema.Struct({ id: Schema.Number })).id;
const releases = recorded("releases", Schema.Array(Item));
const lists = new Map([
  ["releases", releases],
  ["contributors", recorded("contributors", Schema.Array(Item))],
  ["commits", recorded("commits", Schema.Array(Item))],
]);

/** A request the server answered. */
export interface Request {
  readonly method: string;
  /** The path and query, such as `/repos/marimo-team/marimo/releases?per_page=5`. */
  readonly path: string;
  readonly status: number;
  /** The `Authorization` header as sent, or undefined when the request had none. */
  readonly authorization: string | undefined;
}

/** A running server. */
export interface Served {
  /** The server's origin, which stands in for `https://api.github.com`. */
  readonly url: string;
  /** Every request in the order the server answered it. */
  readonly requests: ReadonlyArray<Request>;
  readonly close: () => Promise<void>;
}

interface Reply {
  readonly status: number;
  readonly body: Schema.Json;
  /** The `Link` header of a page that has others. */
  readonly link?: string | undefined;
}

const notFound: Reply = {
  status: 404,
  body: {
    message: "Not Found",
    documentation_url: "https://docs.github.com/rest",
    status: "404",
  },
};

/** One page of `list`, with the `Link` header GitHub sends beside it. */
function page(
  list: ReadonlyArray<Schema.Json>,
  url: URL,
  origin: string,
  route: string,
): Reply {
  const size = Math.min(
    100,
    Math.max(1, Number(url.searchParams.get("per_page")) || 30),
  );
  const number = Math.max(1, Number(url.searchParams.get("page")) || 1);
  const last = Math.max(1, Math.ceil(list.length / size));
  const link = (target: number, rel: string) => {
    const next = new URL(`${origin}/repositories/${repositoryId}${route}`);

    next.search = url.search;
    next.searchParams.set("page", String(target));
    return `<${next.href}>; rel="${rel}"`;
  };
  const links = [
    ...(number > 1 ? [link(number - 1, "prev")] : []),
    ...(number < last ? [link(number + 1, "next"), link(last, "last")] : []),
    ...(number > 1 ? [link(1, "first")] : []),
  ];

  return {
    status: 200,
    body: list.slice((number - 1) * size, number * size),
    link: links.length === 0 ? undefined : links.join(", "),
  };
}

function route(method: string, url: URL, origin: string): Reply {
  const path = /^\/(?:repos\/marimo-team\/marimo|repositories\/(\d+))(\/.*)?$/.exec(
    url.pathname,
  );

  if (
    (method !== "GET" && method !== "HEAD") ||
    path === null ||
    (path[1] !== undefined && Number(path[1]) !== repositoryId)
  ) {
    return notFound;
  }
  const rest = path[2] ?? "";
  const tag = /^\/releases\/tags\/([^/]+)$/.exec(rest)?.[1];

  if (rest === "") {
    return { status: 200, body: repository };
  }
  if (tag !== undefined) {
    const found = releases.find(
      (release) => release.tag_name === decodeURIComponent(tag),
    );

    return found === undefined ? notFound : { status: 200, body: found };
  }
  const list = lists.get(rest.slice(1));

  return list === undefined ? notFound : page(list, url, origin, rest);
}

/** Serves the recordings on a free loopback port until `close`. */
export async function serve(): Promise<Served> {
  const requests: Array<Request> = [];
  let origin = "";
  const server = NodeHttp.createServer((request, response) => {
    const url = new URL(request.url ?? "/", origin);
    const authorization = request.headers.authorization;
    const reply: Reply =
      authorization === undefined ||
      authorization === "" ||
      /^(?:Bearer|token) \S+$/i.test(authorization)
        ? route(request.method ?? "GET", url, origin)
        : {
            status: 401,
            body: {
              message: "Bad credentials",
              documentation_url: "https://docs.github.com/rest",
              status: "401",
            },
          };
    const body = JSON.stringify(reply.body);
    const etag = `W/"${NodeCrypto.createHash("sha256").update(body).digest("hex")}"`;
    const fresh = reply.status === 200 && request.headers["if-none-match"] === etag;
    const status = fresh ? 304 : reply.status;

    requests.push({
      method: request.method ?? "GET",
      path: url.pathname + url.search,
      status,
      authorization,
    });
    const headers = new Map<string, string>();

    if (!fresh) {
      headers.set("content-type", "application/json; charset=utf-8");
    }
    if (reply.status === 200) {
      headers.set("etag", etag);
      headers.set("cache-control", "public, max-age=60, s-maxage=60");
    }
    if (reply.link !== undefined) {
      headers.set("link", reply.link);
    }
    response.writeHead(status, Object.fromEntries(headers));
    response.end(fresh || request.method === "HEAD" ? undefined : body);
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();

  if (address === null || typeof address === "string") {
    throw new Error("The server has no port");
  }
  origin = `http://127.0.0.1:${address.port}`;
  return {
    url: origin,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
