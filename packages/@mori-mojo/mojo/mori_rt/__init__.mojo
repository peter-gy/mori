"""Runtime helpers shared between the Mojo ORC worker and compiled cells."""

from std.benchmark import keep
from std.builtin._enum import __TupleLike
from std.builtin.rebind import downcast
from std.builtin.variadics import TypeList
from std.ffi import _Global, external_call
from std.math import floor
from std.memory import MaybeUninit, OwnedPointer, Pointer
from std.os import abort
from std.python import PythonObject
from std.reflection import reflect

comptime SetSlotFn = def(Int, Int, Int, Int, Int, Int, Int, Int, Int) thin abi(
    .c
) -> None
comptime GetSlotFn = def(Int, Int, Int) thin abi(.c) -> Int
comptime SetErrorFn = def(Int, Int, Int) thin abi(.c) -> None
comptime SetResultFn = def(Int, Int, Int, Int) thin abi(.c) -> None
comptime GetInputPtrFn = def(Int, Int) thin abi(.c) -> Int
comptime GetInputLenFn = def(Int, Int) thin abi(.c) -> Int
comptime FmtI64Fn = def(Int, Int, Int) thin abi(.c) -> Int
comptime FmtF64Fn = def(Float64, Int, Int) thin abi(.c) -> Int
comptime DtorFn = def(Int) thin abi(.c) -> None
comptime CellFn = def(Int) thin abi(.c) -> Int


struct MoriHostCtx(Movable):
    """C-ABI callback table passed by address from the worker into each cell."""

    var set_slot: SetSlotFn
    var get_slot: GetSlotFn
    var set_error: SetErrorFn
    var set_result: SetResultFn
    var get_input_ptr: GetInputPtrFn
    var get_input_len: GetInputLenFn
    var fmt_i64: FmtI64Fn
    var fmt_f64: FmtF64Fn
    var state_ptr: Int

    def __init__(
        out self,
        set_slot: SetSlotFn,
        get_slot: GetSlotFn,
        set_error: SetErrorFn,
        set_result: SetResultFn,
        get_input_ptr: GetInputPtrFn,
        get_input_len: GetInputLenFn,
        fmt_i64: FmtI64Fn,
        fmt_f64: FmtF64Fn,
        state_ptr: Int,
    ):
        self.set_slot = set_slot
        self.get_slot = get_slot
        self.set_error = set_error
        self.set_result = set_result
        self.get_input_ptr = get_input_ptr
        self.get_input_len = get_input_len
        self.fmt_i64 = fmt_i64
        self.fmt_f64 = fmt_f64
        self.state_ptr = state_ptr


def _mori_dtor[T: Deinitable](addr: Int) abi(.c):
    var p = Pointer[T, MutUnsafeUntrackedOrigin](unsafe_from_address=addr)
    _ = OwnedPointer[T](unsafe_from_raw_pointer=p)


struct MoriAnchor(Movable):
    """Move-only origin anchor dropped before `mori_store` so borrowed views and iterators fail to compile."""

    var _tag: Int

    def __init__(out self):
        self._tag = 0

    def __deinit__(deinit self):
        pass


def mori_drop_anchor(var anchor: MoriAnchor):
    """Consumes a cell's origin anchor so Mojo's borrow checker rejects escaping views or iterators."""
    pass


def _truncate_utf8(ref s: String, max_bytes: Int) -> String:
    """Truncates a UTF-8 string without splitting a multibyte codepoint."""
    if s.byte_length() <= max_bytes:
        return s.copy()
    var b = s.as_bytes()
    var cut = max_bytes
    while cut > 0 and (Int(b[cut]) & 0xC0) == 0x80:
        cut -= 1
    return String(s[byte=:cut]) + "..."


def _is_scalar_num[T: AnyType]() -> Bool:
    comptime if not reflect[T].is_struct():
        return False
    else:
        comptime if reflect[T].base_name() != "SIMD":
            return False
        else:
            return String(reflect[T].name()).endswith(", 1]")


def _is_float_num[T: AnyType]() -> Bool:
    comptime if not _is_scalar_num[T]():
        return False
    else:
        return String(reflect[T].name()).find("DType.float") != None


def _is_opaque_stdlib[T: AnyType]() -> Bool:
    comptime if not reflect[T].is_struct():
        return True
    else:
        comptime base = reflect[T].base_name()
        return (
            base == "SIMD"
            or base == "List"
            or base == "Array"
            or base == "Dict"
            or base == "Set"
            or base == "Optional"
            or base == "Variant"
            or base == "Tuple"
            or base == "Error"
            or base == "PythonObject"
            or base == "Pointer"
            or base == "OwnedPointer"
            or base == "ArcPointer"
            or base == "Span"
            or base == "StringSpan"
            or base == "StringLiteral"
        )


