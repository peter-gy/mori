import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import * as NodeTimers from "node:timers/promises";
import { Effect, Fiber } from "effect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as Spool from "../src/Spool.ts";
import type * as Protocol from "@mori/core/Protocol";
import { data, document, open, until } from "./host.ts";

/**
 * Holds on the spool's filesystem calls, each taken once: the next open of an
 * installed blob, the next creation of a temporary file, the moment after the next
 * rename, the next deletion of a blob before it happens, and a failure of the next
 * deletion.
 */
const disk = vi.hoisted(() => {
  const holds = new Map<
    "open" | "create" | "renamed" | "unlink" | "remove",
    () => Promise<void>
  >();

  return {
    set: (
      call: "open" | "create" | "renamed" | "unlink" | "remove",
      wait: () => Promise<void>,
    ) => {
      holds.set(call, wait);
    },
    clear: () => holds.clear(),
    take: (call: "open" | "create" | "renamed" | "unlink" | "remove") => {
      const wait = holds.get(call);

      holds.delete(call);

      return wait;
    },
  };
});

// The fault ledger outlives a case, so every case starts and ends with it clear.
beforeEach(disk.clear);
afterEach(disk.clear);

// An adoption reads the installed copy of a digest it already holds to verify it, so
// holding that open stands in for a slow disk at that moment. A hold after a rename
// stands for an adoption interrupted once the disk has its file, and a hold before an
// unlink or a create for a slow deletion or capture.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();

  return {
    ...actual,
    open: async (...args: Parameters<typeof actual.open>) => {
      const path = String(args[0]);

      if (path.includes(`${NodePath.sep}sha256${NodePath.sep}`)) {
        await disk.take("open")?.();
      }

      if (path.endsWith(".part")) {
        await disk.take("create")?.();
      }

      return actual.open(...args);
    },
    rename: async (...args: Parameters<typeof actual.rename>) => {
      await actual.rename(...args);
      await disk.take("renamed")?.();
    },
    rm: async (...args: Parameters<typeof actual.rm>) => {
      const fail = disk.take("remove");

      if (fail !== undefined) {
        await fail();
        throw new Error("EIO: the disk could not delete the file");
      }

      if (String(args[0]).endsWith(".json")) {
        await disk.take("unlink")?.();
      }

      return actual.rm(...args);
    },
  };
});

/** The spool's files on disk, temporary captures and installed blobs alike. */
const filesIn = async (directory: string) =>
  (await NodeFs.readdir(directory, { recursive: true })).filter(
    (name) => name.endsWith(".part") || name.endsWith(".json"),
  );

