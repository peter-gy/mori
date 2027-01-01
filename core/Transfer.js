/**
 * How a composite host moves values between engines, and the JSON they carry.
 *
 * A composite host reads a value from the engine that holds it, as `mori.value.read` does,
 * and the engine serializes it with {@link encode}. The host hands each engine a
 * {@link Spool}, from which an import cell loads a staged value and decodes it with
 * {@link decode}. Every engine applies the same contract, so a value either crosses
 * exactly or is refused with the path that keeps it from crossing.
 *
 * The contract is a subset of JSON. Objects are plain, with string keys. Arrays have
 * no holes. Numbers are finite, and integers stay within ±(2⁵³ − 1), so every number
 * reads back as the same value in Python and JavaScript. A larger whole number of a
 * floating-point type crosses with an exponent, such as `1e+17`, which no engine reads
 * as an integer. Values nest at most 64 levels.
 *
 * @example
 * ```ts
 * import { Result } from "effect";
 * import * as Transfer from "@mori/core/Transfer";
 *
 * Transfer.encode({ customers: [1, 2] }, 1024); // Result.succeed('{"customers":[1,2]}')
 * Result.isFailure(Transfer.encode(new Map(), 1024)); // true
 * ```
 *
 * @module
 */
import { Predicate, Result, Schema } from "effect";
/** A value that could not cross, or a load the spool refused. */
export class TransferError extends Schema.TaggedError()("@mori/core/TransferError", {
    message: Schema.String,
}) {
}
/** How deeply values may nest. */
export const depth = 64;
/** The path as a refusal names it, such as `$.rows[0]`, built only when one is needed. */
function describePath(path) {
    if (path === null) {
        return "$";
    }
    const parent = describePath(path.parent);
    return typeof path.key === "number"
        ? `${parent}[${path.key}]`
        : /^[A-Za-z_$][\w$]*$/.test(path.key)
            ? `${parent}.${path.key}`
            : `${parent}[${JSON.stringify(path.key)}]`;
}
/** How many UTF-16 units of a string are escaped at a time. */
const slice = 4096;
/** Why a number cannot cross, or undefined when it can. */
function numberProblem(value) {
    if (typeof value === "bigint") {
        return Number.isSafeInteger(Number(value))
            ? undefined
            : "is an integer beyond ±(2⁵³ − 1), so convert it to a string";
    }
    return Number.isFinite(value)
        ? undefined
        : `is ${String(value)}, which JSON cannot hold`;
}
/** The JSON text of a finite double, whose exponent tells a large one from an integer. */
const numberText = (value) => Number.isInteger(value) && !Number.isSafeInteger(value)
    ? value.toExponential()
    : JSON.stringify(value);
/** Revives each JSON integer that a double may not hold exactly as a bigint. */
export const integers = (_, item, { source }) => typeof item === "number" &&
    !Number.isSafeInteger(item) &&
    source !== undefined &&
    /^-?\d+$/.test(source)
    ? BigInt(source)
    : item;
/** What a non-plain object is, so a refusal can say how to convert it. */
function kindOf(value) {
    if (Predicate.isMap(value)) {
        return "a Map, so convert it with Object.fromEntries";
    }
    if (Predicate.isSet(value)) {
        return "a Set, so convert it with Array.from";
    }
    if (Predicate.isDate(value)) {
        return "a Date, so convert it with toISOString()";
    }
    return "not a plain object, so copy its fields into one";
}
const describe = (error) => Predicate.isError(error) ? error.message : String(error);
/**
 * Serializes `value` under the contract, refusing it once the text passes `limit` bytes.
 *
 * The writer stops as soon as the UTF-8 text grows past the limit. It enumerates the
 * own keys of each object it reaches once, and reads a key's descriptor and value only
 * when it reaches that key, so a refusal reads nothing past the point that passed the
 * limit, and a long string is escaped a slice at a time. Beyond the limit's worth of
 * output, the work is that one enumeration per object reached, which a proxy's own
 * trap performs, as code of the cell that made the value. A JavaScript number is a
 * double, so a whole one of any size crosses, while a bigint crosses only within the safe
 * range. An object with an enumerable symbol key is refused, since
 * JSON would drop the field.
 */