def _is_function[T: AnyType]() -> Bool:
    """Whether T has no fields to reflect on, as the type of a function."""
    comptime if not reflect[T].is_struct():
        return True
    else:
        return reflect[T].base_name() == "__MLIRType"


def _is_std[T: AnyType]() -> Bool:
    return String(reflect[T].name()).startswith("std.")


comptime _Element[T: AnyType] = downcast[T, Iterable].IteratorType[
    origin_of()
].Element

# `Dict` iterates its keys, and only the iterator that owns it names the type of its values.
comptime _DictValue[T: AnyType] = reflect[
    downcast[
        reflect[downcast[T, IterableOwned].IteratorOwnedType].Field["_inner"].T,
        Iterator,
    ].Element
].Field["value"].T

# T itself, unless it hashes its keys with a hasher of its own.
comptime _DefaultDict[T: AnyType] = Dict[
    downcast[_Element[T], KeyElement & Copyable],
    downcast[_DictValue[T], Copyable],
]

comptime _TupleTypes[T: AnyType] = TypeList[
    Trait=AnyType, downcast[T, __TupleLike].__element_types
]()


def _type_name[T: AnyType]() -> String:
    """Names T with the types in its tuples, which `reflect` prints as `<unprintable>`."""
    comptime if not reflect[T].is_struct():
        return String("function")
    else:
        comptime base = reflect[T].base_name()
        comptime full = reflect[T].name()
        comptime if base == "__MLIRType":
            return String("function")
        elif base == "Tuple":
            var out = String("Tuple[")
            comptime for i in range(_TupleTypes[T].length):
                comptime if i > 0:
                    out += ", "
                out += _type_name[_TupleTypes[T][i]]()
            return out + "]"
        elif String(full).find("<unprintable>") == None:
            return String(full)
        elif base == "Dict":
            return (
                "Dict["
                + _type_name[_Element[T]]()
                + ", "
                + _type_name[_DictValue[T]]()
                + "]"
            )
        elif (
            base == "List"
            or base == "Array"
            or base == "Set"
            or base == "Optional"
        ) and conforms_to(T, Iterable):
            return String(full).replace(
                String(reflect[_Element[T]].name()), _type_name[_Element[T]]()
            )
        else:
            return String(full)


def _is_json_type[T: AnyType]() -> Bool:
    """Decides at compile time whether T can be serialized to JSON without instantiation errors."""
    comptime if not reflect[T].is_struct():
        return False
    else:
        comptime tname = reflect[T].name()
        comptime base = reflect[T].base_name()
        comptime if _is_scalar_num[T]():
            return True
        elif (
            tname == "Bool"
            or tname == "String"
            or base == "StringSpan"
            or base == "StringLiteral"
        ):
            return True
        elif base == "Optional":
            return _is_json_type[_Element[T]]()
        elif base == "Dict":
            comptime if _Element[T] == String:
                return _is_json_type[_DictValue[T]]()
            else:
                return False
        elif base == "List" or base == "Array":
            comptime if conforms_to(T, Copyable) and conforms_to(T, Iterable):
                comptime IT = downcast[T, Iterable]
                comptime Elem = IT.IteratorType[origin_of()].Element
                return _is_json_type[Elem]()
            else:
                return False
        elif _is_opaque_stdlib[T]():
            return False
        else:
            comptime count = reflect[T].field_count()
            comptime if count == 0:
                return False
            else:
                comptime for i in range(count):
                    comptime if not _is_json_type[reflect[T].FieldAt[i].T]():
                        return False
                return True