describe("the spool's turns", () => {
  it("keeps a duplicate it is adopting when its other owner is released meanwhile", async () => {
    const directory = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-spool-"),
    );

    try {
      const spool = await Effect.runPromise(Spool.make({ directory, budget: 6 }));
      const capture = (notebookId: string, json: string) =>
        Effect.runPromise(spool.engine.capture({ notebookId, name: "v", json }));
      const adopt = (notebookId: string, media: Protocol.Media, owner: string) =>
        Effect.runPromise(spool.adopt(notebookId, "v", media, owner));

      const first = await adopt("A", await capture("A", "123"), "revision:a");
      const duplicate = await capture("B", "123");
      const reading = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();

      disk.set("open", async () => {
        reading.resolve();
        await resume.promise;
      });

      const adopted = adopt("B", duplicate, "revision:b");

      await reading.promise;

      // While the adoption verifies the installed copy, core forgets the execution
      // that pinned it, and another notebook captures a value.
      let released = false;
      let captured = false;
      const release = Effect.runPromise(spool.release("revision:a")).then(() => {
        released = true;
      });
      const third = capture("C", "456").then(() => {
        captured = true;
      });

      await NodeTimers.setTimeout(50);
      expect([released, captured]).toEqual([false, false]);
      resume.resolve();

      const blob = await adopted;

      await release;
      await third;
      expect(blob.digest).toBe(first.digest);
      expect(spool.blob(blob.digest)).toBeDefined();
      await Effect.runPromise(spool.stage("B", [blob.digest]));
      expect(
        await Effect.runPromise(
          spool.engine.load({ notebookId: "B", handle: blob.handle }),
        ),
      ).toBe("123");
      expect(spool.resident()).toBe(6);
    } finally {
      await NodeFs.rm(directory, { recursive: true, force: true });
    }
  });

  it("indexes an adoption interrupted once its file was installed, so releasing it deletes the file", async () => {
    const directory = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-spool-"),
    );

    try {
      const spool = await Effect.runPromise(Spool.make({ directory, budget: 12 }));
      const media = await Effect.runPromise(
        spool.engine.capture({ notebookId: "n", name: "v", json: "123" }),
      );
      const renamed = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();

      disk.set("renamed", async () => {
        renamed.resolve();
        await resume.promise;
      });

      const adoption = Effect.runFork(spool.adopt("n", "v", media, "a"));

      await renamed.promise;

      // The interruption waits for the installed file to be indexed.
      const interrupted = Effect.runPromise(Fiber.interrupt(adoption));

      resume.resolve();
      await interrupted;
      await Effect.runPromise(spool.settle("n"));
      expect([(await filesIn(directory)).length, spool.resident()]).toEqual([1, 3]);
      await Effect.runPromise(spool.release("a"));
      expect([(await filesIn(directory)).length, spool.resident()]).toEqual([0, 0]);
    } finally {
      await NodeFs.rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a blob whose deletion failed charged, and deletes it on the next turn", async () => {
    const directory = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-spool-"),
    );

    try {
      const spool = await Effect.runPromise(Spool.make({ directory, budget: 6 }));
      const capture = (json: string) =>
        Effect.runPromise(spool.engine.capture({ notebookId: "n", name: "v", json }));

      await Effect.runPromise(spool.adopt("n", "v", await capture("123"), "a"));

      // The deletion fails when the blob is released and again on the next turn.
      let failures = 2;
      const fail = async () => {
        failures -= 1;

        if (failures > 0) {
          disk.set("remove", fail);
        }
      };

      disk.set("remove", fail);
      await Effect.runPromise(spool.release("a"));

      // The file is still on disk, so it still takes its bytes of the budget.
      expect([(await filesIn(directory)).length, spool.resident()]).toEqual([1, 3]);
      await expect(capture("4567")).rejects.toThrow();
      expect([(await filesIn(directory)).length, spool.resident()]).toEqual([1, 3]);

      await Effect.runPromise(spool.release("a"));
      expect([(await filesIn(directory)).length, spool.resident()]).toEqual([0, 0]);
      expect(await capture("4567")).toBeDefined();
    } finally {
      await NodeFs.rm(directory, { recursive: true, force: true });
    }
  });

  it("deletes a file the disk held on to although nothing uses the spool again", async () => {
    const directory = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-spool-"),
    );

    try {
      const spool = await Effect.runPromise(Spool.make({ directory }));
      const media = await Effect.runPromise(
        spool.engine.capture({ notebookId: "n1", name: "x", json: "500" }),
      );
      await Effect.runPromise(spool.adopt("n1", "x", media, "revision:x"));

      disk.set("remove", () => Promise.resolve());
      await Effect.runPromise(spool.release("revision:x"));
      expect(await filesIn(directory)).toHaveLength(1);

      await until(async () => (await filesIn(directory)).length === 0);
      expect(spool.resident()).toBe(0);
    } finally {
      await NodeFs.rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a sound blob whose file the process could not open for a moment", async () => {
    const directory = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-spool-"),
    );

    try {
      const spool = await Effect.runPromise(Spool.make({ directory }));
      const media = await Effect.runPromise(
        spool.engine.capture({ notebookId: "n1", name: "x", json: "500" }),
      );
      const blob = await Effect.runPromise(spool.adopt("n1", "x", media, "revision:x"));

      disk.set("open", () =>
        Promise.reject(Object.assign(new Error("EMFILE"), { code: "EMFILE" })),
      );
      await expect(Effect.runPromise(spool.read(blob.digest))).rejects.toThrow(
        /EMFILE/,
      );

      expect(spool.blob(blob.digest)).toEqual(blob);
      expect(await Effect.runPromise(spool.read(blob.digest))).toMatchObject({
        encoding: "json",
        mode: "snapshot",
      });
    } finally {
      await NodeFs.rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a blob an adoption installed when a release queued behind it begins", async () => {
    const directory = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-spool-"),
    );

    try {
      const spool = await Effect.runPromise(Spool.make({ directory, budget: 60 }));
      const capture = () =>
        Effect.runPromise(
          spool.engine.capture({ notebookId: "n", name: "v", json: "123" }),
        );

      await Effect.runPromise(spool.adopt("n", "v", await capture(), "first"));

      const duplicate = await capture();
      const entered = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();

      // The blob's deletion fails when it is released, and again when the next turn,
      // the adoption of the same bytes, tries it, while a release waits behind it.
      disk.set("remove", async () => {});
      await Effect.runPromise(spool.release("first"));
      disk.set("remove", async () => {
        entered.resolve();
        await resume.promise;
      });

      const adopting = Effect.runPromise(spool.adopt("n", "v", duplicate, "second"));

      await entered.promise;

      const releasing = Effect.runPromise(spool.release("first"));

      resume.resolve();

      const current = await adopting;

      await releasing;
      await Effect.runPromise(spool.stage("n", [current.digest]));
      expect(
        await Effect.runPromise(
          spool.engine.load({ notebookId: "n", handle: current.handle }),
        ),
      ).toBe("123");
      expect([(await filesIn(directory)).length, spool.resident()]).toEqual([1, 3]);
    } finally {
      await NodeFs.rm(directory, { recursive: true, force: true });
    }
  });

  it("keeps a blob an adoption installs while an interrupted release's deletion finishes", async () => {
    const directory = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-spool-"),
    );

    try {
      const spool = await Effect.runPromise(Spool.make({ directory, budget: 30 }));
      const capture = () =>
        Effect.runPromise(
          spool.engine.capture({ notebookId: "n", name: "v", json: "123" }),
        );

      await Effect.runPromise(spool.adopt("n", "v", await capture(), "first"));

      const duplicate = await capture();
      const entered = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();

      disk.set("unlink", async () => {
        entered.resolve();
        await resume.promise;
      });

      const releasing = Effect.runFork(spool.release("first"));

      await entered.promise;

      const stopped = Effect.runPromise(Fiber.interrupt(releasing));
      let adopted = false;
      const adopting = Effect.runPromise(
        spool.adopt("n", "v", duplicate, "second"),
      ).then((blob) => {
        adopted = true;

        return blob;
      });

      // The deletion is under way, so the adoption waits for the release's turn to end.
      await NodeTimers.setTimeout(100);
      expect(adopted).toBe(false);
      resume.resolve();
      await stopped;

      const current = await adopting;

      await Effect.runPromise(spool.stage("n", [current.digest]));
      expect(
        await Effect.runPromise(
          spool.engine.load({ notebookId: "n", handle: current.handle }),
        ),
      ).toBe("123");
      expect([(await filesIn(directory)).length, spool.resident()]).toEqual([1, 3]);
    } finally {
      await NodeFs.rm(directory, { recursive: true, force: true });
    }
  });

  it("charges a capture interrupted as it writes, and deletes its file with its notebook", async () => {
    const directory = await NodeFs.mkdtemp(
      NodePath.join(NodeOs.tmpdir(), "mori-spool-"),
    );

    try {
      const spool = await Effect.runPromise(Spool.make({ directory, budget: 6 }));
      const entered = Promise.withResolvers<void>();
      const resume = Promise.withResolvers<void>();

      disk.set("create", async () => {
        entered.resolve();
        await resume.promise;
      });

      const writer = Effect.runFork(
        spool.engine.capture({ notebookId: "sample", name: "v", json: "123" }),
      );

      await entered.promise;

      const stopped = Effect.runPromise(Fiber.interrupt(writer));
      let settled = false;
      const settling = Effect.runPromise(spool.settle("sample")).then(() => {
        settled = true;
      });

      // The file is being written, so the settlement waits for the capture's turn.
      await NodeTimers.setTimeout(100);
      expect(settled).toBe(false);
      resume.resolve();
      await stopped;
      await settling;
      expect([(await filesIn(directory)).length, spool.resident()]).toEqual([0, 0]);
    } finally {
      await NodeFs.rm(directory, { recursive: true, force: true });
    }
  });
});

