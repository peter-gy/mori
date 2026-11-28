/** Resolves granted source paths and shares a stream for each attached notebook.
 * @module
 */
import * as Path from "node:path";
import * as Crypto from "node:crypto";
import * as Session from "@mori/clients/Session";
import { Schemas } from "@mori/core/Protocol";
import type * as Protocol from "@mori/core/Protocol";
import * as Value from "@mori/core/Value";
import { Effect } from "effect";

/** Explicit authority to sample named notebooks on one source host. Paths are absolute. */
export interface Grant {
  readonly name: string;
  readonly engine: "sql" | "js";
  readonly url: URL | string;
  readonly token: string;
  readonly paths: ReadonlyArray<string>;
  readonly operations: ReadonlyArray<"mori.value.read">;
}

export interface Binding {
  readonly grant: Grant;
  readonly notebook: {
    readonly id: Protocol.NotebookId;
    readonly name: string;
    readonly path: string;
  };
  readonly session: Session.NotebookSession;
  readonly admitted: () => boolean;
  readonly close: () => void;
}

type Resolution =
  | { status: "resolved"; binding: Binding }
  | { status: "unresolved" | "ambiguous" | "disconnected"; message: string };

/** Keeps source discovery separate from the paths and operations a grant admits. */
export class Sources {
  readonly #hosts = new Map<Grant, Session.HostSession>();
  readonly #notebooks = new Map<
    Grant,
    Map<string, { session: Session.NotebookSession; users: number }>
  >();
  readonly #identity = crypto.randomUUID();
  #closed = false;
  readonly root: string;
  readonly grants: ReadonlyArray<Grant>;
  constructor(root: string, grants: ReadonlyArray<Grant>) {
    this.root = root;
    this.grants = grants;
  }
  #catalog(grant: Grant) {
    let host = this.#hosts.get(grant);
    if (!host) {
      host = new Session.HostSession(
        Session.connect({
          url: grant.url,
          token: grant.token,
          attachment: {
            kind: "composite",
            name: "mori composite",
            identity: this.#identity,
          },
          fetch: (url, init) => fetch(url, { ...init, redirect: "error" }),
        }),
      );
      this.#hosts.set(grant, host);
    }
    return host;
  }
  async resolve(
    locator: string,
    wake: () => void,
    signal: AbortSignal,
  ): Promise<Resolution> {
    const qualifier = /^(sql|js):/.exec(locator);
    const path = Path.resolve(this.root, locator.slice(qualifier?.[0].length ?? 0));
    const permits = (grant: Grant) =>
      this.grants.includes(grant) &&
      grant.operations.includes("mori.value.read") &&
      grant.paths.includes(path) &&
      (!qualifier || qualifier[1] === grant.engine);
    const matches: Array<{
      grant: Grant;
      host: Session.HostSession;
      notebook: Binding["notebook"];
    }> = [];
    for (const grant of this.grants.filter(permits)) {
      const host = this.#catalog(grant);
      await host.waitFor(
        (state) =>
          state.phase === "live" &&
          [...state.projects.values()].every(
            (project) => project.status !== "indexing",
          ),
      );
      signal.throwIfAborted();
      if (this.#closed || host.state.status !== "connected") {
        return { status: "disconnected", message: "Source catalog disconnected" };
      }
      for (const nb of host.state.notebooks.values()) {
        const root = host.state.projects.get(nb.project_id)?.root;
        if (
          root &&
          nb.path &&
          Path.resolve(root, nb.path) === path &&
          nb.operations.includes("mori.value.read")
        ) {
          matches.push({
            grant,
            host,
            notebook: {
              id: Schemas.NotebookId.make(nb.id),
              name: nb.name,
              path: nb.path,
            },
          });
        }
      }
    }
    const [match] = matches;
    if (!match) {
      return { status: "unresolved", message: "No grant admits a notebook at " + path };
    }
    if (matches.length !== 1) {
      return {
        status: "ambiguous",
        message: "Multiple granted notebooks serve " + path,
      };
    }
    const { grant, host, notebook } = match;
    const watchers =
      this.#notebooks.get(grant) ??
      new Map<string, { session: Session.NotebookSession; users: number }>();
    this.#notebooks.set(grant, watchers);
    const watcher = watchers.get(notebook.id) ?? {
      session: host.notebook(notebook.id),
      users: 0,
    };
    watchers.set(notebook.id, watcher);
    watcher.users++;
    const detach = watcher.session.subscribe(wake);
    const unwatch = host.subscribe(wake);
    let closed = false;
    const close = () => {
      if (closed) {
        return;
      }
      closed = true;
      detach();
      unwatch();
      watcher.users--;
      if (watcher.users === 0) {
        watcher.session.close();
        watchers.delete(notebook.id);
      }
    };
    try {
      signal.addEventListener("abort", close, { once: true });
      await watcher.session.ready;
      signal.throwIfAborted();
      return {
        status: "resolved",
        binding: {
          grant,
          notebook,
          session: watcher.session,
          close,
          admitted: () => {
            const entry = host.state.notebooks.get(notebook.id);
            const root = entry && host.state.projects.get(entry.project_id)?.root;
            return (
              !closed &&
              !this.#closed &&
              host.state.status === "connected" &&
              permits(grant) &&
              !!root &&
              !!entry?.path &&
              Path.resolve(root, entry.path) === path &&
              entry.operations.includes("mori.value.read")
            );
          },
        },
      };
    } catch (error) {
      close();
      throw error;
    } finally {
      signal.removeEventListener("abort", close);
    }
  }
  close() {
    this.#closed = true;
    for (const group of this.#notebooks.values()) {
      for (const watcher of group.values()) {
        watcher.session.close();
      }
    }
    for (const host of this.#hosts.values()) {
      host.close();
    }
  }
}

