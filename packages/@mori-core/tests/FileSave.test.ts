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

/** A file operation of the save, as the barrier sees it. */
interface Call {
  readonly operation: "open" | "rename" | "link" | "unlink";
  /** The file the call names first. */
  readonly file: string;
  /** Whether the call has returned. */
  readonly done: boolean;
  /** The text at the notebook's path when the barrier looks. */
  readonly text: string | null;
}

/** Work the barrier runs once, at the first call `when` accepts. */
const barrier = vi.hoisted(() => ({
  steps: [] as Array<{ when: (call: Call) => boolean; work: () => Promise<void> }>,
  path: "",
  busy: false,
  renames: 0,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>();
  const look = async (operation: Call["operation"], file: string, done: boolean) => {
    if (barrier.busy || barrier.steps.length === 0) {
      return;
    }
    const text = await actual.readFile(barrier.path, "utf8").catch(() => null);
    const index = barrier.steps.findIndex((step) =>
      step.when({ operation, file, done, text }),
    );
    const step = barrier.steps[index];

    if (step === undefined) {
      return;
    }
    barrier.steps.splice(index, 1);
    barrier.busy = true;
    try {
      await step.work();
    } finally {
      barrier.busy = false;
    }
  };
  const around =
    <A extends [unknown, ...Array<unknown>], R>(
      operation: Call["operation"],
      call: (...args: A) => Promise<R>,
    ) =>
    async (...args: A) => {
      const file = String(args[0]);

      if (operation === "rename" && !barrier.busy) {
        barrier.renames += 1;
      }
      await look(operation, file, false);
      const result = await call(...args);
      await look(operation, file, true);
      return result;
    };
  const open = around("open", actual.open);
  const rename = around("rename", actual.rename);
  const link = around("link", actual.link);
  const unlink = around("unlink", actual.unlink);
  const overrides = { open, rename, link, unlink };

  return { ...actual, ...overrides, default: { ...actual, ...overrides } };
});

let root: string;
const at = (name: string) => NodePath.join(root, name);

beforeEach(async () => {
  root = await NodeFs.realpath(
    await NodeFs.mkdtemp(NodePath.join(NodeOs.tmpdir(), "mori-save-")),
  );
  barrier.steps = [];
  barrier.path = at("a.py");
  barrier.renames = 0;
});

afterEach(async () => {
  await NodeFs.rm(root, { recursive: true, force: true });
});

/** Runs `work` at the first file operation of the save that `when` accepts. */
const when = (accept: (call: Call) => boolean, work: () => Promise<void>) => {
  barrier.steps.push({ when: accept, work });
};
/** Once the save opened its temporary file, before it checks the file at the path. */
const temporaryOpened = (call: Call) =>
  call.operation === "open" && call.done && call.file.endsWith(".tmp");
/** Before the save's first rename, which is where it starts to change the file. */
const beforeFirstRename = (call: Call) =>
  call.operation === "rename" && !call.done && barrier.renames === 1;
/** Before the save renames a second time. */
const beforeSecondRename = (call: Call) =>
  call.operation === "rename" && !call.done && barrier.renames === 2;
/** As soon as the save's text is at the path, before the save reads anything again. */
const onceInstalled = (call: Call) => call.done && call.text === "host";
/** Before the save's first link. */
const beforeFirstLink = (call: Call) => call.operation === "link" && !call.done;

const contents = () => NodeFs.readFile(at("a.py"), "utf8");
const peerWrites = (text: string) => () => NodeFs.writeFile(at("a.py"), text);
/** Another editor saves by renaming its own file over the path. */
const editorRenames = (text: string) => async () => {
  await NodeFs.writeFile(at(".editor-swap"), text);
  await NodeFs.rename(at(".editor-swap"), at("a.py"));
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

  it("answers a conflict and keeps their write when it lands just before the rename", async () => {
    const base = await readBase();
    when(beforeFirstRename, peerWrites("peer"));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await versions()).toEqual(["peer"]);
  });

  it("keeps the file's identity when it puts back their write, so bookmarks still find it", async () => {
    const base = await readBase();
    when(beforeFirstRename, peerWrites("peer"));

    await Files.save(root, "a.py", "host", base, undefined);

    expect(await identityAt()).toEqual(base.file);
  });

  it("keeps their newest write when it lands in the saved file before the save checks again", async () => {
    const base = await readBase();
    when(beforeFirstRename, peerWrites("peer"));
    when(onceInstalled, peerWrites("latest"));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await contents()).toBe("latest");
    expect(await versions()).toEqual(["latest", "peer"]);
  });

  it("keeps their newest write when it lands in the saved file while the save puts theirs back", async () => {
    const base = await readBase();
    when(beforeFirstRename, peerWrites("peer"));
    when(beforeSecondRename, peerWrites("latest"));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await contents()).toBe("latest");
    expect(await versions()).toEqual(["latest", "peer"]);
  });

  it("keeps their newest write when it lands through the descriptor they opened before the save", async () => {
    const base = await readBase();
    let held: NodeFs.FileHandle | undefined;
    when(beforeFirstRename, async () => {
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

  it("keeps their file when the save finds the path taken as it puts their write back", async () => {
    const base = await readBase();
    when(beforeFirstRename, peerWrites("peer"));
    when(
      (call) => call.operation === "rename" && call.done && barrier.renames === 2,
      peerWrites("latest"),
    );

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await contents()).toBe("latest");
    expect(await versions()).toEqual(["latest", "peer"]);
  });

  it("overwrites only the version it read when the user chose to overwrite", async () => {
    const base = await readBase();
    await NodeFs.writeFile(at("a.py"), "theirs");
    when(beforeFirstRename, peerWrites("peer"));

    const result = await Files.save(root, "a.py", "host", base, "overwrite");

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
  it("answers a conflict and keeps their file when it lands just before the rename", async () => {
    const base = await readBase();
    when(beforeFirstRename, editorRenames("editor"));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await versions()).toEqual(["editor"]);
  });

  it("answers a conflict and keeps their file when it lands as the save installs its own", async () => {
    const base = await readBase();
    when(beforeFirstLink, editorRenames("editor"));

    const result = await Files.save(root, "a.py", "host", base, undefined);

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await versions()).toEqual(["editor"]);
  });
});

describe("a save of a file that is gone", () => {
  it("creates the file again when the user chose to overwrite", async () => {
    const base = await readBase();
    await NodeFs.rm(at("a.py"));

    const result = await Files.save(root, "a.py", "host", base, "overwrite");

    expect(result).toMatchObject({ kind: "saved" });
    expect(await versions()).toEqual(["host"]);
  });

  it("answers a conflict when another program creates the file first", async () => {
    const base = await readBase();
    await NodeFs.rm(at("a.py"));
    when(temporaryOpened, peerWrites("peer"));

    const result = await Files.save(root, "a.py", "host", base, "overwrite");

    expect(result).toMatchObject({ kind: "conflict", gone: false });
    expect(await versions()).toEqual(["peer"]);
  });
});

describe("a SQL sidecar replaced while another program writes it", () => {
  it("keeps their newest write and answers that the file changed", async () => {
    await NodeFs.writeFile(at("a.py"), "base");
    when(beforeFirstRename, peerWrites("peer"));
    when(onceInstalled, peerWrites("latest"));

    expect(await Files.replaceAt(at("a.py"), "host", "base")).toBeNull();
    expect(await contents()).toBe("latest");
    expect(await versions()).toEqual(["latest", "peer"]);
  });
});
