/**
 * Brings the text a runtime's executions print to its host in few console entries.
 *
 * Consecutive writes to one stream of one execution form one entry, which leaves
 * {@link interval} milliseconds after its first write or once it holds {@link batch}
 * bytes. An execution keeps {@link limit} bytes of text in at most {@link maxEntries}
 * entries. Its {@link Budget} counts both, and what it prints past either bound is
 * dropped where it is printed. The host applies the same bounds to every backend.
 *
 * A worker thread writes with {@link writer} into memory it shares with the host, which
 * reads it with {@link reader}. The host reads on its own clock, so text arrives while
 * the worker runs a loop or a long library call, and after the worker was terminated.
 * The worker waits for the host when that memory is full, which bounds what is under
 * way. An engine whose process prints to a pipe merges what it reads with
 * {@link merge}.
 *
 * @example
 * ```ts
 * import * as Console from "@mori/core/Console";
 *
 * // In the worker.
 * const write = Console.writer(shared, () => port.postMessage({ kind: "console" }));
 * write({ executionId, budget: new Console.Budget() }, "stdout", "hello\n");
 *
 * // In the host, which drains before it handles a message of another kind.
 * const reader = Console.reader(shared, (executionId, stream, text) => {}, () => {});
 * ```
 *
 * @module
 */
import { Schema } from "effect";
/** The bytes of console text one execution keeps. */
export const limit = 1024 * 1024;
/**
 * The console entries one execution keeps.
 *
 * An entry costs its host far more than a short text, so a loop that writes to both
 * streams in turn reaches this bound long before {@link limit}.
 */
export const maxEntries = 10_000;
/** The bytes of text after which an entry is sent. */
export const batch = 16 * 1024;
/** How long an entry gathers writes, in milliseconds. */
export const interval = 10;
const encoder = new TextEncoder();
/** The start of `text` of `length` UTF-16 units, or one more to keep a pair whole. */
const start = (text, length) => text.slice(0, /[\uD800-\uDBFF]/.test(text.charAt(length - 1)) ? length + 1 : length);
/** Counts the console text one execution sent and the entries it started. */
export class Budget {
    #sent = 0;
    #entries = 0;
    /**
     * The part of `text` to send, where `starts` says whether it begins another entry.
     *
     * The text that passes {@link limit} still leaves, cut close to it, and so does the
     * entry that passes {@link maxEntries}, so the host learns that there was more. Later
     * text answers empty.
     */
    take(text, starts) {
        if (text === "" || this.#sent > limit || this.#entries > maxEntries) {
            return "";
        }
        const room = limit - this.#sent + 1;
        const part = text.length > room ? start(text, room) : text;
        this.#sent += Buffer.byteLength(part);
        this.#entries += starts ? 1 : 0;
        return part;
    }
}
/** Joins consecutive writes to one stream of one execution into entries for `report`. */
export function merge(report) {
    const entries = join(report);
    return {
        flush: entries.flush,
        write: ({ executionId, budget }, stream, text) => {
            entries.write(executionId, stream, budget.take(text, entries.starts(executionId, stream)));
        },
    };
}
/** Joins text that a budget let through. */
function join(report) {
    let pending = null;
    let timer;
    const flush = () => {
        const entry = pending;
        clearTimeout(timer);
        pending = null;
        if (entry !== null) {
            report(entry.executionId, entry.stream, entry.text);
        }
    };
    /** Whether text from this source begins another entry. */
    const starts = (executionId, stream) => pending?.executionId !== executionId || pending.stream !== stream;
    const write = (executionId, stream, text) => {
        if (text === "") {
            return;
        }
        if (pending === null || starts(executionId, stream)) {
            flush();
            pending = { executionId, stream, text: "" };
            timer = setTimeout(flush, interval);
        }
        pending.text += text;
        if (pending.text.length >= batch) {
            flush();
        }
    };
    return { flush, starts, write };
}
// The shared memory holds three counters, then a ring of frames. A frame is a 32-bit
// little-endian header, whose lowest bit marks a frame that names the source of the
// text frames after it and whose other bits hold the payload's length, then the
// payload. `written` and `read` count bytes and wrap as 32-bit integers.
const written = 0;
const read = 1;
/** Whether the host was told about text it has not read yet. */
const signaled = 2;
const counters = 3 * Int32Array.BYTES_PER_ELEMENT;
const headerBytes = 4;
const capacity = 64 * 1024;
/** UTF-16 units per text frame. Each takes at most three bytes, so a frame fits. */
const frameUnits = 4096;
/** Allocates the memory a worker's {@link writer} and its host's {@link reader} share. */
export const allocate = () => new SharedArrayBuffer(counters + capacity);
const views = (shared) => ({
    state: new Int32Array(shared, 0, 3),
    ring: new Uint8Array(shared, counters, capacity),
});
/** Where a frame's text comes from. */
const Source = Schema.fromJsonString(Schema.Struct({
    executionId: Schema.String,
    stream: Schema.Literals(["stdout", "stderr"]),
}));
const encodeSource = Schema.encodeSync(Source);
const decodeSource = Schema.decodeUnknownSync(Source);
/**
 * Writes a worker's console text into `shared`, calling `signal` when the host has text
 * to read.
 *
 * It waits while the memory is full, so call it from a worker thread alone.
 */
