import { describe, expect, it } from "@effect/vitest";
import * as Protocol from "../src/internal/protocol.ts";

/** Builds a raw worker reply frame `[u32 len][u8 op][payload]` for decoding tests. */
function makeFrame(opcode: number, chunks: ReadonlyArray<Buffer>): Buffer {
  const payload = Buffer.concat(chunks);
  const hdr = Buffer.alloc(5);

  hdr.writeUInt32LE(payload.byteLength, 0);
  hdr[4] = opcode;

  return Buffer.concat([hdr, payload]);
}

const u8 = (v: number) => Buffer.from([v & 0xff]);
const u32 = (v: number) => {
  const b = Buffer.alloc(4);

  b.writeUInt32LE(v >>> 0, 0);

  return b;
};
const f64 = (v: number) => {
  const b = Buffer.alloc(8);

  b.writeDoubleLE(v, 0);

  return b;
};
const str = (s: string) => {
  const data = Buffer.from(s, "utf8");

  return Buffer.concat([u32(data.byteLength), data]);
};

describe("Mojo worker binary protocol", () => {
  it("encodes commands with length prefix and opcode", () => {
    const load = Protocol.encodeLoadObj("u1", "/tmp/a.o");

    expect(load[4]).toBe(Protocol.Opcode.LoadObj);
    expect(load.readUInt32LE(0)).toBe(load.byteLength - 5);

    const run = Protocol.encodeRunCell(7, "sym_a", [1, 3]);

    expect(run[4]).toBe(Protocol.Opcode.RunCell);
    expect(run.readUInt32LE(5)).toBe(7);

    const forget = Protocol.encodeForgetSlots([2, 4]);

    expect(forget[4]).toBe(Protocol.Opcode.ForgetSlots);
    expect(forget.readUInt32LE(5)).toBe(2);

    const input = Protocol.encodeSetInput(5, new Uint8Array([10, 20]));

    expect(input[4]).toBe(Protocol.Opcode.SetInput);
    expect(input.readUInt32LE(5)).toBe(5);
    expect(input.readUInt32LE(9)).toBe(2);

    expect(Protocol.encodeQuit().byteLength).toBe(5);
    expect(Protocol.encodeStats().byteLength).toBe(5);
  });

  it("decodes chunked and coalesced reply frames across arbitrary boundaries", () => {
    const ready = makeFrame(Protocol.Opcode.Ready, [u32(1234), f64(9.5)]);
    const load = makeFrame(Protocol.Opcode.LoadObj, [u8(1), f64(0.42), str("")]);
    const run = makeFrame(Protocol.Opcode.RunCell, [
      u8(0),
      f64(1.25),
      str(""),
      u32(1),
      u32(0),
      str("Int"),
      str("42"),
      u8(2),
      str("raw"),
    ]);
    const stats = makeFrame(Protocol.Opcode.Stats, [u32(1234), u32(3), u32(2)]);
    const stream = Buffer.concat([ready, load, run, stats]);

    const decoder = new Protocol.FrameDecoder();
    const out: Array<Protocol.WorkerReply> = [];

    // Feed 3 bytes at a time to exercise partial headers and partial payloads.
    for (let i = 0; i < stream.byteLength; i += 3) {
      out.push(...decoder.push(stream.subarray(i, Math.min(i + 3, stream.byteLength))));
    }

    expect(out).toEqual([
      { kind: "ready", pid: 1234, initMs: 9.5 },
      { kind: "load", ok: true, loadMs: 0.42, error: "" },
      {
        kind: "run",
        status: "succeeded",
        runMs: 1.25,
        error: "",
        slots: [{ slot: 0, typeName: "Int", preview: "42" }],
        resultKind: 2,
        resultBytes: new Uint8Array(Buffer.from("raw")),
      },
      { kind: "stats", pid: 1234, loadedUnits: 3, liveSlots: 2 },
    ]);
  });

  it("rejects unknown opcodes, truncated payloads, and trailing bytes", () => {
    expect(() => Protocol.decodeReply(0x99, Buffer.alloc(0))).toThrow(
      /Unknown worker opcode/,
    );
    expect(() => Protocol.decodeReply(Protocol.Opcode.Ready, Buffer.alloc(4))).toThrow(
      /Truncated worker frame/,
    );
    expect(() =>
      Protocol.decodeReply(Protocol.Opcode.Quit, Buffer.from([1, 2])),
    ).toThrow(/Trailing 1 bytes/);
  });

  it("splits stream marks cleanly even across chunk boundaries", () => {
    const texts: Array<string> = [];
    const marks: Array<readonly [string, number]> = [];
    const split = Protocol.splitter(
      "mori-end-abc:",
      (t) => texts.push(t),
      (phase, id) => marks.push([phase, id]),
    );

    split.write("del 1\nmori-end-");
    split.write("abc:start:4\nhello ");
    split.write("worldmori-");
    split.write("end-abc:end:4\ntrailing");
    split.end();

    expect(texts.join("")).toBe("del 1\nhello worldtrailing");
    expect(marks).toEqual([
      ["start", 4],
      ["end", 4],
    ]);
  });
});
