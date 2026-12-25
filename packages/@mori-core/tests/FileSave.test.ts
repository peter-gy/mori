/**
 * Saving a notebook file while another program writes it, the interleavings
 * `specs/FileSave.tla.ts` models. The file system is real. A barrier lets the other
 * program act at a chosen step of the save.
 */
import * as NodeFs from "node:fs/promises";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as Files from "../src/Files.ts";
import type * as Names from "../src/internal/names.ts";

/** A file operation of the save, as the barrier sees it. */
interface Call {
  readonly operation: "open" | "lstat" | "exchange" | "rename" | "unlink";
  /** The file the call names first. */
  readonly file: string;
  /** Whether the call has returned. */
  readonly done: boolean;
  /** The text at the notebook's path when the barrier looks. */
  readonly text: string | null;
}

/** Work the barrier runs once, at the first call `when` accepts. */
const barrier = vi.hoisted(() => {
  const state = {
    steps: [] as Array<{ when: (call: Call) => boolean; work: () => Promise<void> }>,
    path: "",
    busy: false,
    exchanges: 0,
    /** Runs the step the call reaches, reading the path with the real file system. */
    look: async (operation: Call["operation"], file: string, done: boolean) => {
      if (state.busy || state.steps.length === 0) {
        return;
      }
      const actual = await vi.importActual<typeof NodeFs>("node:fs/promises");
      const text = await actual.readFile(state.path, "utf8").catch(() => null);
      const index = state.steps.findIndex((step) =>
        step.when({ operation, file, done, text }),
      );
      const step = state.steps[index];

      if (step === undefined) {
        return;
      }
      state.steps.splice(index, 1);
      state.busy = true;
      try {
        await step.work();
      } finally {
        state.busy = false;
      }
    },
  };
  /** Wraps a file operation so the barrier looks before and after it. */
  const around =
    <A extends [unknown, ...Array<unknown>], R>(
      operation: Call["operation"],
      call: (...args: A) => Promise<R>,
    ) =>
    async (...args: A) => {
      const file = String(args[0]);

      if (operation === "exchange" && !state.busy) {
        state.exchanges += 1;
      }
      await state.look(operation, file, false);
      const result = await call(...args);
      await state.look(operation, file, true);
      return result;
    };
  return Object.assign(state, { around });
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();
  const open = barrier.around("open", actual.open);
  const lstat = barrier.around("lstat", actual.lstat);
  const unlink = barrier.around("unlink", actual.unlink);
  const overrides = { open, lstat, unlink };

  return { ...actual, ...overrides, default: { ...actual, ...overrides } };
});

vi.mock("../src/internal/names.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof Names>();

  return {
    ...actual,
    exchange: barrier.around("exchange", actual.exchange),
    renameExclusive: barrier.around("rename", actual.renameExclusive),
  };
});

let root: string;
const at = (name: string) => NodePath.join(root, name);

beforeEach(async () => {
  root = await NodeFs.realpath(
    await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-save-")),
  );
  barrier.steps = [];
  barrier.busy = false;
  barrier.path = at("a.py");
  barrier.exchanges = 0;
});

afterEach(async () => {
  barrier.steps = [];
  barrier.busy = false;
  barrier.exchanges = 0;
  await NodeFs.rm(root, { recursive: true, force: true });
});

/** Runs `work` at the first file operation of the save that `when` accepts. */
const when = (accept: (call: Call) => boolean, work: () => Promise<void>) => {
  barrier.steps.push({ when: accept, work });
};
/** Once the save opened its temporary file, before it checks the file at the path. */
const temporaryOpened = (call: Call) =>
  call.operation === "open" && call.done && call.file.endsWith(".tmp");
/** Before the save exchanges its file with the path, which is where it starts to change the file. */
const beforeExchange = (call: Call) =>
  call.operation === "exchange" && !call.done && barrier.exchanges === 1;
/** Once the save exchanged its file in, before it looks at what the path holds. */
const beforeLookingAtPath = (call: Call) =>
  call.operation === "lstat" &&
  !call.done &&
  call.file === barrier.path &&
  barrier.exchanges === 1;
/** Before the save removes a file it looked at for the last time. */
const beforeRemoval = (call: Call) => call.operation === "unlink" && !call.done;
/** Before the save exchanges the two files back, once it saw its own file at the path. */
const beforeExchangeBack = (call: Call) =>
  call.operation === "exchange" && !call.done && barrier.exchanges === 2;
/** Once the save exchanged the two files back. */
const afterExchangeBack = (call: Call) =>
  call.operation === "exchange" && call.done && barrier.exchanges === 2;
/** As soon as the save's text is at the path, before the save reads anything again. */
const onceInstalled = (call: Call) => call.done && call.text === "host";

