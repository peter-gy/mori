"""Runtime helpers shared between the Mojo ORC worker and compiled cells."""

from std.benchmark import keep
from std.builtin.rebind import downcast
from std.ffi import _Global, external_call
from std.memory import OwnedPointer, Pointer
from std.os import abort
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


def _is_supported_optional[T: AnyType]() -> Bool:
    comptime if not reflect[T].is_struct():
        return False
    else:
        comptime tname = reflect[T].name()
        return (
            tname == "std.collections.optional.Optional[SIMD[DType.int, 1]]"
            or tname == "std.collections.optional.Optional[SIMD[DType.int8, 1]]"
            or tname == "std.collections.optional.Optional[SIMD[DType.int16, 1]]"
            or tname == "std.collections.optional.Optional[SIMD[DType.int32, 1]]"
            or tname == "std.collections.optional.Optional[SIMD[DType.int64, 1]]"
            or tname == "std.collections.optional.Optional[SIMD[DType.uint, 1]]"
            or tname == "std.collections.optional.Optional[SIMD[DType.uint8, 1]]"
            or tname == "std.collections.optional.Optional[SIMD[DType.uint16, 1]]"
            or tname == "std.collections.optional.Optional[SIMD[DType.uint32, 1]]"
            or tname == "std.collections.optional.Optional[SIMD[DType.uint64, 1]]"
            or tname == "std.collections.optional.Optional[SIMD[DType.float16, 1]]"
            or tname == "std.collections.optional.Optional[SIMD[DType.float32, 1]]"
            or tname == "std.collections.optional.Optional[SIMD[DType.float64, 1]]"
            or tname == "std.collections.optional.Optional[Bool]"
            or tname == "std.collections.optional.Optional[String]"
        )


def _is_supported_dict[T: AnyType]() -> Bool:
    comptime if not reflect[T].is_struct():
        return False
    else:
        comptime tname = reflect[T].name()
        return (
            String(tname).startswith(
                "std.collections.dict.Dict[String, SIMD[DType.int, 1],"
            )
            or String(tname).startswith(
                "std.collections.dict.Dict[String, SIMD[DType.float64, 1],"
            )
            or String(tname).startswith("std.collections.dict.Dict[String, Bool,")
            or String(tname).startswith(
                "std.collections.dict.Dict[String, String,"
            )
        )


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
            return _is_supported_optional[T]()
        elif base == "Dict":
            return _is_supported_dict[T]()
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
    comptime if not reflect[T].is_struct():
        return String("<value>")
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
        elif tname == "SIMD[DType.float32, 1]":
            var buf = Array[Byte, 48](fill=0)
            var n = ctx[].fmt_f64(
                Float64(rebind[Float32](val)), Int(buf.unsafe_ptr()), 48
            )
            return String(
                unsafe_from_utf8=Span[Byte](unsafe_ptr=buf.unsafe_ptr(), length=n)
            )
        elif tname == "Bool":
            return String("True") if rebind[Bool](val) else String("False")
        elif tname == "String":
            return _truncate_utf8(rebind[String](val), 200)
        elif conforms_to(T, Writable):
            var s = String(rebind[downcast[T, Writable]](val))
            return _truncate_utf8(s, 200)
        elif base == "List" or base == "Array":
            comptime if conforms_to(T, Copyable) and conforms_to(T, Iterable):
                ref items = rebind[downcast[T, Iterable]](val)
                var out = String("[")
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
                out += "]"
                return _truncate_utf8(out, 200)
            else:
                return String("<") + String(base) + ">"
        elif _is_opaque_stdlib[T]():
            return String("<") + String(base) + ">"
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
        comptime if reflect[T].is_struct():
            tname = String(reflect[T].name())
        else:
            tname = String("value")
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
    this check runs, so any remaining `{}` outside `Tuple`/`Variant`'s variadic pack marker
    indicates a borrowed view, iterator, or origin-parameterized struct (including views
    widened to `ImmAnyOrigin` across function boundaries).
    """
    comptime if not reflect[T].is_struct():
        return False
    else:
        comptime base = reflect[T].base_name()
        comptime full = reflect[T].name()
        comptime if base == "Tuple" or base == "Variant":
            return String(full).replace("<unprintable>, {}", "").find("{}") != None
        else:
            return String(full).find("{}") != None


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
    """Publishes the worker's host context address into CompilerRT's process-wide global table."""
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


def mori_show[T: AnyType](ctx_addr: Int, val: T):
    """Publishes a cell's trailing expression as text output or table rows (kind 3)."""
    comptime if not reflect[T].is_struct():
        var fallback = String("<value>")
        var fb = fallback.as_bytes()
        mori_result(ctx_addr, 1, Int(fb.unsafe_ptr()), len(fb))
        keep(fallback)
        return
    else:
        comptime tname = reflect[T].name()
        comptime base = reflect[T].base_name()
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
                out += " "
            run_start = i + 1
    if run_start < n:
        out += String(
            unsafe_from_utf8=Span[Byte](
                unsafe_ptr=bytes.unsafe_ptr().unsafe_offset(run_start),
                length=n - run_start,
            )
        )
    out += '"'


