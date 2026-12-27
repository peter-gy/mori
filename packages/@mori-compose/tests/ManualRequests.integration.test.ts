/**
 * A request that changes something goes out only when a run names its cell, in a Hurl
 * document and in a composite one, whatever the cell looks like.
 */
import * as NodeHttp from "node:http";
import * as Judgments from "@mori/clients/Judgments";
import * as Session from "@mori/clients/Session";
import * as Served from "@mori/core/testing/Served";
import * as Hurl from "@mori/hurl";
import * as HurlHost from "@mori/hurl/host";
import { expect, it } from "vite-plus/test";
import { document, open } from "./host.ts";

/** A server that lists the requests other than GET it was sent. */
async function recorder() {
  const changes: Array<string> = [];
  const server = NodeHttp.createServer((request, response) => {
    if (request.method !== "GET") {
      changes.push(`${request.method} ${request.url}`);
    }
    response.end("one\ntwo\n");
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = address !== null && typeof address === "object" ? address.port : 0;

  return {
    changes,
    variables: { server: `http://127.0.0.1:${port}` },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

type Cells = Readonly<Record<string, string>>;

/** Serves cells as one document, and answers it with its host's address. */
const kinds = {
  "a Hurl document": async (cells: Cells, settings: Hurl.Settings) => {
    const served = await Served.open(HurlHost.make(settings), {
      "a.hurl": Served.cellFile("#")(cells),
    });

    return {
      ...served,
      notebook: await served.notebook("a.hurl"),
    };
  },
  "a composite document": async (cells: Cells, settings: Hurl.Settings) => {
    const source = await open(
      {
        "a.mori": document(
          Object.fromEntries(
            Object.entries(cells).map(([id, code]) => [id, "%%hurl\n" + code]),
          ),
        ),
      },
      { engines: [Hurl.make(settings)] },
    );
    const { id } = await source.notebook("a.mori");

    return {
      close: source.close,
      url: String(source.client.url),
      token: "compose",
      notebook: await Served.attach(source.client, source.host, id),
    };
  },
};

/** A GET whose assert holds a string over several lines, and a POST after it. */
const after = [
  "GET {{server}}/lines?of={{size}}",
  "HTTP 200",
  "[Asserts]",
  "body == ```",
  "one",
  "two",
  "```",
  "",
  "POST {{server}}/send",
  "HTTP 200",
].join("\n");
/** A header that looks as if it opened a string, which hides the POST from the lines. */
const hidden = [
  "GET {{server}}/lines?of={{size}}",
  "X-Fence: ```",
  "HTTP 200",
  "",
  "POST {{server}}/send",
  "HTTP 200",
].join("\n");

it.each(
  Object.entries(kinds).flatMap(([kind, serve]) => [
    { kind, serve, what: "after a string of several lines", code: after, sends: true },
    { kind, serve, what: "that the lines hide", code: hidden, sends: false },
  ]),
)("$kind never sends a POST $what unasked", async ({ serve, code, sends }) => {
  const { changes, variables, close } = await recorder();
  const { notebook, url, token, ...served } = await serve(
    {
      size: 'GET {{server}}/size\nHTTP 200\n[Captures]\nsize: header "content-length"',
      send: code,
    },
    { variables },
  );
  const session = new Session.NotebookSession(
    Session.connect({ url, token }).notebook(notebook.id),
  );
  /** The cells a client runs when it runs the stale ones. */
  const stale = async () =>
    Judgments.of(await session.waitFor((state) => Session.analysis(state) !== null))
      .needs.stale;

  try {
    await notebook.start();
    await notebook.run("size");
    expect(changes, "a run of the cell above").toEqual([]);
    const pressed = await stale();

    if (pressed.length > 0) {
      await notebook.run(...pressed);
    }
    expect(changes, "a run of the stale cells").toEqual([]);

    await notebook.run("send");
    const { outcome } = Served.result(await notebook.state(), "send");

    expect(changes, "a run that names the cell").toEqual(sends ? ["POST /send"] : []);
    expect(outcome).toMatchObject(
      sends
        ? { kind: "succeeded" }
        : { kind: "failed", error: { kind: "hidden-request" } },
    );
  } finally {
    session.close();
    await served.close();
    close();
  }
});