const contents = () => NodeFs.readFile(at("a.py"), "utf8");
const peerWrites = (text: string) => () => NodeFs.writeFile(at("a.py"), text);
/** Another editor saves by renaming its own file over the path. */
const editorRenames = (text: string) => async () => {
  await NodeFs.writeFile(at(".editor-swap"), text);
  await NodeFs.rename(at(".editor-swap"), at("a.py"));
};
/** The names of the conflict copies the save kept. */
const copies = async () =>
  (await NodeFs.readdir(root)).filter((name) =>
    /^a\.py\.[0-9a-f]{16}\.conflict$/.test(name),
  );
/** The text of each conflict copy a save answered, which must be every copy it kept. */
const reported = async (result: Awaited<ReturnType<typeof Files.save>>) => {
  const named = result.kind === "conflict" ? result.copies : [];

  expect([...named].sort()).toEqual((await copies()).sort());
  return Promise.all(named.map((copy) => NodeFs.readFile(at(copy), "utf8")));
};
/** The text of every file in the project, sorted. */
const versions = async () => {
  const names = await NodeFs.readdir(root);
  const texts = await Promise.all(
    names.map((name) => NodeFs.readFile(at(name), "utf8")),
  );
  return texts.sort();
};
const identityAt = async () => {
  const { dev, ino, birthtimeNs } = await NodeFs.lstat(at("a.py"), { bigint: true });
  return { dev, ino, birthtimeNs };
};

/** The file as the store read it before the save. */
const readBase = async () => {
  await NodeFs.writeFile(at("a.py"), "base");
  const base = await Files.read(root, "a.py");

  if (base === null) {
    throw new Error("The test file is missing");
  }

  return base;
};

describe("a save while another program writes the file in place", () => {
  it("answers a conflict and keeps their write when it lands as the save prepares", async () => {
    const base = await readBase();
    when(temporaryOpened, peerWrites("peer"));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await versions()).toEqual(["peer"]);
  });

  it("answers a conflict and keeps their write when it lands just before the exchange", async () => {
    const base = await readBase();
    when(beforeExchange, peerWrites("peer"));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await versions()).toEqual(["peer"]);
  });

  it("puts back their write when it lands between the last look and the removal", async () => {
    const base = await readBase();
    const editor = await NodeFs.open(at("a.py"), "r+");
    when(beforeRemoval, async () => void (await editor.write("peer", 0)));

    try {
      const result = await Files.save(root, "a.py", "host", base, undefined);

      expect(result).toEqual({
        kind: "conflict",
        gone: false,
        copies: [],
        found: "peer",
      });
      expect(await contents()).toBe("peer");
      expect(await versions()).toEqual(["peer"]);
    } finally {
      await editor.close();
    }
  });

  it("keeps such a write as a conflict copy when their newer file took the path", async () => {
    const base = await readBase();
    const editor = await NodeFs.open(at("a.py"), "r+");
    when(beforeRemoval, async () => {
      await editor.write("peer", 0);
      await editorRenames("newer")();
    });

    try {
      const result = await Files.save(root, "a.py", "host", base, undefined);

      expect(await reported(result)).toEqual(["peer"]);
      expect(await contents()).toBe("newer");
    } finally {
      await editor.close();
    }
  });

  it("names the copy it kept when a directory took the path since", async () => {
    const base = await readBase();
    when(beforeExchange, peerWrites("peer"));
    when(beforeLookingAtPath, async () => {
      await NodeFs.rm(at("a.py"));
      await NodeFs.mkdir(at("a.py"));
    });

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", found: null });
    const [copy = ""] = result.kind === "conflict" ? result.copies : [];
    expect(await NodeFs.readFile(at(copy), "utf8")).toBe("peer");
  });

  it("keeps a write into its own file that lands as the save removes it", async () => {
    const base = await readBase();
    let editor: NodeFs.FileHandle | undefined;
    when(beforeLookingAtPath, async () => {
      editor = await NodeFs.open(at("a.py"), "r+");
    });
    when(beforeExchange, peerWrites("theirs"));
    when(beforeRemoval, async () => void (await editor?.write("peer", 0)));

    try {
      const result = await Files.save(root, "a.py", "host", base, undefined);

      expect(await reported(result)).toEqual(["peer"]);
      expect(await contents()).toBe("theirs");
    } finally {
      await editor?.close();
    }
  });

  it("keeps the file's identity when it puts back their write, so bookmarks still find it", async () => {
    const base = await readBase();
    when(beforeExchange, peerWrites("peer"));

    await Files.save(root, "a.py", "host", base, undefined);

    expect(await identityAt()).toEqual(base.file);
  });

  it("keeps a write into its own file as a conflict copy when it lands before the save checks again", async () => {
    const base = await readBase();
    when(beforeExchange, peerWrites("peer"));
    when(onceInstalled, peerWrites("latest"));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await contents()).toBe("peer");
    expect(await identityAt()).toEqual(base.file);
    expect(await reported(result)).toEqual(["latest"]);
    expect(await versions()).toEqual(["latest", "peer"]);
  });

  it("keeps a write into its own file as a conflict copy when it lands as the save puts theirs back", async () => {
    const base = await readBase();
    when(beforeExchange, peerWrites("peer"));
    when(beforeExchangeBack, peerWrites("latest"));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await contents()).toBe("peer");
    expect(await reported(result)).toEqual(["latest"]);
    expect(await versions()).toEqual(["latest", "peer"]);
  });

  it("keeps their newest write when it lands through the descriptor they opened before the save", async () => {
    const base = await readBase();
    let held: NodeFs.FileHandle | undefined;
    when(beforeExchange, async () => {
      held = await NodeFs.open(at("a.py"), "r+");
      await held.write("peer", 0);
    });
    when(onceInstalled, async () => {
      await held?.truncate(0);
      await held?.write("latest", 0);
      await held?.close();
    });

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await contents()).toBe("latest");
    expect(await identityAt()).toEqual(base.file);
    expect(await versions()).toEqual(["latest"]);
  });

  it("keeps their newest write when it lands just after the save put theirs back", async () => {
    const base = await readBase();
    when(beforeExchange, peerWrites("peer"));
    when(afterExchangeBack, peerWrites("latest"));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await contents()).toBe("latest");
    expect(await versions()).toEqual(["latest"]);
  });

  it("overwrites only the version it read when the user chose to overwrite", async () => {
    const base = await readBase();
    await NodeFs.writeFile(at("a.py"), "theirs");
    when(beforeExchange, peerWrites("peer"));

    const decision = Files.overwriting("theirs");
    const result = await Files.save(root, "a.py", "host", base, decision);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await versions()).toEqual(["peer"]);
  });

  it("saves when nothing else writes the file", async () => {
    const base = await readBase();

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "saved", text: "host" });
    expect(await versions()).toEqual(["host"]);
  });

  it("saves after their write, which replaced the file it saved over", async () => {
    const base = await readBase();
    const saved = await Files.save(root, "a.py", "host", base, undefined);

    if (saved.kind !== "saved") {
      throw new Error("The first save did not save");
    }
    await peerWrites("peer")();

    expect(await Files.save(root, "a.py", "again", saved, undefined)).toMatchObject({
      kind: "conflict",
    });
    expect(await versions()).toEqual(["peer"]);
  });
});

