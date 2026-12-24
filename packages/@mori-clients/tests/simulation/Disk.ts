/**
 * The file system of a simulation: real files under one root, whose calls wait until the
 * simulation lets each go.
 *
 * A test replaces `node:fs/promises` with {@link module} and `node:timers/promises` with
 * {@link timers}. While a {@link Disk} is
 * mounted, each call that can race another program under its root joins {@link Disk.calls},
 * and the simulation releases it, fails it, or lets the process that made it die. Calls
 * elsewhere, and all of them while none is mounted, go straight through.
 *
 * @module
 */
import * as NodeFs from "node:fs";
import type * as NodeFsPromises from "node:fs/promises";
import { promises as NodeTimers } from "node:timers";

const real = NodeFs.promises;

/** A call that waits to reach the file system. */
export interface Call {
  /** The call and the file it names, such as `write a.mock`. */
  readonly label: string;
  /** Runs the call for real. */
  readonly release: () => void;
  /** Answers with `error` instead of running the call. */
  readonly fail: (error: Error) => void;
}

const failure = (code: string, message: string) =>
  Object.assign(new Error(`${code}: ${message}`), { code });

const noSpace = () => failure("ENOSPC", "no space left on device");

const gone = () => failure("ESIMGONE", "the process that made this call has ended");

/** The files under one root, and the calls that wait to reach them. */
export class Disk {
  readonly root: string;
  /** The calls that wait, oldest first. */
  calls: Array<Call> = [];
  /** How many released calls have not answered yet. */
  running = 0;
  /** How many calls it ran that may have changed a file. */
  done = 0;
  /** How many files are open. */
  open = 0;
  /** Whether the next write finds the disk full. */
  full = false;
  /** Whether the process that makes the calls is dead, so none of them happens. */
  dead = false;
  #idle: (() => void) | null = null;

  constructor(root: string) {
    this.root = root;
  }

  /** Ends the calling process: no call that waits, and none it still makes, happens. */
  die(): void {
    this.dead = true;
    for (const call of this.calls.splice(0)) {
      call.fail(gone());
    }
  }

  /** Runs `work` at once and counts it until it answers. */
  async pass<A>(work: () => Promise<A>): Promise<A> {
    if (this.dead) {
      throw gone();
    }
    return this.run(work);
  }

  /** Runs `work` whether or not the process lives, as the system closes its files. */
  async run<A>(work: () => Promise<A>): Promise<A> {
    this.running += 1;
    try {
      return await work();
    } finally {
      this.running -= 1;
      if (this.running === 0) {
        this.#idle?.();
      }
    }
  }

  /** Waits until every call it runs has answered. */
  async answered(): Promise<void> {
    if (this.running > 0) {
      await new Promise<void>((resolve) => {
        this.#idle = resolve;
      });
    }
  }

  /** Runs `work` once the simulation releases it. A full disk fails one that writes. */
  hold<A>(name: string, path: string, writes: boolean, work: () => Promise<A>) {
    if (this.dead) {
      return Promise.reject(gone());
    }
    return new Promise<A>((resolve, reject) => {
      const take = () => {
        this.calls = this.calls.filter((other) => other !== call);
      };
      const call: Call = {
        label: `${name} ${path === this.root ? "." : shortened(path)}`,
        release: () => {
          take();
          if (writes && this.full) {
            this.full = false;
            reject(noSpace());
            return;
          }
          this.done += 1;
          void this.run(work).then(resolve, reject);
        },
        fail: (error) => {
          take();
          reject(error);
        },
      };
      this.calls.push(call);
    });
  }
}

/** The file a path names, with the random part of a private name left out. */
const shortened = (path: string) =>
  path.slice(path.lastIndexOf("/") + 1).replace(/[0-9a-f]{16}/, "*");

let current: Disk | null = null;

/** Holds the calls under the root of `disk`, or none with null. */
export const mount = (disk: Disk | null): void => {
  current = disk;
};

/** The disk that holds calls on `path`, if one does. */
const diskOf = (path: string) =>
  current !== null && path.startsWith(current.root) ? current : null;

