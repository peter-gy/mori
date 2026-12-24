/** Encodes DuckDB vectors as JSON cells while retaining native precision. @module */
import * as DuckDB from "@duckdb/node-api";
import { jsonCell } from "@mori/relations";
import * as Text from "@mori/relations/Text";
import { Schema } from "effect";

const isList = Schema.is(Schema.instanceOf(DuckDB.DuckDBListValue));
const isArray = Schema.is(Schema.instanceOf(DuckDB.DuckDBArrayValue));
const isStruct = Schema.is(Schema.instanceOf(DuckDB.DuckDBStructValue));
const isMap = Schema.is(Schema.instanceOf(DuckDB.DuckDBMapValue));
const isUnion = Schema.is(Schema.instanceOf(DuckDB.DuckDBUnionValue));
const isVariant = Schema.is(Schema.instanceOf(DuckDB.DuckDBVariantValue));
const isDecimal = Schema.is(Schema.instanceOf(DuckDB.DuckDBDecimalValue));
const isBlob = Schema.is(Schema.instanceOf(DuckDB.DuckDBBlobValue));
const isInstant = Schema.is(Schema.instanceOf(DuckDB.DuckDBTimestampTZValue));
const isGeometry = Schema.is(Schema.instanceOf(DuckDB.DuckDBGeometryValue));

/**
 * A value with the digits and the instant that `Text` spells: a single-precision number as
 * its shortest double, and a time with a zone in UTC instead of the session's zone.
 */
export function plain(value: DuckDB.DuckDBValue, type: DuckDB.DuckDBType) {
  if (typeof value === "number" && type.typeId === DuckDB.DuckDBTypeId.FLOAT) {
    return Text.single(value);
  }
  return isInstant(value) ? Text.moment(value.micros, 1_000_000, true) : value;
}

const nested = (value: DuckDB.DuckDBValue, type: DuckDB.DuckDBType) =>
  jsonValue(value, type) ?? "null";

const array = (items: ReadonlyArray<string>) => "[" + items.join(",") + "]";

/** Reads the native value and logical type before rendering the JSON token. */
function jsonValue(value: DuckDB.DuckDBValue, type: DuckDB.DuckDBType): string | null {
  if (value === null) {
    return null;
  }
  if (type.alias === "JSON" && typeof value === "string") {
    const source = value.trim();
    const decoded: unknown = JSON.parse(source);
    return decoded === null ||
      (typeof decoded === "object" && Object.hasOwn(decoded, "$mori"))
      ? '{"$mori":"json","value":' + source + "}"
      : source;
  }
  if (
    (isList(value) || isArray(value)) &&
    (type.typeId === DuckDB.DuckDBTypeId.LIST ||
      type.typeId === DuckDB.DuckDBTypeId.ARRAY)
  ) {
    return array(value.items.map((item) => nested(item, type.valueType)));
  }
  if (isStruct(value) && type.typeId === DuckDB.DuckDBTypeId.STRUCT) {
    return (
      "{" +
      type.entryNames
        .map(
          (name, i) =>
            JSON.stringify(name) +
            ":" +
            nested(value.entries[name], type.entryTypes[i]),
        )
        .join(",") +
      "}"
    );
  }
  if (isMap(value) && type.typeId === DuckDB.DuckDBTypeId.MAP) {
    return array(
      value.entries.map(({ key, value }) =>
        array([nested(key, type.keyType), nested(value, type.valueType)]),
      ),
    );
  }
  if (isUnion(value) && type.typeId === DuckDB.DuckDBTypeId.UNION) {
    const member = type.memberTags.indexOf(value.tag);
    return (
      '{"tag":' +
      JSON.stringify(value.tag) +
      ',"value":' +
      nested(value.value, type.memberTypes[member]) +
      "}"
    );
  }
  if (isVariant(value) && value.type) {
    return (
      '{"type":' +
      JSON.stringify(value.type.toString()) +
      ',"value":' +
      nested(value.value, value.type) +
      "}"
    );
  }
  if (isDecimal(value)) {
    return JSON.stringify({ $mori: "decimal", value: value.toString() });
  }
  if (isBlob(value) || isGeometry(value)) {
    return jsonCell(value.bytes);
  }
  const exact = plain(value, type);
  return jsonCell(typeof exact === "object" ? exact?.toString() : exact);
}

const isStructVector = Schema.is(Schema.instanceOf(DuckDB.DuckDBStructVector));
const isListVector = Schema.is(Schema.instanceOf(DuckDB.DuckDBListVector));

/** Read cells by ordinal so struct fields such as __proto__ remain data. */
export function jsonColumn(
  vector: DuckDB.DuckDBVector,
  type: DuckDB.DuckDBType,
): (row: number) => string | null {
  if (isStructVector(vector) && type.typeId === DuckDB.DuckDBTypeId.STRUCT) {
    const entries = type.entryNames.map((name, i) => ({
      name: JSON.stringify(name),
      read: jsonColumn(vector.entryVectorAt(i), type.entryTypes[i]),
    }));
    return (row) => {
      if (!vector.isItemValid(row)) {
        return null;
      }
      return (
        "{" +
        entries.map(({ name, read }) => name + ":" + (read(row) ?? "null")).join(",") +
        "}"
      );
    };
  }
  if (isListVector(vector) && type.typeId === DuckDB.DuckDBTypeId.LIST) {
    return (row) => {
      const items = vector.getItemVector(row);
      if (items === null) {
        return null;
      }
      const read = jsonColumn(items, type.valueType);
      return array(
        Array.from({ length: items.itemCount }, (_, i) => read(i) ?? "null"),
      );
    };
  }
  return (row) => jsonValue(vector.getItem(row), type);
}
