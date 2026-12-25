/**
 * Runs inside `index.html`, before anything else has loaded.
 *
 * It draws the page's quiet shell in the right shape, asks for the chunks of the page
 * the address names, and sends the first requests, which `Early.fetch` hands to the app.
 * The build compiles it into the page, so it imports nothing at run time.
 *
 * @module
 */
import type { keyOf as KeyOf, Requests } from "./Early.ts";

/** Matches a compact window, as `@mori/design/Compact` has it. */
declare const moriCompact: string;

/** The files of each page and view, which the build writes into `index.html`. */
declare const moriFiles: {
  readonly launcher: ReadonlyArray<string>;
  readonly document: ReadonlyArray<string>;
  /** By view id, such as `canvas`. */
  readonly views: Readonly<Record<string, ReadonlyArray<string>>>;
};

/** `Early.keyOf`, which this file cannot import. */
const keyOf: typeof KeyOf = (method, path, authorization) =>
  [method, path, authorization ?? ""].join("\n");

const { pathname, search, hash } = location;
const launcher = pathname === "/";
document.documentElement.dataset.page = launcher ? "launcher" : "document";
document.documentElement.dataset.room = matchMedia(moriCompact).matches
  ? "compact"
  : "wide";

/** The app says something, so its first page replaces the shell. */
const drawn =
  ".launcher, .workspace, .page-failure, .gate-card > :not(svg, .md-caption)";

document.addEventListener("DOMContentLoaded", () => {
  const root = document.querySelector("#root");
  const shell = document.querySelector("#shell");
  if (root === null || shell === null) {
    return;
  }
  // The observer hears of the page before the browser paints it, so nothing flashes.
  new MutationObserver((_changes, observer) => {
    if (root.querySelector(drawn) !== null) {
      shell.remove();
      observer.disconnect();
    }
  }).observe(root, { childList: true, subtree: true });
});

const early: Requests = [];
window.moriEarly = early;

/** How long an answer waits for the app before its connection is given back. */
const patience = 20_000;

const send = (
  path: string,
  authorization: string,
  { method = "GET", ...headers }: Record<string, string> = {},
) => {
  const controller = new AbortController();
  const response = fetch(path, {
    method,
    headers: { ...headers, authorization },
    signal: controller.signal,
  });
  // The app hears of a failure once it asks for the answer.
  response.catch(() => undefined);
  const pending = {
    key: keyOf(method, path, authorization),
    response,
    abort: (reason?: unknown) => controller.abort(reason),
  };
  early.push(pending);
  setTimeout(() => {
    const index = early.indexOf(pending);
    if (index !== -1) {
      early.splice(index, 1);
      controller.abort();
    }
  }, patience);

  return response;
};

/** The texts a record of an answer holds under `names`. */
const textsIn = (record: unknown, ...names: ReadonlyArray<string>) => {
  const values = new Map<string, unknown>(
    typeof record === "object" && record !== null ? Object.entries(record) : [],
  );
  return names.map((name) => {
    const value = values.get(name);
    return typeof value === "string" ? value : undefined;
  });
};

/** What `read` finds in an answer, or nothing in a refusal. The app reads it itself. */
const found = async <A>(response: Promise<Response>, read: (value: unknown) => A) => {
  const answer = await response;
  return answer.ok ? read(await answer.clone().json()) : undefined;
};

/** The name this tab's streams share, which `@mori/view/Gateway` keeps under this key. */
const identity = () => {
  const key = "mori-web-identity";
  const kept = sessionStorage.getItem(key);
  if (kept !== null) {
    return kept;
  }
  const fresh = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  sessionStorage.setItem(key, fresh);
  return fresh;
};

const openLauncher = async (authorization: string) => {
  const ids = await found(send("/api/hosts", authorization), (hosts) =>
    Array.isArray(hosts) ? hosts.flatMap((host) => textsIn(host, "id")) : [],
  );
  for (const id of ids ?? []) {
    if (id !== undefined) {
      void send(`/api/hosts/${encodeURIComponent(id)}/catalog`, authorization);
    }
  }
};