export function encode(value, limit) {
    const parts = [];
    const ancestors = new Set();
    let bytes = 0;
    let refusal = "";
    const refuse = (message) => {
        refusal = message;
        return false;
    };
    const over = () => refuse(`The value is over the ${limit}-byte transfer limit`);
    const write = (text) => {
        bytes += Buffer.byteLength(text, "utf8");
        if (bytes > limit) {
            return over();
        }
        parts.push(text);
        return true;
    };
    /** Writes a string literal, escaping it a slice at a time. */
    const string = (text) => {
        // Every UTF-16 unit takes at least one byte, so a string longer than the room
        // left is refused before any of it is escaped.
        if (bytes + text.length + 2 > limit) {
            return over();
        }
        if (!write('"')) {
            return false;
        }
        for (let start = 0; start < text.length;) {
            let end = Math.min(start + slice, text.length);
            const last = text.charCodeAt(end - 1);
            // A surrogate pair stays in one slice, so it is written as the character it is.
            if (end < text.length && last >= 0xd8_00 && last <= 0xdb_ff) {
                end += 1;
            }
            if (!write(JSON.stringify(text.slice(start, end)).slice(1, -1))) {
                return false;
            }
            start = end;
        }
        return write('"');
    };
    const visit = (item, path, level) => {
        switch (typeof item) {
            case "string":
                return string(item);
            case "boolean":
                return write(item ? "true" : "false");
            case "number":
            case "bigint": {
                const problem = numberProblem(item);
                return problem === undefined
                    ? write(typeof item === "number" ? numberText(item) : String(item))
                    : refuse(`${describePath(path)} ${problem}`);
            }
            case "undefined":
            case "function":
            case "symbol":
                return refuse(`${describePath(path)} is ${typeof item}, which JSON cannot hold`);
            case "object":
                break;
        }
        if (item === null) {
            return write("null");
        }
        if (ancestors.has(item)) {
            return refuse(`${describePath(path)} refers to a value that contains it`);
        }
        if (level >= depth) {
            return refuse(`${describePath(path)} nests deeper than ${depth} levels`);
        }
        ancestors.add(item);
        let written;
        if (Array.isArray(item)) {
            written = write("[");
            for (let index = 0; written && index < item.length; index++) {
                written = !(index in item)
                    ? refuse(`${describePath(path)} has a hole at index ${index}`)
                    : (index === 0 || write(",")) &&
                        visit(item[index], { parent: path, key: index }, level + 1);
            }
            written &&= write("]");
        }
        else {
            const prototype = Object.getPrototypeOf(item);
            if (prototype !== Object.prototype && prototype !== null) {
                return refuse(`${describePath(path)} is ${kindOf(item)}`);
            }
            // One enumeration of the own keys, whose descriptors and values are read only
            // when the writer reaches each key, so a refusal stops before any later one.
            const keys = Reflect.ownKeys(item);
            let fields = 0;
            written = write("{");
            for (let index = 0; written && index < keys.length; index++) {
                const key = keys[index] ?? "";
                const descriptor = Object.getOwnPropertyDescriptor(item, key);
                if (descriptor?.enumerable !== true) {
                    continue;
                }
                if (typeof key === "symbol") {
                    written = refuse(`${describePath(path)} has the symbol key ${String(key)}, which JSON cannot hold`);
                    continue;
                }
                written =
                    (fields++ === 0 || write(",")) &&
                        string(key) &&
                        write(":") &&
                        visit("get" in descriptor ? descriptor.get?.call(item) : descriptor.value, { parent: path, key }, level + 1);
            }
            written &&= write("}");
        }
        ancestors.delete(item);
        return written;
    };
    try {
        return visit(value, null, 0)
            ? Result.succeed(parts.join(""))
            : Result.fail(refusal);
    }
    catch (error) {
        // A getter or a proxy trap can throw while the writer reads the value.
        return Result.fail(`The value could not be read: ${describe(error)}`);
    }
}
/** Parses JSON text under the contract, refusing what a producer could not have written. */
export function decode(text) {
    let value;
    try {
        // Such an integer has 16 digits or more, and other text needs no second look.
        value = /\d{16}/.test(text) ? JSON.parse(text, integers) : JSON.parse(text);
    }
    catch {
        return Result.fail("The bytes are not complete JSON");
    }
    const check = (item, path, level) => {
        if (typeof item === "number" || typeof item === "bigint") {
            const problem = numberProblem(item);
            return problem === undefined ? undefined : `${describePath(path)} ${problem}`;
        }
        if (item === null || typeof item !== "object") {
            return undefined;
        }
        if (level >= depth) {
            return `${describePath(path)} nests deeper than ${depth} levels`;
        }
        const children = Array.isArray(item)
            ? item.map((child, index) => [index, child])
            : Object.entries(item);
        for (const [key, child] of children) {
            const problem = check(child, { parent: path, key }, level + 1);
            if (problem !== undefined) {
                return problem;
            }
        }
        return undefined;
    };
    const problem = check(value, null, 0);
    return problem === undefined ? Result.succeed(value) : Result.fail(problem);
}