def mori_preview[T: AnyType](ctx_addr: Int, ref val: T) -> String:
    """Formats a short preview for any Mojo value without failing instantiation on opaque fields."""
    comptime if _is_function[T]():
        return String("<function>")
    else:
        var ctx = Pointer[MoriHostCtx, ImmUnsafeUntrackedOrigin](
            unsafe_from_address=ctx_addr
        )
        comptime tname = reflect[T].name()
        comptime base = reflect[T].base_name()
        comptime if tname == "SIMD[DType.int, 1]":
            var buf = Array[Byte, 32](fill=0)
            var n = ctx[].fmt_i64(rebind[Int](val), Int(buf.unsafe_ptr()), 32)
            return String(
                unsafe_from_utf8=Span[Byte](unsafe_ptr=buf.unsafe_ptr(), length=n)
            )
        elif tname == "SIMD[DType.float64, 1]":
            var buf = Array[Byte, 48](fill=0)
            var n = ctx[].fmt_f64(rebind[Float64](val), Int(buf.unsafe_ptr()), 48)
            return String(
                unsafe_from_utf8=Span[Byte](unsafe_ptr=buf.unsafe_ptr(), length=n)
            )
        elif tname == "Bool":
            return String("True") if rebind[Bool](val) else String("False")
        elif tname == "String":
            return _truncate_utf8(rebind[String](val), 200)
        elif base == "Tuple" and not conforms_to(T, Writable):
            ref items = rebind[downcast[T, __TupleLike]](val)
            var out = String("(")
            comptime for i in range(_TupleTypes[T].length):
                comptime if i > 0:
                    out += ", "
                out += mori_preview(ctx_addr, items[i])
            return _truncate_utf8(out + ")", 200)
        elif (
            base == "Optional"
            and not conforms_to(T, Writable)
            and conforms_to(T, Copyable)
        ):
            ref held = rebind[Optional[downcast[_Element[T], Copyable]]](val)
            return mori_preview(ctx_addr, held.value()) if held else String("None")
        elif (
            base == "Dict"
            and not conforms_to(T, Writable)
            and conforms_to(T, Copyable)
            and T == _DefaultDict[T]
        ):
            var out = String("{")
            var n = 0
            for entry in rebind[_DefaultDict[T]](val).items():
                if n > 0:
                    out += ", "
                if n >= 8:
                    out += "..."
                    break
                out += mori_preview(ctx_addr, entry.key)
                out += ": "
                out += mori_preview(ctx_addr, entry.value)
                n += 1
            return _truncate_utf8(out + "}", 200)
        elif (
            (
                base == "List"
                or base == "Array"
                or (_is_std[T]() and not conforms_to(T, Writable))
            )
            and conforms_to(T, Copyable)
            and conforms_to(T, Iterable)
        ):
            # A list can write itself, but writes all of its items. A range or the keys of a
            # dictionary cannot, and their fields say nothing to a reader.
            ref items = rebind[downcast[T, Iterable]](val)
            comptime is_set = base == "Set"
            var out = String("{" if is_set else "[")
            var n = 0
            for item in items:
                comptime Elem = downcast[type_of(item), Movable & Deinitable]
                var owned_item = rebind_var[Elem](item^)
                if n > 0:
                    out += ", "
                if n >= 8:
                    out += "..."
                    break
                out += mori_preview(ctx_addr, owned_item)
                n += 1
            out += "}" if is_set else "]"
            return _truncate_utf8(out, 200)
        elif conforms_to(T, Writable):
            var s = String(rebind[downcast[T, Writable]](val))
            return _truncate_utf8(s, 200)
        elif base == "List" or base == "Array" or _is_opaque_stdlib[T]():
            return String("<") + String(base) + ">"
        elif base == "SwissTableEntry":
            comptime key = reflect[T].field_index["key"]()
            comptime value = reflect[T].field_index["value"]()
            return (
                mori_preview(ctx_addr, reflect[T].field_ref[key](val))
                + ": "
                + mori_preview(ctx_addr, reflect[T].field_ref[value](val))
            )
        elif _is_std[T]():
            return String("<object>")
        else:
            var out = String(base) + "("
            comptime names = reflect[T].field_names()
            comptime count = reflect[T].field_count()
            comptime for i in range(count):
                comptime if i > 0:
                    out += ", "
                out += (
                    String(materialize[names[i]]())
                    + "="
                    + mori_preview(ctx_addr, reflect[T].field_ref[i](val))
                )
            out += ")"
            return _truncate_utf8(out, 200)


def _store_raw[
    T: Movable & Deinitable
](
    ctx_addr: Int,
    slot: Int,
    type_hash: Int,
    var val: T,
    type_override: String = String(""),
):
    var tname: String
    if type_override.byte_length() > 0:
        tname = type_override.copy()
    else:
        tname = _type_name[T]()
    var prev = mori_preview(ctx_addr, val)
    var p = OwnedPointer(val^)
    var addr = Int(p^.unsafe_take_allocation().unsafe_leak())
    var dtor_fn: DtorFn = _mori_dtor[T]
    var dtor_addr = Pointer(to=dtor_fn).unsafe_bitcast[Int]()[]
    var tb = tname.as_bytes()
    var pb = prev.as_bytes()
    var ctx = Pointer[MoriHostCtx, ImmUnsafeUntrackedOrigin](
        unsafe_from_address=ctx_addr
    )
    ctx[].set_slot(
        ctx_addr,
        slot,
        addr,
        dtor_addr,
        type_hash,
        Int(tb.unsafe_ptr()),
        len(tb),
        Int(pb.unsafe_ptr()),
        len(pb),
    )
    keep(tname)
    keep(prev)