describe("a save while another editor renames its file over the path", () => {
  it("answers a conflict and keeps their file when it lands just before the exchange", async () => {
    const base = await readBase();
    when(beforeExchange, editorRenames("editor"));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await versions()).toEqual(["editor"]);
  });

  it("saves and keeps their file when it lands after the save installed its own", async () => {
    const base = await readBase();
    when(onceInstalled, editorRenames("editor"));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "saved", text: "host" });
    expect(await versions()).toEqual(["editor"]);
  });

  it("leaves their file at the path and keeps the write it took as a conflict copy", async () => {
    const base = await readBase();
    when(beforeExchange, peerWrites("peer"));
    when(beforeLookingAtPath, editorRenames("editor"));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await contents()).toBe("editor");
    expect(await reported(result)).toEqual(["peer"]);
    expect(await versions()).toEqual(["editor", "peer"]);
  });

  it("keeps their file as a conflict copy when it lands just before the save exchanges back", async () => {
    const base = await readBase();
    when(beforeExchange, peerWrites("peer"));
    when(beforeExchangeBack, editorRenames("editor"));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await contents()).toBe("peer");
    expect(await reported(result)).toEqual(["editor"]);
    expect(await versions()).toEqual(["editor", "peer"]);
  });

  it("leaves their newest file at the path when two of their saves bracket the exchange back", async () => {
    const base = await readBase();
    when(beforeExchange, peerWrites("first"));
    when(beforeExchangeBack, editorRenames("second"));
    when(afterExchangeBack, editorRenames("last"));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await contents()).toBe("last");
    expect(await reported(result)).toEqual(["second"]);
    expect(await versions()).toEqual(["last", "second"]);
  });
});

/** Saves over whatever is at the path. */
const saveAny = async () =>
  Files.save(root, "a.py", "host", await readBase(), Files.overwritingAny);