const openDocument = async (authorization: string) => {
  const [, kind, first = "", , second = ""] = pathname
    .split("/")
    .map(decodeURIComponent);
  const address: Record<string, string> =
    kind === "source" ? { source: first } : { host: first, notebook: second };
  const resolve = (query: Record<string, string>) =>
    found(
      send(`/api/notebook-links?${new URLSearchParams(query)}`, authorization),
      (link) => textsIn(link, "host", "notebook", "source"),
    );

  void send("/api/hosts", authorization);
  const [id, notebook, source] = (await resolve(address)) ?? [];
  if (id === undefined || notebook === undefined) {
    return;
  }
  if (kind !== "source" && source !== undefined) {
    // The app moves to the document's lasting address and looks it up there again.
    void resolve({ source });
  }
  const host = `/api/hosts/${encodeURIComponent(id)}`;
  void send(
    `${host}/marimo/notebooks/${encodeURIComponent(notebook)}/events`,
    authorization,
    {
      accept: "text/event-stream",
      "marimo-attachment-kind": "browser",
      "marimo-attachment-name": "mori-web",
      "marimo-attachment-identity": identity(),
    },
  );
  void send(`${host}/catalog`, authorization);
};

const start = async () => {
  try {
    const key = new URLSearchParams(hash.slice(1)).get("key");
    const [token] =
      key === null
        ? [sessionStorage.getItem("mori-web-session") ?? undefined]
        : ((await found(
            send("/api/session", `Bearer ${key}`, { method: "POST" }),
            (session) => textsIn(session, "token"),
          )) ?? []);

    if (token !== undefined && (launcher || /^\/(h|source)\//.test(pathname))) {
      const authorization = `Bearer ${token}`;
      void send("/api/session", authorization);
      await (launcher ? openLauncher : openDocument)(authorization);
    }
  } catch {
    // Without an early answer the app sends its requests itself.
  }
};

// oxlint-disable-next-line unicorn/prefer-top-level-await -- The build puts this file into a classic script, which has no top-level await.
void start();

/** What a file that is no script is loaded as. */
const kindOf = (href: string) =>
  href.endsWith(".css") ? "style" : href.endsWith(".woff2") ? "font" : undefined;

/** Loads files without running them, `now` for this page or later for the next. */
const load = (files: ReadonlyArray<string>, now: boolean) => {
  for (const href of new Set(files)) {
    const link = document.createElement("link");
    const kind = kindOf(href);
    link.rel = now ? (kind === undefined ? "modulepreload" : "preload") : "prefetch";
    link.as = kind ?? "script";
    link.crossOrigin = "";
    // The browser opens six connections over HTTP/1.1. The requests above take the next
    // free one, ahead of files that wait.
    link.fetchPriority = "low";
    link.href = href;
    document.head.append(link);
  }
};

/** The files of a document, with the views the address opens or the notebook. */
const documentFiles = () => {
  const views = (new URLSearchParams(search).get("panes") ?? "notebook").split(",");
  return [
    ...moriFiles.document,
    ...views.flatMap((view) => moriFiles.views[view.trim()] ?? []),
  ];
};

/** Whether a person asked the browser to save data, where it says so. */
const savesData = () => {
  const connection = "connection" in navigator ? navigator.connection : undefined;
  return (
    typeof connection === "object" &&
    connection !== null &&
    "saveData" in connection &&
    connection.saveData === true
  );
};

load(launcher ? moriFiles.launcher : documentFiles(), true);

if (launcher) {
  // The next page is a document. Its files wait in the browser's cache once this page is
  // done, except where a person asked the browser to save data.
  addEventListener("load", () => {
    if (!savesData()) {
      setTimeout(() => load(documentFiles(), false), 2000);
    }
  });
}