def _has_non_static_origin[T: AnyType]() -> Bool:
    """Returns True when T's type parameters carry any origin (printed as `{}` by `reflect`).

    `StaticString` (`ImmStaticOrigin`) is handled by its own `mori_store` overload before
    this check runs, so any remaining `{}` outside the marker of a variadic pack that has no
    name indicates a borrowed view, iterator, or origin-parameterized struct (including views
    widened to `ImmAnyOrigin` across function boundaries).
    """
    comptime if not reflect[T].is_struct():
        return False
    else:
        return (
            _type_name[T]().replace("<unprintable>, {}", "").find("{}") != None
        )


# StaticString carries ImmStaticOrigin and stays valid forever because loaded code never unloads.
def mori_store[
    var_name: StaticString
](ctx_addr: Int, slot: Int, type_hash: Int, var val: StaticString):
    _store_raw(ctx_addr, slot, type_hash, val, String("StaticString"))


# Bare Pointer (including untracked raw pointers) never owns its storage.
def mori_store[
    var_name: StaticString, T: AnyType, origin: Origin
](ctx_addr: Int, slot: Int, type_hash: Int, var val: Pointer[T, origin]):
    comptime assert False, (
        "Cannot store '"
        + var_name
        + "' across cells because it holds a borrowed view or pointer. "
        + "Copy it to an owning value (such as List(...) or String(...)) instead."
    )


# Views tied to a cell's anchor are rejected by Mojo's borrow checker via `mori_drop_anchor`,
# and views widened to `ImmAnyOrigin` (such as via a function return) are caught by `_has_non_static_origin`.
def mori_store[
    var_name: StaticString, T: Movable & Deinitable
](ctx_addr: Int, slot: Int, type_hash: Int, var val: T):
    comptime assert not _has_non_static_origin[T](), (
        "Cannot store '"
        + var_name
        + "' across cells because it holds a borrowed view or pointer. "
        + "Copy it to an owning value (such as List(...) or String(...)) instead."
    )
    _store_raw(ctx_addr, slot, type_hash, val^)


def mori_refresh[
    T: AnyType
](ctx_addr: Int, slot: Int, type_hash: Int, name: StaticString) raises:
    """Refreshes the preview of an early-stored slot after the defining cell finishes."""
    var addr = _lookup_slot(ctx_addr, slot, type_hash, name)
    ref val = Pointer[T, ImmAnyOrigin](unsafe_from_address=addr)[]
    var prev = mori_preview(ctx_addr, val)
    var pb = prev.as_bytes()
    var ctx = Pointer[MoriHostCtx, ImmUnsafeUntrackedOrigin](
        unsafe_from_address=ctx_addr
    )
    ctx[].set_slot(
        ctx_addr,
        slot,
        addr,
        0,
        type_hash,
        0,
        0,
        Int(pb.unsafe_ptr()),
        len(pb),
    )
    keep(prev)


def _init_zero_ctx() -> Int:
    return 0


def mori_set_global_ctx(ctx_addr: Int) raises:
    """Publishes the worker's host context address into CompilerRT's process-wide global table.
    """
    # Building the worker with a toolchain whose `Dict` has another shape fails here.
    comptime assert _DictValue[Dict[String, Bool]] == Bool
    _Global["mori_host_ctx", _init_zero_ctx].get_or_create_ptr()[] = ctx_addr


def mori_ctx() -> Int:
    """Returns the worker's host context pointer for non-capturing closure functions."""
    try:
        return _Global["mori_host_ctx", _init_zero_ctx].get_or_create_ptr()[]
    except:
        abort("mori host context is unavailable")


def _slot_error(addr: Int, name: StaticString) -> String:
    if addr == 0:
        return (
            String("'")
            + String(name)
            + String("' has no value; run the cell that defines it first")
        )
    return (
        String("'")
        + String(name)
        + String(
            "' lost its value because a type it depends on changed; run the"
            " cell that defines it again"
        )
    )


def _lookup_slot(
    ctx_addr: Int, slot: Int, expected_hash: Int, name: StaticString
) raises -> Int:
    var ctx = Pointer[MoriHostCtx, ImmUnsafeUntrackedOrigin](
        unsafe_from_address=ctx_addr
    )
    var addr = ctx[].get_slot(ctx_addr, slot, expected_hash)
    if addr <= 0:
        raise Error(_slot_error(addr, name))
    return addr


def mori_require(
    ctx_addr: Int, slot: Int, expected_hash: Int, name: StaticString
) raises:
    """Checks that an upstream slot exists and matches its compiled layout hash."""
    _ = _lookup_slot(ctx_addr, slot, expected_hash, name)


