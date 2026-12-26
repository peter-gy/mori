/**
 * The part of WASI preview 1 that the compiler and compiled notebooks use, on files that
 * live in memory.
 *
 * Node.js and Bun each bring a WASI of their own, which reads the disk and differs in
 * details. Here a program sees exactly the files it is given, and nothing of the machine
 * but its clock and its random numbers.
 *
 * @module
 */
import * as NodeCrypto from "node:crypto";
import { Data } from "effect";

/** A program ended itself, as `exit` does. */
export class Exit extends Data.TaggedError("Exit")<{ readonly code: number }> {
  override readonly message = `The program called exit(${this.code})`;
}

/** The errors of WASI that this module answers, by their numbers. */
const errno = {
  success: 0,
  badf: 8,
  inval: 28,
  noent: 44,
  nosys: 52,
  spipe: 70,
} as const;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

interface File {
  readonly path: string;
  bytes: Uint8Array;
  size: number;
  at: number;
}

export interface Options {
  readonly args: ReadonlyArray<string>;
  /** The files the program sees, by absolute path. What it writes ends up here. */
  readonly files: Map<string, Uint8Array>;
  /** Takes what the program writes to standard output (1) and standard error (2). */
  readonly write: (stream: 1 | 2, bytes: Uint8Array) => void;
  /** Hears that the program asks for something that differs from run to run. */
  readonly varies?: (what: "clock" | "random numbers" | "files") => void;
}