def _write_optional_json[
    E: Copyable
](ctx_addr: Int, ref opt: Optional[E], mut out: String) raises:
    if opt:
        mori_write_json(ctx_addr, opt.value(), out)
    else:
        out += "null"


def _write_dict_json[
    V: Copyable
](ctx_addr: Int, ref d: Dict[String, V], mut out: String) raises:
    out += "{"
    var first = True
    for entry in d.items():
        if not first:
            out += ","
        first = False
        _json_escape(entry.key, out)
        out += ":"
        mori_write_json(ctx_addr, entry.value, out)
    out += "}"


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
            comptime if tname == "std.collections.optional.Optional[SIMD[DType.int, 1]]":
                _write_optional_json(ctx_addr, rebind[Optional[Int]](val), out)
            elif tname == "std.collections.optional.Optional[SIMD[DType.int8, 1]]":
                _write_optional_json(ctx_addr, rebind[Optional[Int8]](val), out)
            elif tname == "std.collections.optional.Optional[SIMD[DType.int16, 1]]":
                _write_optional_json(ctx_addr, rebind[Optional[Int16]](val), out)
            elif tname == "std.collections.optional.Optional[SIMD[DType.int32, 1]]":
                _write_optional_json(ctx_addr, rebind[Optional[Int32]](val), out)
            elif tname == "std.collections.optional.Optional[SIMD[DType.int64, 1]]":
                _write_optional_json(ctx_addr, rebind[Optional[Int64]](val), out)
            elif tname == "std.collections.optional.Optional[SIMD[DType.uint, 1]]":
                _write_optional_json(ctx_addr, rebind[Optional[UInt]](val), out)
            elif tname == "std.collections.optional.Optional[SIMD[DType.uint8, 1]]":
                _write_optional_json(ctx_addr, rebind[Optional[UInt8]](val), out)
            elif tname == "std.collections.optional.Optional[SIMD[DType.uint16, 1]]":
                _write_optional_json(ctx_addr, rebind[Optional[UInt16]](val), out)
            elif tname == "std.collections.optional.Optional[SIMD[DType.uint32, 1]]":
                _write_optional_json(ctx_addr, rebind[Optional[UInt32]](val), out)
            elif tname == "std.collections.optional.Optional[SIMD[DType.uint64, 1]]":
                _write_optional_json(ctx_addr, rebind[Optional[UInt64]](val), out)
            elif tname == "std.collections.optional.Optional[SIMD[DType.float16, 1]]":
                _write_optional_json(ctx_addr, rebind[Optional[Float16]](val), out)
            elif tname == "std.collections.optional.Optional[SIMD[DType.float32, 1]]":
                _write_optional_json(ctx_addr, rebind[Optional[Float32]](val), out)
            elif tname == "std.collections.optional.Optional[SIMD[DType.float64, 1]]":
                _write_optional_json(ctx_addr, rebind[Optional[Float64]](val), out)
            elif tname == "std.collections.optional.Optional[Bool]":
                _write_optional_json(ctx_addr, rebind[Optional[Bool]](val), out)
            elif tname == "std.collections.optional.Optional[String]":
                _write_optional_json(ctx_addr, rebind[Optional[String]](val), out)
        elif base == "Dict":
            comptime if String(tname).startswith(
                "std.collections.dict.Dict[String, SIMD[DType.int, 1],"
            ):
                _write_dict_json(ctx_addr, rebind[Dict[String, Int]](val), out)
            elif String(tname).startswith(
                "std.collections.dict.Dict[String, SIMD[DType.float64, 1],"
            ):
                _write_dict_json(ctx_addr, rebind[Dict[String, Float64]](val), out)
            elif String(tname).startswith("std.collections.dict.Dict[String, Bool,"):
                _write_dict_json(ctx_addr, rebind[Dict[String, Bool]](val), out)
            elif String(tname).startswith("std.collections.dict.Dict[String, String,"):
                _write_dict_json(ctx_addr, rebind[Dict[String, String]](val), out)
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