def mori_get[
    T: AnyType, origin: ImmOrigin = ImmAnyOrigin
](ctx_addr: Int, slot: Int, expected_hash: Int, name: StaticString) raises -> ref [
    origin
] T:
    """Returns a zero-copy read-only borrow anchored to `origin`, raising if missing or stale."""
    var addr = _lookup_slot(ctx_addr, slot, expected_hash, name)
    return Pointer[T, origin](unsafe_from_address=addr)[]


def mori_get_mut[
    T: AnyType, origin: MutOrigin
](ctx_addr: Int, slot: Int, expected_hash: Int, name: StaticString) raises -> ref [
    origin
] T:
    """Returns a mutable borrow of an early-stored slot within its own defining cell."""
    var addr = _lookup_slot(ctx_addr, slot, expected_hash, name)
    return Pointer[T, origin](unsafe_from_address=addr)[]


def mori_get_checked[
    T: AnyType, origin: ImmOrigin = ImmAnyOrigin
](ctx_addr: Int, slot: Int, expected_hash: Int, name: StaticString) -> ref [
    origin
] T:
    """Checked read for non-raising functions; reports an error before aborting if uninitialized."""
    var ctx = Pointer[MoriHostCtx, ImmUnsafeUntrackedOrigin](
        unsafe_from_address=ctx_addr
    )
    var addr = ctx[].get_slot(ctx_addr, slot, expected_hash)
    if addr <= 0:
        var msg = _slot_error(addr, name)
        mori_error(ctx_addr, msg)
        abort(msg)
    return Pointer[T, origin](unsafe_from_address=addr)[]


def mori_error(ctx_addr: Int, msg: String):
    var b = msg.as_bytes()
    var ctx = Pointer[MoriHostCtx, ImmUnsafeUntrackedOrigin](
        unsafe_from_address=ctx_addr
    )
    ctx[].set_error(ctx_addr, Int(b.unsafe_ptr()), len(b))
    keep(msg)


def mori_result(ctx_addr: Int, kind: Int, data_ptr: Int, data_len: Int):
    var ctx = Pointer[MoriHostCtx, ImmUnsafeUntrackedOrigin](
        unsafe_from_address=ctx_addr
    )
    ctx[].set_result(ctx_addr, kind, data_ptr, data_len)


def mori_show(ctx_addr: Int, val: NoneType):
    pass


def mori_show(ctx_addr: Int, val: __mlir_type.`!kgen.none`):
    """Shows nothing for `None` and for a call without a result, which have this type."""
    pass


def mori_show[T: AnyType](ctx_addr: Int, val: T):
    """Publishes a cell's trailing expression as text output or table rows (kind 3)."""
    comptime if _is_function[T]():
        var fallback = String("<function>")
        var fb = fallback.as_bytes()
        mori_result(ctx_addr, 1, Int(fb.unsafe_ptr()), len(fb))
        keep(fallback)
        return
    else:
        comptime tname = reflect[T].name()
        comptime base = reflect[T].base_name()
        comptime if base == "PythonObject":
            # Python shows nothing for `None`, such as what `append` returns.
            if rebind[PythonObject](val) is PythonObject(None):
                return
        comptime if (base == "List" or base == "Array") and _is_json_type[T]():
            var json_rows = String()
            try:
                mori_write_json(ctx_addr, val, json_rows)
                if json_rows.startswith("[{"):
                    var jb = json_rows.as_bytes()
                    mori_result(ctx_addr, 3, Int(jb.unsafe_ptr()), len(jb))
                    keep(json_rows)
                    return
            except:
                pass
        var text: String
        comptime if tname == "String":
            text = rebind[String](val).copy()
        elif base == "StringSpan":
            text = String(rebind[StaticString](val))
        elif base == "StringLiteral":
            text = String(rebind[downcast[T, Writable]](val))
        else:
            text = mori_preview(ctx_addr, val)
        var b = text.as_bytes()
        mori_result(ctx_addr, 1, Int(b.unsafe_ptr()), len(b))
        keep(text)


def _json_escape(s: String, mut out: String):
    out += '"'
    var bytes = s.as_bytes()
    var n = len(bytes)
    var run_start = 0
    for i in range(n):
        var b = Int(bytes[i])
        if b == ord('"') or b == ord("\\") or b < 0x20:
            if i > run_start:
                out += String(
                    unsafe_from_utf8=Span[Byte](
                        unsafe_ptr=bytes.unsafe_ptr().unsafe_offset(run_start),
                        length=i - run_start,
                    )
                )
            if b == ord('"'):
                out += '\\"'
            elif b == ord("\\"):
                out += "\\\\"
            elif b == ord("\n"):
                out += "\\n"
            elif b == ord("\r"):
                out += "\\r"
            elif b == ord("\t"):
                out += "\\t"
            else:
                out += "\\u00" + ("0" if b < 16 else "") + hex(b, prefix="")
            run_start = i + 1
    if run_start < n:
        out += String(
            unsafe_from_utf8=Span[Byte](
                unsafe_ptr=bytes.unsafe_ptr().unsafe_offset(run_start),
                length=n - run_start,
            )
        )
    out += '"'