export function writer(shared, signal) {
    const { state, ring } = views(shared);
    let source = null;
    const copy = (bytes, position) => {
        const at = position & (capacity - 1);
        const first = Math.min(bytes.length, capacity - at);
        ring.set(bytes.subarray(0, first), at);
        ring.set(bytes.subarray(first), 0);
    };
    const put = (payload, names) => {
        const position = Atomics.load(state, written);
        const size = headerBytes + payload.length;
        const header = new Uint8Array(headerBytes);
        for (;;) {
            const seen = Atomics.load(state, read);
            if (capacity - ((position - seen) | 0) >= size) {
                break;
            }
            signal();
            Atomics.wait(state, read, seen, 10 * interval);
        }
        new DataView(header.buffer).setUint32(0, payload.length * 2 + (names ? 1 : 0), true);
        copy(header, position);
        copy(payload, position + headerBytes);
        Atomics.store(state, written, (position + size) | 0);
        if (Atomics.exchange(state, signaled, 1) === 0) {
            signal();
        }
    };
    return ({ executionId, budget }, stream, text) => {
        const starts = source?.executionId !== executionId || source.stream !== stream;
        let rest = budget.take(text, starts);
        if (rest === "") {
            return;
        }
        if (starts) {
            source = { executionId, stream };
            put(encoder.encode(encodeSource(source)), true);
        }
        while (rest !== "") {
            const part = start(rest, frameUnits);
            put(encoder.encode(part), false);
            rest = rest.slice(part.length);
        }
    };
}
/**
 * Reads what a worker's {@link writer} put into `shared` as entries for `report`.
 *
 * `broken` is told once when the memory holds something no writer writes, and the reader
 * reports nothing more.
 */
export function reader(shared, report, broken) {
    const { state, ring } = views(shared);
    const entries = join(report);
    const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
    let source = null;
    let timer;
    let closed = false;
    const take = (position, length) => {
        const at = position & (capacity - 1);
        const bytes = new Uint8Array(length);
        const first = Math.min(length, capacity - at);
        bytes.set(ring.subarray(at, at + first));
        bytes.set(ring.subarray(0, length - first), first);
        return bytes;
    };
    const consume = () => {
        // Cleared before the text is read, so text written meanwhile signals again.
        Atomics.store(state, signaled, 0);
        const end = Atomics.load(state, written);
        let position = Atomics.load(state, read);
        while (position !== end) {
            const header = new DataView(take(position, headerBytes).buffer).getUint32(0, true);
            const length = header >>> 1;
            if (headerBytes + length > ((end - position) | 0)) {
                throw new RangeError("The worker's console memory holds a broken frame");
            }
            const text = decoder.decode(take(position + headerBytes, length));
            if ((header & 1) === 1) {
                source = decodeSource(text);
            }
            else if (source !== null) {
                entries.write(source.executionId, source.stream, text);
            }
            position = (position + headerBytes + length) | 0;
        }
        Atomics.store(state, read, end);
        Atomics.notify(state, read);
    };
    const drain = () => {
        clearTimeout(timer);
        timer = undefined;
        if (closed) {
            return;
        }
        try {
            consume();
        }
        catch (error) {
            closed = true;
            broken(error instanceof Error ? error.message : String(error));
        }
        entries.flush();
    };
    return {
        drain,
        signal: () => {
            if (timer === undefined) {
                timer = setTimeout(drain, interval);
            }
            else {
                drain();
            }
        },
    };
}
