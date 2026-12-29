"""Runtime helpers shared between the Mojo ORC worker and compiled cells."""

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


def _has_borrowed_view[T: AnyType]() -> Bool:
    """Returns True when T is or contains a borrowed Span, StringSpan, or immutable Pointer.

    Owning containers (such as List, Dict, or user structs holding a mutable heap pointer
    with __deinit__) use MutPointer (`Pointer[True, ...]`) and are allowed. Views borrowed
    from another cell via `mori_get` carry `ImmAnyOrigin` (`Pointer[False, ...]`, `Span`,
    or non-static `StringSpan`) and are refused.
    """
    comptime base = reflect[T].base_name()
    comptime full = reflect[T].name()
    comptime if base == "Span" or base == "StringSpan":
        return True
    elif base == "Pointer":
        return String(full).find(".Pointer[False,") != None
    elif reflect[T].is_struct():
        comptime if (
            String(full).find(".Span[") != None
            or String(full).find(".StringSpan[") != None
            or String(full).find(".Pointer[False,") != None
        ):
            return True
        comptime count = reflect[T].field_count()
        comptime for i in range(count):
            comptime if _has_borrowed_view[reflect[T].FieldAt[i].T]():
                return True
        return False
    else:
        return False


def _truncate_utf8(ref s: String, max_bytes: Int) -> String:
    """Truncates a UTF-8 string without splitting a multibyte codepoint."""
    if s.byte_length() <= max_bytes:
        return s.copy()
    var b = s.as_bytes()
    var cut = max_bytes
    while cut > 0 and (Int(b[cut]) & 0xC0) == 0x80:
        cut -= 1
    return String(s[byte=:cut]) + "..."


def mori_preview[T: AnyType](ctx_addr: Int, ref val: T) -> String:
    """Formats a short preview, routing scalars to the worker to skip float-formatter codegen."""
    var ctx = Pointer[MoriHostCtx, ImmUnsafeUntrackedOrigin](
        unsafe_from_address=ctx_addr
    )
    comptime tname = reflect[T].name()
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
    elif reflect[T].is_struct():
        var out = String(reflect[T].base_name()) + "("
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
    else:
        return String("<") + String(reflect[T].base_name()) + ">"


def _store_raw[
    T: Movable & Deinitable
](
    ctx_addr: Int,
    slot: Int,
    type_hash: Int,
    var val: T,
    type_override: String = String(""),
):
    var tname = type_override if type_override.byte_length() > 0 else String(
        reflect[T].name()
    )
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
    _ = tname
    _ = prev


# StaticString has ImmStaticOrigin and stays valid forever because loaded code never unloads.
# Borrowed StringSpan[ImmAnyOrigin] cannot convert to StaticString and falls through to the rejection overload.
def mori_store[
    var_name: StaticString
](ctx_addr: Int, slot: Int, type_hash: Int, var val: StaticString):
    _store_raw(ctx_addr, slot, type_hash, val, String("StaticString"))


def mori_store[
    var_name: StaticString, T: AnyType, origin: Origin
](ctx_addr: Int, slot: Int, type_hash: Int, var val: Pointer[T, origin]):
    comptime assert False, (
        "Cannot store '"
        + var_name
        + "' across cells because it holds a borrowed view or pointer. "
        + "Copy it to an owning value (such as List(...) or String(...)) instead."
    )


def mori_store[
    var_name: StaticString, T: Movable & Deinitable
](ctx_addr: Int, slot: Int, type_hash: Int, var val: T):
    comptime assert not _has_borrowed_view[T](), (
        "Cannot store '"
        + var_name
        + "' across cells because it holds a borrowed view or pointer. "
        + "Copy it to an owning value (such as List(...) or String(...)) instead."
    )
    _store_raw(ctx_addr, slot, type_hash, val^)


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
    T: AnyType
](ctx_addr: Int, slot: Int, expected_hash: Int, name: StaticString) raises -> ref [
    ImmAnyOrigin
] T:
    """Returns a zero-copy read-only borrow of a live slot, raising if missing or stale."""
    var addr = _lookup_slot(ctx_addr, slot, expected_hash, name)
    # ImmAnyOrigin (not ImmUnsafeUntrackedOrigin) ensures borrowed StringSpans cannot coerce to StaticString.
    return Pointer[T, ImmAnyOrigin](unsafe_from_address=addr)[]


