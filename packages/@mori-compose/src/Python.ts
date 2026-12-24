/**
 * The generated Python of the import and export cells a composite writes into its
 * Python projections.
 *
 * Each form is standard-library code whose first line names it, `# mori.load("x")` or
 * `# mori.export("x")`, so marimo analyzes and runs it as an ordinary cell and the
 * composite recognizes it by that line. Names that start with `_` stay private to a
 * marimo cell, so an export defines nothing and an import defines only its name.
 *
 * An export streams the value as JSON through `_mori_json`, the checker of the JSON
 * contract `@mori/core/Transfer` defines, into a fresh `.part` file of the child's
 * incoming directory with an exclusive, no-follow create. It hashes the bytes as it
 * writes them, stops at the transfer limit or at the end of the room the spool reserved
 * in `room.json` for the attempt, whichever comes first, leaves what it did not write
 * there for the next export, and shows the receipt as `application/json` media through
 * `_mime_`. An import opens the installed blob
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

/** Where the forms of one child read and write blobs. */
export interface Files {
  /** The directory the child's exports write their `.part` files into. */
  readonly incoming: string;
  /** The installed blob a digest names. */
  readonly path: (digest: string) => string;
  /** The most bytes one value may take. */
  readonly limit: number;
}

/** The checker of the JSON contract, as private helpers of the cell. */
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

/** An export of `name` that writes into `files`. */
function exportCode(name: string, files: Files) {
  return `# mori.export(${literal(name)})
import hashlib as _hashlib
import json as _json
import math as _math
import os as _os
import secrets as _secrets


${checker}


class _Receipt:
    def __init__(self, receipt):
        self._receipt = receipt

    def _mime_(self):
        return ("application/json", _json.dumps(self._receipt))


def _room(incoming):
    try:
        with _os.fdopen(_os.open(_os.path.join(incoming, "room.json"), _os.O_RDONLY | _os.O_NOFOLLOW), "rb") as held:
            return _json.loads(held.read())
    except (OSError, ValueError):
        return {"bytes": 0, "budget": None}


def _export(value, name, incoming, limit):
    room = _room(incoming)
    file = _secrets.token_hex(16) + ".part"
    flags = _os.O_WRONLY | _os.O_CREAT | _os.O_EXCL | _os.O_NOFOLLOW
    digest = _hashlib.sha256()
    written = 0
    encoder = _json.JSONEncoder(allow_nan=False, separators=(",", ":"))
    try:
        with _os.fdopen(_os.open(_os.path.join(incoming, file), flags, 0o600), "wb") as out:
            for chunk in encoder.iterencode(_mori_json(value, name)):
                data = chunk.encode()
                if written + len(data) > limit:
                    raise ValueError(f"{name} is over the {limit}-byte transfer limit")
                if written + len(data) > room["bytes"]:
                    raise ValueError(f"The spool's {room['budget']}-byte budget has room for {room['bytes']} more bytes, and {name} takes more")
                digest.update(data)
                out.write(data)
                written += len(data)
    finally:
        # A partial file stays until the attempt settles, so its bytes stay out of the room.
        if written > 0:
            with _os.fdopen(_os.open(_os.path.join(incoming, "room.json"), _os.O_WRONLY | _os.O_TRUNC | _os.O_NOFOLLOW), "w") as held:
                held.write(_json.dumps({**room, "bytes": room["bytes"] - written}))
    return _Receipt({"mori": "receipt", "version": 1, "name": name, "encoding": "json", "file": file, "bytes": written, "sha256": digest.hexdigest()})


_export(${name}, ${literal(name)}, ${literal(files.incoming)}, ${files.limit})
`;
}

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

/** A form that fails with `message` if it ever runs, and still defines what it names. */
function failing(form: "load" | "export", name: string, message: string) {
  const line = `# mori.${form}(${literal(name)})\nraise RuntimeError(${literal(message)})\n`;

  return form === "load" ? `${line}${name} = None\n` : line;
}

const noSpool =
  "spool-unavailable: this Python engine was given no spool, so it moves no values";

/** The forms without a spool, which analysis projections use. */
export const forms: Engines.Forms = {
  accepts: (name) => /^[A-Za-z][A-Za-z0-9_]*$/.test(name) && !keywords.has(name),
  load: (name, handle) =>
    handle === null
      ? failing("load", name, `mori has not transferred \`${name}\` to \`python\``)
      : failing("load", name, noSpool),
  export: (name) => failing("export", name, noSpool),
  isForm: (body) => /^# mori\.(?:load|export)\("/.test(body),
  declares: () => false,
};

/** The forms of one child, which read and write the blobs `files` places. */
export const bound = (files: Files): Pick<Engines.Forms, "load" | "export"> => ({
  load: (name, handle) => {
    const matched = handle === null ? null : handlePattern.exec(handle);
    const digest = matched?.[1];
    const encoding = matched?.[2];

    return digest === undefined || encoding === undefined
      ? forms.load(name, null)
      : loadCode(name, digest, encoding, files);
  },
  export: (name) => exportCode(name, files),
});