def mori_write_json[
    T: AnyType
](ctx_addr: Int, ref val: T, mut out: String) raises:
    """Serializes supported Mojo values to JSON; caller gates on `_is_json_type[T]()`."""
    comptime if not _is_json_type[T]():
        raise Error("Values of this type cannot be serialized to JSON")
    else:
        comptime tname = reflect[T].name()
        comptime base = reflect[T].base_name()
        comptime if _is_scalar_num[T]():
            var s = mori_preview(ctx_addr, val)
            comptime if _is_float_num[T]():
                if (
                    s == "nan"
                    or s == "-nan"
                    or s == "inf"
                    or s == "-inf"
                    or s == "NaN"
                    or s == "Inf"
                    or s == "-Inf"
                ):
                    raise Error(
                        "Non-finite floating-point values cannot be serialized to JSON"
                    )
            out += s
        elif tname == "Bool":
            out += "true" if rebind[Bool](val) else "false"
        elif tname == "String":
            _json_escape(rebind[String](val), out)
        elif base == "StringSpan":
            _json_escape(String(rebind[StaticString](val)), out)
        elif base == "StringLiteral":
            _json_escape(String(rebind[downcast[T, Writable]](val)), out)
        elif base == "Optional":
            comptime E = downcast[_Element[T], Copyable]
            ref opt = rebind[Optional[E]](val)
            if opt:
                mori_write_json(ctx_addr, opt.value(), out)
            else:
                out += "null"
        elif base == "Dict":
            comptime V = downcast[_DictValue[T], Copyable]
            var separator = "{"
            for entry in rebind[Dict[String, V]](val).items():
                out += separator
                separator = ","
                _json_escape(entry.key, out)
                out += ":"
                mori_write_json(ctx_addr, entry.value, out)
            out += "{}" if separator == "{" else "}"
        elif base == "List" or base == "Array":
            comptime assert conforms_to(T, Iterable)
            ref items = rebind[downcast[T, Iterable]](val)
            out += "["
            var first = True
            for item in items:
                if not first:
                    out += ","
                first = False
                comptime Elem = downcast[type_of(item), Movable & Deinitable]
                var owned_item = rebind_var[Elem](item^)
                mori_write_json(ctx_addr, owned_item, out)
            out += "]"
        else:
            comptime count = reflect[T].field_count()
            out += "{"
            comptime names = reflect[T].field_names()
            comptime for i in range(count):
                comptime if i > 0:
                    out += ","
                _json_escape(String(materialize[names[i]]()), out)
                out += ":"
                mori_write_json(ctx_addr, reflect[T].field_ref[i](val), out)
            out += "}"


def mori_read_json[
    T: AnyType
](ctx_addr: Int, slot: Int, expected_hash: Int, name: StaticString) raises:
    """Encodes a live slot as JSON (kind 2) or table rows (kind 3), or refuses unsupported types."""
    comptime if not _is_json_type[T]():
        comptime if reflect[T].is_struct():
            raise Error(
                String("Values of type '")
                + String(reflect[T].base_name())
                + String("' cannot be exchanged as JSON or Arrow")
            )
        else:
            raise Error("Values of this type cannot be exchanged as JSON or Arrow")
    else:
        ref val = mori_get[T](ctx_addr, slot, expected_hash, name)
        var out = String()
        mori_write_json(ctx_addr, val, out)
        var b = out.as_bytes()
        comptime is_seq = reflect[T].base_name() == "List" or reflect[T].base_name() == "Array"
        comptime kind = 3 if is_seq else 2
        mori_result(ctx_addr, kind, Int(b.unsafe_ptr()), len(b))
        keep(out)


def mori_live_i64(ctx_addr: Int, slot: Int, default_val: Int) -> Int:
    var ctx = Pointer[MoriHostCtx, ImmUnsafeUntrackedOrigin](
        unsafe_from_address=ctx_addr
    )
    if ctx[].get_input_len(ctx_addr, slot) == 8:
        var p = ctx[].get_input_ptr(ctx_addr, slot)
        return Pointer[Int, ImmUnsafeUntrackedOrigin](unsafe_from_address=p)[]
    return default_val