/** Builds the functions a module imports from `wasi_snapshot_preview1`, for a program whose memory `memory` gives, once it has one. */
export function make(options: Options, memory: () => WebAssembly.Memory) {
  const { args, files, write, varies = () => {} } = options;
  const open = new Map<number, File>();
  let next = 4;

  const view = () => new DataView(memory().buffer);
  const bytes = (at: number, size: number) =>
    new Uint8Array(memory().buffer, at >>> 0, size >>> 0);
  const text = (at: number, size: number) => decoder.decode(bytes(at, size).slice());
  const pathOf = (at: number, size: number) => "/" + text(at, size).replace(/^\/+/, "");
  const number = (at: number, value: number) => {
    view().setUint32(at >>> 0, value, true);

    return errno.success;
  };
  const wide = (at: number, value: bigint) => {
    view().setBigUint64(at >>> 0, value, true);

    return errno.success;
  };
  /** The pieces of memory an I/O call names. */
  const pieces = (at: number, count: number) =>
    Array.from({ length: count }, (_, index) => {
      const memory = view();
      const entry = (at >>> 0) + 8 * index;

      return bytes(memory.getUint32(entry, true), memory.getUint32(entry + 4, true));
    });
  const resize = (file: File, size: number) => {
    if (size > file.bytes.length) {
      const grown = new Uint8Array(Math.max(size, file.bytes.length * 2, 4096));

      grown.set(file.bytes.subarray(0, file.size));
      file.bytes = grown;
    }
    file.size = size;
  };
  const put = (file: File, from: number, at: number, count: number) => {
    let end = from;

    for (const piece of pieces(at, count)) {
      if (end + piece.length > file.size) {
        resize(file, end + piece.length);
      }
      file.bytes.set(piece, end);
      end += piece.length;
    }

    return end - from;
  };
  const get = (file: File, from: number, at: number, count: number) => {
    let end = from;

    for (const piece of pieces(at, count)) {
      const part = file.bytes.subarray(end, Math.min(end + piece.length, file.size));

      piece.set(part);
      end += part.length;
    }

    return end - from;
  };
  const stat = (at: number, type: number, size: number) => {
    bytes(at, 64).fill(0);
    view().setUint8((at >>> 0) + 16, type);
    wide(at + 24, 1n);

    return wide(at + 32, BigInt(size));
  };
  const strings = encoder.encode(args.map((arg) => arg + "\0").join(""));

  return {
    args_sizes_get: (count: number, size: number) => {
      number(count, args.length);

      return number(size, strings.length);
    },
    args_get: (pointers: number, at: number) => {
      let start = at;

      for (const [index, arg] of args.entries()) {
        number(pointers + 4 * index, start);
        start += encoder.encode(arg).length + 1;
      }
      bytes(at, strings.length).set(strings);

      return errno.success;
    },
    environ_sizes_get: (count: number, size: number) => {
      number(count, 0);

      return number(size, 0);
    },
    environ_get: () => errno.success,
    clock_res_get: (_clock: number, at: number) => wide(at, 1000n),
    clock_time_get: (clock: number, _precision: bigint, at: number) => {
      varies("clock");

      return wide(
        at,
        clock === 0
          ? BigInt(Date.now()) * 1_000_000n
          : BigInt(Math.round(performance.now() * 1_000_000)),
      );
    },
    random_get: (at: number, size: number) => {
      varies("random numbers");
      bytes(at, size).set(NodeCrypto.randomBytes(size >>> 0));

      return errno.success;
    },
    sched_yield: () => errno.success,
    proc_exit: (code: number) => {
      throw new Exit({ code });
    },
    // One directory, `/`, holds every file.
    fd_prestat_get: (fd: number, at: number) => {
      if (fd !== 3) {
        return errno.badf;
      }
      number(at, 0);

      return number(at + 4, 1);
    },
    fd_prestat_dir_name: (_fd: number, at: number) => {
      bytes(at, 1)[0] = 0x2f;

      return errno.success;
    },
    fd_fdstat_get: (fd: number, at: number) => {
      if (fd > 3 && !open.has(fd)) {
        return errno.badf;
      }
      bytes(at, 24).fill(0);
      view().setUint8(at >>> 0, fd === 3 ? 3 : fd < 3 ? 2 : 4);
      wide(at + 8, 0xff_ff_ff_ff_ff_ff_ff_ffn);

      return wide(at + 16, 0xff_ff_ff_ff_ff_ff_ff_ffn);
    },
    fd_filestat_get: (fd: number, at: number) => {
      const file = open.get(fd);

      return fd > 3 && file === undefined
        ? errno.badf
        : stat(at, fd === 3 ? 3 : fd < 3 ? 2 : 4, file?.size ?? 0);
    },
    fd_filestat_set_size: (fd: number, size: bigint) => {
      const file = open.get(fd);

      if (file === undefined) {
        return errno.badf;
      }
      resize(file, Number(size));

      return errno.success;
    },
    fd_write: (fd: number, at: number, count: number, written: number) => {
      if (fd === 1 || fd === 2) {
        const parts = pieces(at, count);

        for (const part of parts) {
          write(fd, part.slice());
        }

        return number(
          written,
          parts.reduce((total, part) => total + part.length, 0),
        );
      }
      const file = open.get(fd);

      if (file === undefined) {
        return errno.badf;
      }
      const size = put(file, file.at, at, count);

      file.at += size;

      return number(written, size);
    },
    fd_pwrite: (
      fd: number,
      at: number,
      count: number,
      from: bigint,
      written: number,
    ) => {
      const file = open.get(fd);

      return file === undefined
        ? errno.badf
        : number(written, put(file, Number(from), at, count));
    },
    // Nobody types into a cell, so standard input is at its end.
    fd_read: (fd: number, at: number, count: number, read: number) => {
      if (fd === 0) {
        return number(read, 0);
      }
      const file = open.get(fd);

      if (file === undefined) {
        return errno.badf;
      }
      const size = get(file, file.at, at, count);

      file.at += size;

      return number(read, size);
    },
    fd_pread: (fd: number, at: number, count: number, from: bigint, read: number) => {
      const file = open.get(fd);

      return file === undefined
        ? errno.badf
        : number(read, get(file, Number(from), at, count));
    },
    fd_seek: (fd: number, offset: bigint, whence: number, at: number) => {
      const file = open.get(fd);

      if (file === undefined) {
        return fd < 3 ? errno.spipe : errno.badf;
      }
      const base = whence === 0 ? 0 : whence === 1 ? file.at : file.size;

      if (base + Number(offset) < 0) {
        return errno.inval;
      }
      file.at = base + Number(offset);

      return wide(at, BigInt(file.at));
    },
    fd_close: (fd: number) => {
      const file = open.get(fd);

      if (file === undefined) {
        return errno.badf;
      }
      files.set(file.path, file.bytes.subarray(0, file.size));
      open.delete(fd);

      return errno.success;
    },
    path_open: (
      _fd: number,
      _lookup: number,
      at: number,
      size: number,
      how: number,
      _rights: bigint,
      _inherited: bigint,
      _flags: number,
      opened: number,
    ) => {
      const path = pathOf(at, size);
      const found = files.get(path);

      if (found === undefined && (how & 1) === 0) {
        return errno.noent;
      }
      const kept =
        (how & 8) === 0 && found !== undefined ? found.slice() : new Uint8Array();

      open.set(next, { path, bytes: kept, size: kept.length, at: 0 });

      return number(opened, next++);
    },
    path_filestat_get: (
      _fd: number,
      _lookup: number,
      at: number,
      size: number,
      into: number,
    ) => {
      const path = pathOf(at, size);
      const found = files.get(path);

      return path === "/"
        ? stat(into, 3, 0)
        : found === undefined
          ? errno.noent
          : stat(into, 4, found.length);
    },
    path_unlink_file: (_fd: number, at: number, size: number) =>
      files.delete(pathOf(at, size)) ? errno.success : errno.noent,
    path_rename: (
      _fd: number,
      at: number,
      size: number,
      _to: number,
      toAt: number,
      toSize: number,
    ) => {
      const path = pathOf(at, size);
      const found = files.get(path);

      if (found === undefined) {
        return errno.noent;
      }
      files.set(pathOf(toAt, toSize), found);
      files.delete(path);

      return errno.success;
    },
  };
}

/** The imports `module` asks for, where a function this module lacks answers `ENOSYS`. */
export function link(
  module: WebAssembly.Module,
  provided: Readonly<Record<string, Readonly<Record<string, WebAssembly.ImportValue>>>>,
): WebAssembly.Imports {
  const linked: Record<string, Record<string, WebAssembly.ImportValue>> = {};

  for (const { module: from, name } of WebAssembly.Module.imports(module)) {
    (linked[from] ??= {})[name] = provided[from]?.[name] ?? (() => errno.nosys);
  }

  return linked;
}
