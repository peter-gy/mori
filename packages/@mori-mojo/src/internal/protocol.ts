/**
 * Binary framing and Effect schemas for the Mojo worker control channel.
 *
 * Each frame on descriptors 3 and 4 starts with a 4-byte little-endian payload length and
 * a 1-byte opcode. Replies are unpacked into plain records and decoded with Effect Schema so
 * a corrupted or truncated frame fails cleanly instead of producing undefined values.
 *
 * @module
 */
import { Schema } from "effect";

/** Wire opcodes shared with `mojo/worker.mojo`. */
export const Opcode = {
  Ready: 0x01,
  LoadObj: 0x02,
  RunCell: 0x03,
  ForgetSlots: 0x04,
  SetInput: 0x05,
  Quit: 0x06,
  Stats: 0x07,
} as const;

const SlotMetaSchema = Schema.Struct({
  slot: Schema.Int,
  typeName: Schema.String,
  preview: Schema.String,
});

export type SlotMeta = typeof SlotMetaSchema.Type;

const ReadyReplySchema = Schema.Struct({
  kind: Schema.Literal("ready"),
  pid: Schema.Int,
  initMs: Schema.Number,
});

const LoadReplySchema = Schema.Struct({
  kind: Schema.Literal("load"),
  ok: Schema.Boolean,
  loadMs: Schema.Number,
  error: Schema.String,
});

const RunReplySchema = Schema.Struct({
  kind: Schema.Literal("run"),
  status: Schema.Literals(["succeeded", "failed"]),
  runMs: Schema.Number,
  error: Schema.String,
  slots: Schema.Array(SlotMetaSchema),
  resultKind: Schema.Int,
  resultBytes: Schema.Uint8Array,
});

const OkReplySchema = Schema.Struct({
  kind: Schema.Literals(["forget", "setInput", "quit"]),
  ok: Schema.Boolean,
});

const StatsReplySchema = Schema.Struct({
  kind: Schema.Literal("stats"),
  pid: Schema.Int,
  loadedUnits: Schema.Int,
  liveSlots: Schema.Int,
});

const WorkerReplySchema = Schema.Union([
  ReadyReplySchema,
  LoadReplySchema,
  RunReplySchema,
  OkReplySchema,
  StatsReplySchema,
]);

export type WorkerReply = typeof WorkerReplySchema.Type;

const decodeReplySchema = Schema.decodeUnknownSync(WorkerReplySchema);

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Builds one length-prefixed binary payload. */
class Writer {
  private readonly chunks: Array<Uint8Array> = [];
  private length = 0;

  u32(value: number): void {
    const buf = Buffer.allocUnsafe(4);

    buf.writeUInt32LE(value >>> 0, 0);
    this.chunks.push(buf);
    this.length += 4;
  }

  bytes(data: Uint8Array): void {
    this.u32(data.byteLength);
    if (data.byteLength > 0) {
      this.chunks.push(data);
      this.length += data.byteLength;
    }
  }

  str(value: string): void {
    this.bytes(textEncoder.encode(value));
  }

  finish(opcode: number): Buffer {
    const header = Buffer.allocUnsafe(5);

    header.writeUInt32LE(this.length, 0);
    header[4] = opcode & 0xff;

    return Buffer.concat([header, ...this.chunks], 5 + this.length);
  }
}

/** Reads fields sequentially from one frame payload, failing on truncation. */
class Reader {
  private offset = 0;
  private readonly data: Buffer;

  constructor(data: Buffer) {
    this.data = data;
  }

  private ensure(need: number): void {
    if (this.offset + need > this.data.byteLength) {
      throw new Error(
        `Truncated worker frame: needed ${String(need)} bytes at ${String(this.offset)} of ${String(this.data.byteLength)}`,
      );
    }
  }

  u8(): number {
    this.ensure(1);
    const v = this.data.readUInt8(this.offset);

    this.offset += 1;

    return v;
  }

  u32(): number {
    this.ensure(4);
    const v = this.data.readUInt32LE(this.offset);

    this.offset += 4;

    return v;
  }

  f64(): number {
    this.ensure(8);
    const v = this.data.readDoubleLE(this.offset);

    this.offset += 8;

    return v;
  }

  bytes(): Uint8Array {
    const len = this.u32();

    this.ensure(len);
    const out = new Uint8Array(len);

    out.set(this.data.subarray(this.offset, this.offset + len));
    this.offset += len;

    return out;
  }

  str(): string {
    return textDecoder.decode(this.bytes());
  }

  eof(): void {
    if (this.offset !== this.data.byteLength) {
      throw new Error(
        `Trailing ${String(this.data.byteLength - this.offset)} bytes in worker frame`,
      );
    }
  }
}

export function encodeLoadObj(unitKey: string, objPath: string): Buffer {
  const w = new Writer();

  w.str(unitKey);
  w.str(objPath);

  return w.finish(Opcode.LoadObj);
}

export function encodeRunCell(
  reqId: number,
  symbol: string,
  retireSlots: ReadonlyArray<number>,
): Buffer {
  const w = new Writer();

  w.u32(reqId);
  w.str(symbol);
  w.u32(retireSlots.length);
  for (const slot of retireSlots) {
    w.u32(slot);
  }

  return w.finish(Opcode.RunCell);
}