def mori_live_f64(ctx_addr: Int, slot: Int, default_val: Float64) -> Float64:
    var ctx = Pointer[MoriHostCtx, ImmUnsafeUntrackedOrigin](
        unsafe_from_address=ctx_addr
    )
    if ctx[].get_input_len(ctx_addr, slot) == 8:
        var p = ctx[].get_input_ptr(ctx_addr, slot)
        return Pointer[Float64, ImmUnsafeUntrackedOrigin](
            unsafe_from_address=p
        )[]
    return default_val


def mori_live_bool(ctx_addr: Int, slot: Int, default_val: Bool) -> Bool:
    var ctx = Pointer[MoriHostCtx, ImmUnsafeUntrackedOrigin](
        unsafe_from_address=ctx_addr
    )
    if ctx[].get_input_len(ctx_addr, slot) == 1:
        var p = ctx[].get_input_ptr(ctx_addr, slot)
        return (
            Pointer[Byte, ImmUnsafeUntrackedOrigin](unsafe_from_address=p)[]
            != Byte(0)
        )
    return default_val


def mori_live_str(ctx_addr: Int, slot: Int, default_val: String) -> String:
    var ctx = Pointer[MoriHostCtx, ImmUnsafeUntrackedOrigin](
        unsafe_from_address=ctx_addr
    )
    var n = ctx[].get_input_len(ctx_addr, slot)
    if n >= 0:
        if n == 0:
            return String("")
        var p = ctx[].get_input_ptr(ctx_addr, slot)
        return String(
            unsafe_from_utf8=Span[Byte](
                unsafe_ptr=Pointer[Byte, ImmUnsafeUntrackedOrigin](
                    unsafe_from_address=p
                ),
                length=n,
            )
        )
    return default_val


struct _Payload(Movable):
    """The bytes of an imported value, in which `values.ts` tags each value with its kind.
    """

    var at: Pointer[Byte, ImmUnsafeUntrackedOrigin]

    def __init__(out self, slot: Int):
        var ctx = Pointer[MoriHostCtx, ImmUnsafeUntrackedOrigin](
            unsafe_from_address=mori_ctx()
        )
        self.at = Pointer[Byte, ImmUnsafeUntrackedOrigin](
            unsafe_from_address=ctx[].get_input_ptr(mori_ctx(), slot)
        )

    def tag(mut self) -> Int:
        var tag = self.at[]
        self.at = self.at.unsafe_offset(1)
        return Int(tag)

    def size(mut self) -> Int:
        var size = self.at.unsafe_bitcast[UInt32]().unsafe_load[alignment=1]()
        self.at = self.at.unsafe_offset(4)
        return Int(size)

    def number(mut self) -> Float64:
        var number = self.at.unsafe_bitcast[Float64]().unsafe_load[
            alignment=1
        ]()
        self.at = self.at.unsafe_offset(8)
        return number

    def text(mut self) -> String:
        var size = self.size()
        var bytes = Span[Byte](unsafe_ptr=self.at, length=size)
        self.at = self.at.unsafe_offset(size)
        return String(unsafe_from_utf8=bytes)

    def skip(mut self):
        var tag = self.tag()
        if tag == ord("d"):
            _ = self.number()
        elif tag == ord("s"):
            _ = self.text()
        elif tag == ord("["):
            for _ in range(self.size()):
                self.skip()
        elif tag == ord("{"):
            for _ in range(self.size()):
                _ = self.text()
                self.skip()

    def expect(mut self, wanted: Int) raises:
        var tag = self.tag()
        if tag != wanted:
            raise Error(" is ", _kind(tag), ", not ", _kind(wanted))


def _kind(tag: Int) -> StaticString:
    if tag == ord("d"):
        return "a number"
    if tag == ord("s"):
        return "a string"
    if tag == ord("["):
        return "a list"
    if tag == ord("{"):
        return "an object"
    return "null" if tag == ord("0") else "a boolean"


comptime _NUMBERS = [
    (DType.int, StaticString("Int")),
    (DType.int8, StaticString("Int8")),
    (DType.int16, StaticString("Int16")),
    (DType.int32, StaticString("Int32")),
    (DType.int64, StaticString("Int64")),
    (DType.uint, StaticString("UInt")),
    (DType.uint8, StaticString("UInt8")),
    (DType.uint16, StaticString("UInt16")),
    (DType.uint32, StaticString("UInt32")),
    (DType.uint64, StaticString("UInt64")),
    (DType.float16, StaticString("Float16")),
    (DType.float32, StaticString("Float32")),
    (DType.float64, StaticString("Float64")),
]