/** The live binding under this grant, excluding variables retained by an ended runtime. */
export function variable(binding: Binding, name: string) {
  const s = binding.session.state;
  const runtime = s.runtime;
  if (
    !binding.admitted() ||
    s.status !== "connected" ||
    s.phase !== "live" ||
    !runtime ||
    runtime.state.status === "ended"
  ) {
    return undefined;
  }
  return [...s.variables.values()].find(
    (v) =>
      v.name === name && s.executions.get(v.execution_id)?.runtime_id === runtime.id,
  );
}

/** Samples a revision and verifies the source's immutable response before committing it. */
export async function sample(binding: Binding, name: string, signal: AbortSignal) {
  const v = variable(binding, name);
  const generation = binding.session.state.runtime?.id;
  if (!v || !generation) {
    throw new Error("The source does not currently bind " + name);
  }
  const response = await Effect.runPromise(
    binding.session.client.readValue(name, v.revision),
    { signal },
  );
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error("Missing source response body");
  }
  const cancel = () => {
    void reader.cancel().catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    if (!response.ok) {
      throw new Error("Source read returned HTTP " + response.status);
    }
    const mime = response.headers.get("content-type")?.split(";")[0];
    const encoding =
      mime === Value.mediaTypes.arrow
        ? "arrow"
        : mime === Value.mediaTypes.json
          ? "json"
          : null;
    const capturedAt = response.headers.get("mori-captured-at");
    const mode = response.headers.get("mori-capture");
    if (
      !encoding ||
      !capturedAt ||
      !Number.isFinite(Date.parse(capturedAt)) ||
      (mode !== "sample" && mode !== "snapshot")
    ) {
      throw new Error("Invalid source capture metadata");
    }
    const limit = encoding === "arrow" ? Value.arrowLimit : Value.jsonLimit;
    const chunks: Array<Uint8Array> = [];
    const hash = Crypto.createHash("sha256");
    let bytes = 0;
    for (;;) {
      signal.throwIfAborted();
      const part = await reader.read();
      if (part.done) {
        break;
      }
      bytes += part.value.byteLength;
      if (bytes > limit) {
        throw new Error("Source value exceeds its transfer limit");
      }
      hash.update(part.value);
      chunks.push(part.value);
    }
    signal.throwIfAborted();
    const digest = hash.digest("hex");
    if (digest !== response.headers.get("mori-digest")) {
      throw new Error("Source digest changed during transfer");
    }
    const now = variable(binding, name);
    if (
      binding.session.state.runtime?.id !== generation ||
      now?.revision.execution_id !== v.revision.execution_id ||
      now.revision.update !== v.revision.update
    ) {
      throw new Error("Source revision changed during transfer");
    }
    return {
      encoding,
      chunks,
      digest,
      capture: mode,
      captured_at: Schemas.Timestamp.make(capturedAt),
      source_revision: Schemas.Revision.make({
        execution_id: Schemas.ExecutionId.make(v.revision.execution_id),
        update: v.revision.update,
      }),
      generation,
      variable: v,
    } as const;
  } finally {
    signal.removeEventListener("abort", cancel);
    await reader.cancel();
  }
}