export function encodeForgetSlots(slots: ReadonlyArray<number>): Buffer {
  const w = new Writer();

  w.u32(slots.length);
  for (const slot of slots) {
    w.u32(slot);
  }

  return w.finish(Opcode.ForgetSlots);
}

export function encodeSetInput(slot: number, data: Uint8Array): Buffer {
  const w = new Writer();

  w.u32(slot);
  w.bytes(data);

  return w.finish(Opcode.SetInput);
}

export function encodeQuit(): Buffer {
  return new Writer().finish(Opcode.Quit);
}

export function encodeStats(): Buffer {
  return new Writer().finish(Opcode.Stats);
}

/** Decodes one raw frame body and validates its shape with Effect Schema. */
export function decodeReply(opcode: number, payload: Buffer): WorkerReply {
  const r = new Reader(payload);

  switch (opcode) {
    case Opcode.Ready: {
      const pid = r.u32();
      const initMs = r.f64();

      r.eof();

      return decodeReplySchema({ kind: "ready", pid, initMs });
    }
    case Opcode.LoadObj: {
      const ok = r.u8() !== 0;
      const loadMs = r.f64();
      const error = r.str();

      r.eof();

      return decodeReplySchema({ kind: "load", ok, loadMs, error });
    }
    case Opcode.RunCell: {
      const statusByte = r.u8();
      const runMs = r.f64();
      const error = r.str();
      const count = r.u32();
      const slots: Array<SlotMeta> = [];

      for (let i = 0; i < count; i++) {
        slots.push({ slot: r.u32(), typeName: r.str(), preview: r.str() });
      }
      const resultKind = r.u8();
      const resultBytes = r.bytes();

      r.eof();

      return decodeReplySchema({
        kind: "run",
        status: statusByte === 0 ? "succeeded" : "failed",
        runMs,
        error,
        slots,
        resultKind,
        resultBytes,
      });
    }
    case Opcode.ForgetSlots: {
      const ok = r.u8() !== 0;

      r.eof();

      return decodeReplySchema({ kind: "forget", ok });
    }
    case Opcode.SetInput: {
      const ok = r.u8() !== 0;

      r.eof();

      return decodeReplySchema({ kind: "setInput", ok });
    }
    case Opcode.Quit: {
      const ok = r.u8() !== 0;

      r.eof();

      return decodeReplySchema({ kind: "quit", ok });
    }
    case Opcode.Stats: {
      const pid = r.u32();
      const loadedUnits = r.u32();
      const liveSlots = r.u32();

      r.eof();

      return decodeReplySchema({ kind: "stats", pid, loadedUnits, liveSlots });
    }
    default:
      throw new Error(`Unknown worker opcode: 0x${opcode.toString(16)}`);
  }
}

/** Incremental parser that reassembles framed binary replies across arbitrary stream chunks. */
export class FrameDecoder {
  /** Chunks of the frame that is arriving, which join once it is whole. */
  private chunks: Array<Buffer> = [];
  private length = 0;
  /** How many bytes the next step needs, a header or a whole frame. */
  private needed = 5;

  push(chunk: Buffer): Array<WorkerReply> {
    const replies: Array<WorkerReply> = [];

    this.chunks.push(chunk);
    this.length += chunk.byteLength;
    while (this.length >= this.needed) {
      const [first] = this.chunks;
      const bytes =
        first !== undefined && this.chunks.length === 1
          ? first
          : Buffer.concat(this.chunks, this.length);
      const total = 5 + bytes.readUInt32LE(0);
      const whole = bytes.byteLength >= total;
      const rest = whole ? bytes.subarray(total) : bytes;

      if (whole) {
        replies.push(decodeReply(bytes.readUInt8(4), bytes.subarray(5, total)));
      }
      this.chunks = [rest];
      this.length = rest.byteLength;
      this.needed = whole ? 5 : total;
    }

    return replies;
  }
}

/**
 * Splits a text stream at worker end-of-phase marks (`mark + "start:<id>\n"` or
 * `mark + "end:<id>\n"`), forwarding text in between as it arrives.
 */
export function splitter(
  mark: string,
  text: (chunk: string) => void,
  marked: (phase: "start" | "end", id: number) => void,
) {
  let held = "";

  const pass = (length: number) => {
    if (length > 0) {
      text(held.slice(0, length));
    }
    held = held.slice(length);
  };

  return {
    write: (chunk: string) => {
      held += chunk;

      for (let at = held.indexOf(mark); at !== -1; at = held.indexOf(mark)) {
        pass(at);
        const end = held.indexOf("\n");

        if (end === -1) {
          return;
        }
        const tag = held.slice(mark.length, end);

        if (tag.startsWith("start:")) {
          marked("start", Number(tag.slice(6)));
        } else if (tag.startsWith("end:")) {
          marked("end", Number(tag.slice(4)));
        }
        held = held.slice(end + 1);
      }
      let partial = Math.min(held.length, mark.length - 1);

      while (partial > 0 && !mark.startsWith(held.slice(-partial))) {
        partial--;
      }
      pass(held.length - partial);
    },
    end: () => pass(held.startsWith(mark) ? 0 : held.length),
  };
}