def _load_number[
    dtype: DType
](mut payload: _Payload, name: StaticString) raises -> Scalar[dtype]:
    payload.expect(ord("d"))
    var number = payload.number()
    comptime if not dtype.is_floating_point():
        # As a Float64 the largest 64-bit integers round up to a power of two, which is out
        # of range, so the end of the range is the number after the largest.
        if (
            number != floor(number)
            or number < Float64(Scalar[dtype].min)
            or number >= Float64(Scalar[dtype].max) + 1
        ):
            var shown = String(Int(number)) if number == floor(number) and abs(
                number
            ) < 1e15 else String(number)
            raise Error(" is ", shown, ", which ", name, " cannot hold")
    return number.cast[dtype]()


def _load_struct[T: Movable & Deinitable](mut payload: _Payload) raises -> T:
    """Fills the fields of a struct by name, without calling its constructor."""
    comptime names = reflect[T].field_names()
    comptime count = reflect[T].field_count()
    payload.expect(ord("{"))
    var found = List[Bool](length=count, fill=False)
    var out = MaybeUninit[T]()
    try:
        for _ in range(payload.size()):
            var key = payload.text()
            var known = False
            comptime for i in range(count):
                comptime F = downcast[
                    reflect[T].FieldAt[i].T, Movable & Deinitable
                ]
                if not known and key == materialize[names[i]]():
                    known = True
                    found[i] = True
                    try:
                        var field = _load[F](payload)
                        Pointer(
                            to=reflect[T].field_ref[i](out.unsafe_ptr()[])
                        ).unsafe_bitcast[F]().unsafe_write(field^)
                    except e:
                        raise Error(".", key, e)
            if not known:
                payload.skip()
        comptime for i in range(count):
            comptime F = downcast[reflect[T].FieldAt[i].T, Movable & Deinitable]
            if not found[i]:
                comptime if reflect[F].base_name() == "Optional":
                    comptime E = downcast[_Element[F], Movable & Deinitable]
                    Pointer(
                        to=reflect[T].field_ref[i](out.unsafe_ptr()[])
                    ).unsafe_bitcast[Optional[E]]().unsafe_write(None)
                else:
                    raise Error(".", materialize[names[i]](), " is missing")
    except e:
        # Only some fields hold values, so nothing can destroy the struct. Loading stops here,
        # and the fields of this one record stay allocated.
        out^.unsafe_forget()
        raise e^
    return out^.unsafe_assume_init()


def _load[T: Movable & Deinitable](mut payload: _Payload) raises -> T:
    comptime base = reflect[T].base_name()
    comptime if _is_scalar_num[T]():
        comptime for i in range(len(_NUMBERS)):
            comptime number = _NUMBERS[i]
            comptime if T == Scalar[number[0]]:
                return rebind_var[T](
                    _load_number[number[0]](payload, number[1])
                )
        abort("unknown number type")
    elif T == Bool:
        var tag = payload.tag()
        if tag != ord("t") and tag != ord("f"):
            raise Error(" is ", _kind(tag), ", not a boolean")
        return rebind_var[T](tag == ord("t"))
    elif T == String:
        payload.expect(ord("s"))
        return rebind_var[T](payload.text())
    elif base == "Optional":
        comptime E = downcast[_Element[T], Movable & Deinitable]
        if Int(payload.at[]) == ord("0"):
            payload.skip()
            return rebind_var[T](Optional[E](None))
        return rebind_var[T](Optional[E](_load[E](payload)))
    elif base == "List":
        comptime E = downcast[_Element[T], Movable & Deinitable]
        payload.expect(ord("["))
        var size = payload.size()
        var out = List[E](capacity=size)
        for i in range(size):
            try:
                out.append(_load[E](payload))
            except e:
                raise Error("[", i, "]", e)
        return rebind_var[T](out^)
    elif base == "Dict" and _Element[T] == String:
        comptime V = downcast[_DictValue[T], Movable & Deinitable]
        payload.expect(ord("{"))
        var out = Dict[String, V]()
        for _ in range(payload.size()):
            var key = payload.text()
            try:
                out[key.copy()] = _load[V](payload)
            except e:
                raise Error("[", repr(key), "]", e)
        return rebind_var[T](out^)
    else:
        comptime assert not _is_opaque_stdlib[T](), (
            "A value cannot be imported as "
            + base
            + ". Use numbers, Bool, String, Optional[T], List[T],"
            + " Dict[String, T], or a struct of these."
        )
        return _load_struct[T](payload)


def mori_load[
    T: Movable & Deinitable
](slot: Int, name: StaticString) raises -> T:
    """Makes the value of a `mori.load` cell from the payload staged for its slot.
    """
    var payload = _Payload(slot)
    try:
        return _load[T](payload)
    except e:
        raise Error(name, e)