/** Whether a call on this file races nothing the simulation does, like a guide's poll. */
const quiet = (path: string) => path.endsWith("/AGENTS.md");

/** The part of a file handle the host uses, whose reads and writes wait in turn. */
const handleOn = (disk: Disk, path: string, handle: NodeFsPromises.FileHandle) => {
  disk.open += 1;

  return {
    fd: handle.fd,
    stat: (options: NodeFs.StatOptions) => disk.pass(() => handle.stat(options)),
    chmod: (mode: number) => disk.pass(() => handle.chmod(mode)),
    truncate: (length: number) => disk.pass(() => handle.truncate(length)),
    readFile: (encoding: BufferEncoding) => disk.pass(() => handle.readFile(encoding)),
    read: (buffer: Buffer, offset?: number, length?: number, position?: number) => {
      const work = () => handle.read(buffer, offset, length, position);

      return quiet(path) ? disk.pass(work) : disk.hold("read", path, false, work);
    },
    write: (buffer: Buffer, offset: number, length: number, position: number) =>
      disk.hold("write", path, true, () =>
        handle.write(buffer, offset, length, position),
      ),
    // A simulated process dies and the machine never does, so nothing needs the disk's
    // own cache written out. The call still waits, and a full disk fails it here too.
    sync: () => disk.hold("sync", path, true, () => Promise.resolve()),
    close: () => {
      disk.open -= 1;

      return disk.run(() => handle.close());
    },
  };
};

/** Runs a call on `path` once the simulation releases it, or at once elsewhere. */
const held = <A>(name: string, path: string, work: () => Promise<A>): Promise<A> => {
  const disk = diskOf(path);

  if (disk === null) {
    return work();
  }
  return quiet(path) ? disk.pass(work) : disk.hold(name, path, false, work);
};

/** Runs a call on `path` at once, unless the process that makes it is dead. */
const passed = <A>(path: string, work: () => Promise<A>): Promise<A> =>
  diskOf(path)?.pass(work) ?? work();

const { O_CREAT } = NodeFs.constants;

/**
 * Stands in for `node:timers/promises`, which the host's file calls wait on. While a disk
 * is mounted, such a wait ends when the simulation says so, like any call.
 */
export const timers = {
  setTimeout: (ms: number) =>
    current === null
      ? NodeTimers.setTimeout(ms)
      : current.hold("wait", String(ms), false, () => Promise.resolve()),
};

/** Stands in for `node:fs/promises`. */
export const module = {
  ...real,
  constants: NodeFs.constants,
  lstat: (path: string, options?: NodeFs.StatOptions) =>
    held("lstat", path, () => real.lstat(path, options)),
  stat: (path: string, options?: NodeFs.StatOptions) =>
    held("stat", path, () => real.stat(path, options)),
  readdir: (path: string, options: { readonly withFileTypes: true }) =>
    held("readdir", path, () => real.readdir(path, options)),
  unlink: (path: string) => held("unlink", path, () => real.unlink(path)),
  rm: (path: string, options?: NodeFs.RmOptions) =>
    held("rm", path, () => real.rm(path, options)),
  realpath: (path: string) => passed(path, () => real.realpath(path)),
  readFile: (path: string, encoding: BufferEncoding) =>
    passed(path, () => real.readFile(path, encoding)),
  writeFile: (path: string, text: string, options?: NodeFs.WriteFileOptions) =>
    passed(path, () => real.writeFile(path, text, options)),
  mkdir: (path: string, options?: NodeFs.MakeDirectoryOptions) =>
    passed(path, () => real.mkdir(path, options)),
  open: (path: string, flags: number | string, mode?: number) => {
    const disk = diskOf(path);

    if (disk === null) {
      return real.open(path, flags, mode);
    }
    const work = async () => handleOn(disk, path, await real.open(path, flags, mode));
    const creates = typeof flags === "number" && (flags & O_CREAT) !== 0;

    return quiet(path) ? disk.pass(work) : disk.hold("open", path, creates, work);
  },
};