describe("the spool's turns across notebooks", () => {
  it("runs another notebook's cell that transfers nothing while a capture holds the spool", async () => {
    const s = await open({
      "a.mori": document({ t: "%%sql\nt = 1", n: "%%js\nconst n = t + 1;" }),
      "b.mori": document({ v: "%%sql\nSELECT 42 AS answer" }),
    });
    const resume = Promise.withResolvers<void>();

    try {
      const a = await s.notebook("a.mori");
      const b = await s.notebook("b.mori");
      const entered = Promise.withResolvers<void>();

      await a.start();
      await b.start();
      // The SQL child writes `t` for the JavaScript cell, and the disk holds the file.
      disk.set("create", async () => {
        entered.resolve();
        await resume.promise;
      });

      const transferring = a.run("t", "n");

      await Promise.race([
        entered.promise,
        transferring.then(() => {
          throw new Error("The run wrote no file for its transfer");
        }),
      ]);

      const other = await Promise.race([
        b.run("v"),
        NodeTimers.setTimeout(5000).then(() => {
          throw new Error("The other notebook waited for the spool");
        }),
      ]);

      expect(other.state).toMatchObject({ outcome: { kind: "succeeded" } });
      resume.resolve();
      expect((await transferring).state).toMatchObject({
        outcome: { kind: "succeeded" },
      });
    } finally {
      resume.resolve();
      await s.close();
    }
  }, 60_000);

  it.each([
    ["captures a SQL value", 1, "%%sql\nbase = 500", "%%js\nconst total = base * 2;"],
    [
      "captures a JavaScript value",
      1,
      "%%js\nconst base = 500;",
      '%%sql\nrow = mo.sql(f"""SELECT {base} AS v""")',
    ],
    ["adopts a capture", 2, "%%sql\nbase = 500", "%%js\nconst total = base * 2;"],
  ])(
    "ends a stop while the disk never answers a turn that %s",
    async (_, nth, base, total) => {
      const compose = await open({ "doc.mori": document({ base, total }) });
      const stuck = Promise.withResolvers<void>();

      try {
        const notebook = await compose.notebook("doc.mori");
        await notebook.start();
        const reached = Promise.withResolvers<void>();
        const hold = (left: number) => {
          disk.set("create", () => {
            if (left > 1) {
              hold(left - 1);
              return Promise.resolve();
            }
            reached.resolve();
            return stuck.promise;
          });
        };
        hold(nth);
        data(await notebook.client.run({ cells: [{ id: "base" }] }));
        await reached.promise;

        data(await notebook.client.stop());
        const handle = await Effect.runPromise(compose.host.notebook(notebook.id));
        await until(async () => {
          const runtime = await Effect.runPromise(handle.runtime);
          return runtime === null || runtime.state.status === "ended";
        }, 5000);
      } finally {
        stuck.resolve();
        await compose.close();
      }
    },
  );
});