def mori_get_checked[
    T: AnyType
](ctx_addr: Int, slot: Int, expected_hash: Int, name: StaticString) -> ref [
    ImmAnyOrigin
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
    return Pointer[T, ImmAnyOrigin](unsafe_from_address=addr)[]


def mori_error(ctx_addr: Int, msg: String):
    var b = msg.as_bytes()
    var ctx = Pointer[MoriHostCtx, ImmUnsafeUntrackedOrigin](
        unsafe_from_address=ctx_addr
    )
    ctx[].set_error(ctx_addr, Int(b.unsafe_ptr()), len(b))
    _ = msg


def mori_result(ctx_addr: Int, kind: Int, data_ptr: Int, data_len: Int):
    var ctx = Pointer[MoriHostCtx, ImmUnsafeUntrackedOrigin](
        unsafe_from_address=ctx_addr
    )
    ctx[].set_result(ctx_addr, kind, data_ptr, data_len)


def mori_show(ctx_addr: Int, val: NoneType):
    pass


def mori_show[T: AnyType](ctx_addr: Int, val: T):
    """Publishes a cell's trailing expression as text output or table rows (kind 3)."""
    comptime tname = reflect[T].name()
    comptime base = reflect[T].base_name()
    comptime if base == "List":
        var json_rows = String()
        try:
            mori_write_json(ctx_addr, val, json_rows)
            if json_rows.startswith("[{"):
                var jb = json_rows.as_bytes()
                mori_result(ctx_addr, 3, Int(jb.unsafe_ptr()), len(jb))
                _ = json_rows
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
    _ = text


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


def mori_write_json[
    T: AnyType
](ctx_addr: Int, ref val: T, mut out: String) raises:
    """Serializes Mojo scalars, strings, lists, arrays, and structs to JSON via reflection."""
    comptime tname = reflect[T].name()
    comptime base = reflect[T].base_name()
    comptime if (
        tname == "SIMD[DType.int, 1]"
        or tname == "SIMD[DType.float64, 1]"
        or tname == "SIMD[DType.float32, 1]"
    ):
        out += mori_preview(ctx_addr, val)
    elif tname == "Bool":
        out += "true" if rebind[Bool](val) else "false"
    elif tname == "String":
        _json_escape(rebind[String](val), out)
    elif base == "StringSpan":
        _json_escape(String(rebind[StaticString](val)), out)
    elif base == "Optional":
        comptime if tname == "std.collections.optional.Optional[SIMD[DType.int, 1]]":
            ref opt = rebind[Optional[Int]](val)
            if opt:
                mori_write_json(ctx_addr, opt.value(), out)
            else:
                out += "null"
        elif tname == "std.collections.optional.Optional[SIMD[DType.float64, 1]]":
            ref opt = rebind[Optional[Float64]](val)
            if opt:
                mori_write_json(ctx_addr, opt.value(), out)
            else:
                out += "null"
        elif tname == "std.collections.optional.Optional[Bool]":
            ref opt = rebind[Optional[Bool]](val)
            if opt:
                mori_write_json(ctx_addr, opt.value(), out)
            else:
                out += "null"
        elif tname == "std.collections.optional.Optional[String]":
            ref opt = rebind[Optional[String]](val)
            if opt:
                mori_write_json(ctx_addr, opt.value(), out)
            else:
                out += "null"
        else:
            raise Error(
                String("Values of type ")
                + String(tname)
                + String(" cannot be serialized to JSON")
            )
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
    elif reflect[T].is_struct():
        comptime count = reflect[T].field_count()
        comptime if count == 0:
            raise Error(
                String("Values of type ")
                + String(base)
                + String(" cannot be serialized to JSON")
            )
        out += "{"
        comptime names = reflect[T].field_names()
        comptime for i in range(count):
            comptime if i > 0:
                out += ","
            _json_escape(String(materialize[names[i]]()), out)
            out += ":"
            mori_write_json(ctx_addr, reflect[T].field_ref[i](val), out)
        out += "}"
    else:
        raise Error(
            String("Values of type ")
            + String(base)
            + String(" cannot be serialized to JSON")
        )


def mori_read_json[
    T: AnyType
](ctx_addr: Int, slot: Int, expected_hash: Int, name: StaticString) raises:
    """Encodes a live slot as JSON and attaches it as result bytes (kind 2 = JSON, kind 3 = table rows)."""
    ref val = mori_get[T](ctx_addr, slot, expected_hash, name)
    var out = String()
    mori_write_json(ctx_addr, val, out)
    var b = out.as_bytes()
    comptime kind = 3 if reflect[T].base_name() == "List" else 2
    mori_result(ctx_addr, kind, Int(b.unsafe_ptr()), len(b))
    _ = out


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
    if n > 0:
        var p = ctx[].get_input_ptr(ctx_addr, slot)
        # Input bytes start with a 0x01 sentinel so empty committed strings differ from unset.
        if n == 1:
            return String("")
        return String(
            unsafe_from_utf8=Span[Byte](
                unsafe_ptr=Pointer[Byte, ImmUnsafeUntrackedOrigin](
                    unsafe_from_address=p + 1
                ),
                length=n - 1,
            )
        )
    return default_val
