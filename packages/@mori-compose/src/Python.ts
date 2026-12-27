/**
 * The generated Python a composite writes and runs: the import cells of its Python
 * projections, and the code that writes out a value somebody reads.
 *
 * An import is standard-library code whose first line names it, `# mori.load("x")`, so
 * marimo analyzes and runs it as an ordinary cell and the composite recognizes it by that
 * line. Names that start with `_` stay private to a marimo cell, so it defines only its
 * name.
 *
 * Stock marimo has no operation that reads a value, so {@link exporting} is code that a
 * scratch run executes. It streams the value as JSON through `_mori_json`, the checker of
 * the JSON contract `@mori/core/Transfer` defines, into the file the spool made for it, and
 * fails where the room of that file ends. An import opens the installed blob
 * without following a link, requires a regular file the user owns whose bytes match
 * the digest, and decodes it. A table arrives as an Arrow IPC stream, which the import
 * reads with pyarrow and turns into a list of dicts under `records-v2`: dates and
 * timestamps become ISO strings, timestamps in UTC, and a decimal, an integer beyond
 * ±(2⁵³ − 1), or a duplicate column name is refused with the cast that fixes it.
 *
 * Handles, names, and paths enter the code as JSON string literals, which are Python
 * string literals too, and names pass {@link forms}' `accepts` first.
 *
 * @module
 */
import type * as Engines from "./internal/engines.ts";
import type * as Spool from "./Spool.ts";

/** Python's reserved words, which no binding can take. */
const keywords = new Set([
  "False",
  "None",
  "True",
  "and",
  "as",
  "assert",
  "async",
  "await",
  "break",
  "class",
  "continue",
  "def",
  "del",
  "elif",
  "else",
  "except",
  "finally",
  "for",
  "from",
  "global",
  "if",
  "import",
  "in",
  "is",
  "lambda",
  "nonlocal",
  "not",
  "or",
  "pass",
  "raise",
  "return",
  "try",
  "while",
  "with",
  "yield",
]);

const literal = (value: string) => JSON.stringify(value);

const handlePattern = /^sha256-([0-9a-f]{64})\.(json|arrow)$/;

/** Where the imports of a child find blobs. */
export interface Files {
  /** The installed blob a digest names. */
  readonly path: (digest: string) => string;
  /** The most bytes one value may take. */
  readonly limit: number;
}

/** The checker of the JSON contract, as private helpers. */
const checker = `def _mori_json(value, path, depth=0):
    if depth > 64:
        raise ValueError(f"{path} nests more than 64 levels deep; a cycle cannot cross engines")
    if value is None or isinstance(value, (bool, str)):
        return value
    if isinstance(value, int):
        if abs(value) > 9007199254740991:
            raise ValueError(f"{path} is outside ±(2**53 - 1); convert it with float() or str()")
        return value
    if isinstance(value, float):
        if not _math.isfinite(value):
            raise ValueError(f"{path} is {value}, which JSON cannot carry; use None or a finite number")
        return value
    if isinstance(value, list):
        return [_mori_json(item, f"{path}[{index}]", depth + 1) for index, item in enumerate(value)]
    if isinstance(value, tuple):
        raise ValueError(f"{path} is a tuple; convert it with list() so it reads back as it was")
    if isinstance(value, dict):
        checked = {}
        for key, item in value.items():
            if not isinstance(key, str):
                raise ValueError(f"{path} has a {type(key).__name__} key {key!r}; use str keys")
            checked[key] = _mori_json(item, f"{path}[{key!r}]", depth + 1)
        return checked
    raise ValueError(f"{path} is a {type(value).__name__}, which JSON cannot carry; convert it to a dict, list, str, number, bool, or None")`;

/** The code that writes the value of `name` into `file`. */
export const exporting = (name: string, file: Spool.Export) =>
  `# mori reads ${name}
import json as _json
import math as _math
import os as _os


${checker}


def _export(value, name, path, room, full):
    encoder = _json.JSONEncoder(allow_nan=False, separators=(",", ":"))
    with _os.fdopen(_os.open(path, _os.O_WRONLY | _os.O_NOFOLLOW), "wb") as out:
        for chunk in encoder.iterencode(_mori_json(value, name)):
            data = chunk.encode()
            room -= len(data)
            if room < 0:
                raise ValueError(full)
            out.write(data)


_export(${name}, ${literal(name)}, ${literal(file.path)}, ${file.room}, ${literal(file.full(name))})
`;

/** Reads an installed blob without following a link and checks it against its digest. */
const reader = `def _read(path, digest, handle):
    with _os.fdopen(_os.open(path, _os.O_RDONLY | _os.O_NOFOLLOW), "rb") as blob:
        info = _os.fstat(blob.fileno())
        if not _stat.S_ISREG(info.st_mode) or info.st_uid != _os.getuid():
            raise RuntimeError(f"{handle} is not a regular file this user owns")
        data = blob.read()
    if _hashlib.sha256(data).hexdigest() != digest:
        raise RuntimeError(f"The bytes of {handle} do not match its digest")
    return data`;