describe("a save over whatever is there", () => {
  it("needs one try however often another program writes", async () => {
    for (const each of [temporaryOpened, beforeExchange]) {
      when(each, editorRenames(`theirs ${barrier.steps.length}`));
    }

    expect(await saveAny()).toMatchObject({ kind: "saved" });
    expect(barrier.exchanges).toBe(1);
    expect(await versions()).toEqual(["host"]);
  });

  it("follows a file that goes and comes back", async () => {
    when(beforeExchange, () => NodeFs.rm(at("a.py")));
    when(
      (call) => call.operation === "rename" && !call.done,
      () => NodeFs.writeFile(at("a.py"), "theirs"),
    );

    expect(await saveAny()).toMatchObject({ kind: "saved" });
    expect(await versions()).toEqual(["host"]);
  });

  it("writes a file that is gone", async () => {
    when(beforeExchange, () => NodeFs.rm(at("a.py")));

    expect(await saveAny()).toMatchObject({ kind: "saved" });
    expect(await versions()).toEqual(["host"]);
  });

  it.each([
    ["was there before", temporaryOpened],
    ["came just before the exchange", beforeExchange],
  ])("takes no directory that %s", async (_, moment) => {
    when(moment, async () => {
      await NodeFs.rm(at("a.py"));
      await NodeFs.mkdir(at("a.py"));
    });

    await expect(saveAny()).rejects.toThrow("a.py is not a regular file");
    expect(await NodeFs.readdir(root)).toEqual(["a.py"]);
    expect((await NodeFs.lstat(at("a.py"))).isDirectory()).toBe(true);
  });

  it("replaces the file at an absolute path the same way", async () => {
    await readBase();
    when(beforeExchange, editorRenames("theirs"));

    expect(await Files.overwriteAt(at("a.py"), "host")).toMatchObject({
      kind: "replaced",
    });
    expect(await versions()).toEqual(["host"]);
  });
});

describe("a save of a file that is gone", () => {
  it("creates the file again when the user chose to overwrite", async () => {
    const base = await readBase();
    await NodeFs.rm(at("a.py"));

    const result = await Files.save(
      root,
      "a.py",
      "host",
      base,
      Files.overwriting(null),
    );

    expect(result).toMatchObject({ kind: "saved" });
    expect(await versions()).toEqual(["host"]);
  });

  it("answers a conflict when another program creates the file first", async () => {
    const base = await readBase();
    await NodeFs.rm(at("a.py"));
    when(temporaryOpened, peerWrites("peer"));

    const result = await Files.save(
      root,
      "a.py",
      "host",
      base,
      Files.overwriting(null),
    );

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await versions()).toEqual(["peer"]);
  });
});

describe("a SQL sidecar replaced while another program writes it", () => {
  it("keeps their newest write and answers that the file changed", async () => {
    await NodeFs.writeFile(at("a.py"), "base");
    when(beforeExchange, peerWrites("peer"));
    when(onceInstalled, peerWrites("latest"));

    expect(await Files.replaceAt(at("a.py"), "host", "base")).toEqual({
      kind: "conflict",
      gone: false,
      copies: [expect.stringMatching(/a\.py\.[0-9a-f]{16}\.conflict$/)],
    });
    expect(await contents()).toBe("peer");
    expect(await versions()).toEqual(["latest", "peer"]);
  });
});

describe("a save while another program removes the file", () => {
  it("leaves the path empty and keeps the version it took when the removal lands before the save looks", async () => {
    const base = await readBase();
    when(beforeExchange, peerWrites("peer"));
    when(beforeLookingAtPath, () => NodeFs.rm(at("a.py")));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: true });
    expect(await reported(result)).toEqual(["peer"]);
    expect(await versions()).toEqual(["peer"]);
  });

  it("answers that the file is gone and keeps the version it took as a conflict copy", async () => {
    const base = await readBase();
    when(beforeExchange, peerWrites("peer"));
    when(beforeExchangeBack, () => NodeFs.rm(at("a.py")));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: true });
    expect(await reported(result)).toEqual(["peer"]);
    expect(await versions()).toEqual(["peer"]);
  });
});

describe("a save of a notebook whose name is near the file system's limit", () => {
  it("keeps their write as a conflict copy it names", async () => {
    const name = `${"n".repeat(228)}.py`;
    barrier.path = at(name);
    await NodeFs.writeFile(at(name), "base");
    const base = await Files.read(root, name);

    if (base === null) {
      throw new Error("The test file is missing");
    }
    when(beforeExchange, () => NodeFs.writeFile(at(name), "peer"));
    when(onceInstalled, () => NodeFs.writeFile(at(name), "latest"));

    const result = await Files.save(root, name, "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await NodeFs.readFile(at(name), "utf8")).toBe("peer");
    const named = result.kind === "conflict" ? result.copies : [];
    expect(named).toHaveLength(1);
    expect(Files.reserved(NodePath.basename(named[0] ?? ""))).toBe(true);
    expect(await NodeFs.readFile(at(named[0] ?? ""), "utf8")).toBe("latest");
  });
});