/** Turns an Arrow table into records under `records-v2`. */
const records = `def _records(batches, name, byte_limit, row_limit=100_000):
    columns = batches.schema.names
    if len(set(columns)) != len(columns):
        raise ValueError(f"{name} has duplicate column names; alias them apart")

    remaining = byte_limit
    def charge(size, path):
        nonlocal remaining
        remaining -= size
        if remaining < 0:
            raise ValueError(f"{path} exceeds the {byte_limit}-byte records limit")

    def json_size(value):
        return len(_json.dumps(value, ensure_ascii=False).encode("utf-8"))

    def convert(scalar, path):
        if not scalar.is_valid:
            charge(4, path)
            return None
        if isinstance(scalar, (_pyarrow.ListScalar, _pyarrow.LargeListScalar, _pyarrow.FixedSizeListScalar)):
            charge(2 + max(0, len(scalar.values) - 1), path)
            return [convert(item, path) for item in scalar.values]
        if isinstance(scalar, _pyarrow.DictionaryScalar):
            return convert(scalar.value, path)
        if isinstance(scalar, _pyarrow.StructScalar):
            return record(scalar.items(), path)
        if isinstance(scalar, (_pyarrow.StringScalar, _pyarrow.LargeStringScalar)) and scalar.as_buffer().size > remaining:
            raise ValueError(f"{path} exceeds the {byte_limit}-byte records limit")
        kind = scalar.type
        if not any(check(kind) for check in (
            _pyarrow.types.is_string, _pyarrow.types.is_large_string, _pyarrow.types.is_boolean,
            _pyarrow.types.is_integer, _pyarrow.types.is_floating, _pyarrow.types.is_date,
            _pyarrow.types.is_timestamp,
        )):
            raise ValueError(f"{path} has Arrow type {kind}, which records-v2 refuses; cast it with ::DOUBLE or ::VARCHAR")
        value = scalar.as_py()
        if isinstance(value, int) and abs(value) > 9007199254740991:
            raise ValueError(f"{path} is outside ±(2**53 - 1); cast it with ::DOUBLE or ::VARCHAR")
        if isinstance(value, float) and not _math.isfinite(value):
            raise ValueError(f"{path} is {value}, which records-v2 refuses")
        if isinstance(value, _datetime.datetime):
            instant = value.tzinfo is not None
            moment = value.astimezone(_datetime.timezone.utc) if instant else value
            fraction = moment.strftime(".%f").rstrip("0").rstrip(".")
            value = moment.strftime("%Y-%m-%dT%H:%M:%S" if instant else "%Y-%m-%d %H:%M:%S").zfill(19) + fraction + ("Z" if instant else "")
        elif isinstance(value, _datetime.date):
            value = value.isoformat()
        charge(json_size(value), path)
        return value

    def record(fields, path):
        result = {}
        charge(2, path)
        for column, scalar in fields:
            field = f"{path}[{column!r}]"
            charge(json_size(column) + 1 + bool(result), field)
            result[column] = convert(scalar, field)
        return result

    rows = []
    charge(2, name)
    for batch in batches:
        if len(rows) + batch.num_rows > row_limit:
            raise ValueError(f"{name} exceeds the {row_limit}-row records limit")
        arrays = batch.columns
        for index in range(batch.num_rows):
            charge(int(bool(rows)), name)
            fields = ((column, array[index]) for column, array in zip(columns, arrays))
            rows.append(record(fields, name))
    return rows`;

/** An import of `name` from the installed blob `digest` names. */
function loadCode(name: string, digest: string, encoding: string, files: Files) {
  const handle = `sha256-${digest}.${encoding}`;
  const args = `${literal(files.path(digest))}, ${literal(digest)}, ${literal(handle)}`;

  if (encoding === "arrow") {
    return `# mori.load(${literal(name)})
import datetime as _datetime
import json as _json
import hashlib as _hashlib
import math as _math
import os as _os
import stat as _stat

import pyarrow as _pyarrow


${reader}


${records}


${name} = _records(_pyarrow.ipc.open_stream(_read(${args})), ${literal(name)}, ${files.limit})
`;
  }

  return `# mori.load(${literal(name)})
import hashlib as _hashlib
import json as _json
import os as _os
import stat as _stat


${reader}


def _refuse(constant):
    raise ValueError(f"{constant} is not transferable JSON")


${name} = _json.loads(_read(${args}).decode("utf-8"), parse_constant=_refuse)
`;
}

/** An import that fails with `message` if it ever runs, and still defines its name. */
const failing = (name: string, message: string) =>
  `# mori.load(${literal(name)})\nraise RuntimeError(${literal(message)})\n${name} = None\n`;

const unstaged = (name: string) =>
  failing(name, `mori has not transferred \`${name}\` to \`python\``);

/** The forms without a spool, which analysis projections use. */
export const forms: Engines.Forms = {
  accepts: (name) => /^[A-Za-z][A-Za-z0-9_]*$/.test(name) && !keywords.has(name),
  load: (name, handle) =>
    handle === null
      ? unstaged(name)
      : failing(
          name,
          "spool-unavailable: this Python engine was given no spool, so it moves no values",
        ),
  isForm: (body) => body.startsWith("# mori.load("),
  declares: () => [],
};

/** The forms of one child, whose imports read the blobs `files` places. */
export const bound = (files: Files): Pick<Engines.Forms, "load"> => ({
  load: (name, handle) => {
    const matched = handle === null ? null : handlePattern.exec(handle);
    const digest = matched?.[1];
    const encoding = matched?.[2];

    return digest === undefined || encoding === undefined
      ? unstaged(name)
      : loadCode(name, digest, encoding, files);
  },
});
