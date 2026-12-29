"""Persistent LLVM ORC LLJIT worker for compiled Mojo cells.

Protocol on fd 3 (commands in) and fd 4 (replies out):
  frame := [u32_le payload_len][u8 opcode][payload]
  str   := [u32_le byte_len][utf8_bytes]

The host writes nothing to fd 4, so a read from it ends when the host does. A thread
waits for that and ends the worker, since a busy cell keeps `main` from reading fd 3.

Loaded objects stay resident for the lifetime of the worker so copied static
strings and function pointers never dangle.
"""

from std.benchmark import keep
from std.ffi import OwnedDLHandle, RTLD, c_int, external_call
from std.memory import Pointer
from std.sys import CompilationTarget, argv
from std.time import perf_counter_ns
from mori_rt import CellFn, DtorFn, MoriHostCtx, mori_set_global_ctx

comptime OP_READY: Byte = 0x01
comptime OP_LOAD_OBJ: Byte = 0x02
comptime OP_RUN_CELL: Byte = 0x03
comptime OP_FORGET_SLOTS: Byte = 0x04
comptime OP_SET_INPUT: Byte = 0x05
comptime OP_QUIT: Byte = 0x06
comptime OP_STATS: Byte = 0x07

comptime FD_STDOUT: Int32 = 1
comptime FD_STDERR: Int32 = 2
comptime FD_CMD_IN: Int32 = 3
comptime FD_REPLY_OUT: Int32 = 4

comptime SigFn = def(Int32) thin abi(.c) -> None


def _on_sigint(sig: Int32) abi(.c):
    pass


def _noop_sigint_addr() -> Int:
    var fn_ptr: SigFn = _on_sigint
    return Pointer(to=fn_ptr).unsafe_bitcast[Int]()[]


def _set_sigint(handler_addr: Int) -> Int:
    return external_call["signal", Int](c_int(2), handler_addr)


def _end_with_host(arg: Int) abi(.c) -> Int:
    """Kills the worker and the commands of its cells once the host is gone."""
    var byte: Byte = 0
    # Linux reports ECONNRESET when the host died with replies left to read.
    while (
        external_call["read", Int](FD_REPLY_OUT, Pointer(to=byte), 1) < 0
        and _is_eintr()
    ):
        pass
    # The worker leads a process group, which the commands that its cells start join.
    var pid = external_call["getpid", Int32]()
    comptime SIGKILL = 9
    _ = external_call["kill", c_int](-pid, c_int(SIGKILL))
    _ = external_call["kill", c_int](pid, c_int(SIGKILL))
    return 0


def _watch_host():
    """Starts the thread of `_end_with_host`, with all signals blocked in it.

    An interrupt has to reach the thread that runs the cell, whose system calls it ends.
    """
    comptime SIG_SETMASK = 3 if CompilationTarget.is_macos() else 2
    # `sigset_t` has 4 bytes on macOS and 128 on Linux.
    var blocked = Array[UInt64, 16](fill=0)
    var before = Array[UInt64, 16](fill=0)
    _ = external_call["sigfillset", c_int](Pointer(to=blocked))
    _ = external_call["pthread_sigmask", c_int](
        c_int(SIG_SETMASK), Pointer(to=blocked), Pointer(to=before)
    )
    var body: def(Int) thin abi(.c) -> Int = _end_with_host
    var thread: Int = 0
    _ = external_call["pthread_create", c_int](
        Pointer(to=thread), Int(0), body, Int(0)
    )
    _ = external_call["pthread_sigmask", c_int](
        c_int(SIG_SETMASK), Pointer(to=before), Pointer(to=blocked)
    )


struct SlotEntry(Copyable, Movable):
    var occupied: Bool
    var ptr: Int
    var dtor_addr: Int
    var type_hash: Int
    var type_name: String
    var preview: String

    def __init__(out self):
        self.occupied = False
        self.ptr = 0
        self.dtor_addr = 0
        self.type_hash = 0
        self.type_name = String("")
        self.preview = String("")


struct WorkerState(Movable):
    var slots: List[SlotEntry]
    var inputs: List[List[Byte]]
    var input_set: List[Bool]
    var touched: List[Int]
    var last_error: String
    var has_error: Bool
    var result_kind: Int
    var result_bytes: List[Byte]

    def __init__(out self):
        self.slots = List[SlotEntry]()
        self.inputs = List[List[Byte]]()
        self.input_set = List[Bool]()
        self.touched = List[Int]()
        self.last_error = String("")
        self.has_error = False
        self.result_kind = 0
        self.result_bytes = List[Byte]()

    def ensure_slot(mut self, slot_id: Int):
        while len(self.slots) <= slot_id:
            self.slots.append(SlotEntry())

    def ensure_input(mut self, slot_id: Int):
        while len(self.inputs) <= slot_id:
            self.inputs.append(List[Byte]())
            self.input_set.append(False)

    def clear_slot(mut self, slot_id: Int):
        if slot_id < 0 or slot_id >= len(self.slots):
            return
        if not self.slots[slot_id].occupied:
            return
        var ptr = self.slots[slot_id].ptr
        var dtor_addr = self.slots[slot_id].dtor_addr
        self.slots[slot_id].occupied = False
        self.slots[slot_id].ptr = 0
        self.slots[slot_id].dtor_addr = 0
        self.slots[slot_id].type_hash = 0
        self.slots[slot_id].type_name = String("")
        self.slots[slot_id].preview = String("")
        if dtor_addr != 0 and ptr != 0:
            var dtor = Pointer(to=dtor_addr).unsafe_bitcast[DtorFn]()[]
            dtor(ptr)

    def reset_call(mut self):
        self.touched.clear()
        self.last_error = String("")
        self.has_error = False
        self.result_kind = 0
        self.result_bytes.clear()


def _state_of(
    ctx_addr: Int,
) -> Pointer[WorkerState, MutUnsafeUntrackedOrigin]:
    var ctx = Pointer[MoriHostCtx, ImmUnsafeUntrackedOrigin](
        unsafe_from_address=ctx_addr
    )
    return Pointer[WorkerState, MutUnsafeUntrackedOrigin](
        unsafe_from_address=ctx[].state_ptr
    )


def _copy_utf8(ptr_addr: Int, length: Int) -> String:
    if ptr_addr == 0 or length <= 0:
        return String("")
    var p = Pointer[Byte, ImmUnsafeUntrackedOrigin](unsafe_from_address=ptr_addr)
    return String(unsafe_from_utf8=Span[Byte](unsafe_ptr=p, length=length))


def _cb_set_slot(
    ctx_addr: Int,
    slot_id: Int,
    ptr: Int,
    dtor_addr: Int,
    type_hash: Int,
    tname_ptr: Int,
    tname_len: Int,
    prev_ptr: Int,
    prev_len: Int,
) abi(.c):
    if slot_id < 0:
        return
    var st = _state_of(ctx_addr)
    st[].ensure_slot(slot_id)
    if st[].slots[slot_id].occupied and st[].slots[slot_id].ptr == ptr:
        st[].slots[slot_id].preview = _copy_utf8(prev_ptr, prev_len)
    else:
        st[].clear_slot(slot_id)
        st[].slots[slot_id].occupied = True
        st[].slots[slot_id].ptr = ptr
        st[].slots[slot_id].dtor_addr = dtor_addr
        st[].slots[slot_id].type_hash = type_hash
        st[].slots[slot_id].type_name = _copy_utf8(tname_ptr, tname_len)
        st[].slots[slot_id].preview = _copy_utf8(prev_ptr, prev_len)
    var seen = False
    for i in range(len(st[].touched)):
        if st[].touched[i] == slot_id:
            seen = True
            break
    if not seen:
        st[].touched.append(slot_id)


def _cb_get_slot(ctx_addr: Int, slot_id: Int, expected_hash: Int) abi(.c) -> Int:
    var st = _state_of(ctx_addr)
    if slot_id < 0 or slot_id >= len(st[].slots):
        return 0
    ref s = st[].slots[slot_id]
    if not s.occupied:
        return 0
    if expected_hash != 0 and s.type_hash != expected_hash:
        return -1
    return s.ptr


def _cb_set_error(ctx_addr: Int, msg_ptr: Int, msg_len: Int) abi(.c):
    var st = _state_of(ctx_addr)
    st[].has_error = True
    st[].last_error = _copy_utf8(msg_ptr, msg_len)


def _cb_set_result(
    ctx_addr: Int, kind: Int, data_ptr: Int, data_len: Int
) abi(.c):
    var st = _state_of(ctx_addr)
    st[].result_kind = kind
    st[].result_bytes.clear()
    if data_ptr != 0 and data_len > 0:
        var p = Pointer[Byte, ImmUnsafeUntrackedOrigin](
            unsafe_from_address=data_ptr
        )
        st[].result_bytes.reserve(data_len)
        for i in range(data_len):
            st[].result_bytes.append(p[unsafe_offset=i])


def _cb_get_input_ptr(ctx_addr: Int, slot_id: Int) abi(.c) -> Int:
    var st = _state_of(ctx_addr)
    if slot_id < 0 or slot_id >= len(st[].inputs):
        return 0
    if len(st[].inputs[slot_id]) == 0:
        return 0
    return Int(st[].inputs[slot_id].unsafe_ptr())


def _cb_get_input_len(ctx_addr: Int, slot_id: Int) abi(.c) -> Int:
    var st = _state_of(ctx_addr)
    if slot_id < 0 or slot_id >= len(st[].inputs) or not st[].input_set[slot_id]:
        return -1
    return len(st[].inputs[slot_id])


def _copy_str_into(s: String, buf_addr: Int, cap: Int) -> Int:
    var b = s.as_bytes()
    var n = len(b)
    if n >= cap:
        n = cap - 1
    var dst = Pointer[Byte, MutUnsafeUntrackedOrigin](unsafe_from_address=buf_addr)
    for i in range(n):
        dst[unsafe_offset=i] = b[i]
    return n


def _cb_fmt_i64(val: Int, buf_addr: Int, cap: Int) abi(.c) -> Int:
    return _copy_str_into(String(val), buf_addr, cap)


def _cb_fmt_f64(val: Float64, buf_addr: Int, cap: Int) abi(.c) -> Int:
    return _copy_str_into(String(val), buf_addr, cap)


def _is_eintr() -> Bool:
    comptime if CompilationTarget.is_macos():
        var p = external_call[
            "__error", Pointer[c_int, MutUnsafeUntrackedOrigin]
        ]()
        return p[] == 4
    else:
        var p = external_call[
            "__errno_location", Pointer[c_int, MutUnsafeUntrackedOrigin]
        ]()
        return p[] == 4


def _write_span(fd: Int32, data: Span[Byte, _]) -> Bool:
    var total = len(data)
    var off = 0
    while off < total:
        var p = data.unsafe_ptr().unsafe_offset(off)
        var n = external_call["write", Int](fd, p, total - off)
        if n < 0 and _is_eintr():
            continue
        if n <= 0:
            return False
        off += n
    return True


def _read_exact(fd: Int32, mut buf: List[Byte], total: Int) -> Bool:
    buf.resize(total, Byte(0))
    var off = 0
    while off < total:
        var p = buf.unsafe_ptr().unsafe_offset(off)
        var n = external_call["read", Int](fd, p, total - off)
        if n < 0 and _is_eintr():
            continue
        if n <= 0:
            return False
        off += n
    return True


def _push_u32(mut out: List[Byte], v: UInt32):
    out.append(Byte(v & 0xFF))
    out.append(Byte((v >> 8) & 0xFF))
    out.append(Byte((v >> 16) & 0xFF))
    out.append(Byte((v >> 24) & 0xFF))


def _push_f64(mut out: List[Byte], v: Float64):
    var bits = Pointer(to=v).unsafe_bitcast[UInt64]()[]
    for i in range(8):
        out.append(Byte((bits >> UInt64(i * 8)) & 0xFF))


def _push_bytes(mut out: List[Byte], ref data: List[Byte]):
    _push_u32(out, UInt32(len(data)))
    for i in range(len(data)):
        out.append(data[i])


def _push_str(mut out: List[Byte], ref s: String):
    var b = s.as_bytes()
    _push_u32(out, UInt32(len(b)))
    for i in range(len(b)):
        out.append(b[i])


def _read_u32(ref buf: List[Byte], mut pos: Int) -> Int:
    var v = (
        Int(buf[pos])
        | (Int(buf[pos + 1]) << 8)
        | (Int(buf[pos + 2]) << 16)
        | (Int(buf[pos + 3]) << 24)
    )
    pos += 4
    return v


def _read_str(ref buf: List[Byte], mut pos: Int) -> String:
    var n = _read_u32(buf, pos)
    if n == 0:
        return String("")
    var p = buf.unsafe_ptr().unsafe_offset(pos)
    pos += n
    return String(unsafe_from_utf8=Span[Byte](unsafe_ptr=p, length=n))


def _send_frame(opcode: Byte, ref payload: List[Byte]):
    var hdr = List[Byte](capacity=5)
    _push_u32(hdr, UInt32(len(payload)))
    hdr.append(opcode)
    _ = _write_span(FD_REPLY_OUT, Span(hdr))
    if len(payload) > 0:
        _ = _write_span(FD_REPLY_OUT, Span(payload))


def _emit_mark(ref mark: String, tag: String):
    if mark.byte_length() == 0:
        return
    # Flush all open C stdio buffers before writing raw fd marks so print() never races behind replies.
    _ = external_call["fflush", c_int](Int(0))
    var line = mark + tag + String("\n")
    _ = _write_span(FD_STDOUT, line.as_bytes())
    _ = _write_span(FD_STDERR, line.as_bytes())
    keep(line)


def main() raises:
    var t0 = perf_counter_ns()
    var args = argv()
    if len(args) < 4:
        print("usage: worker <compiler_rt_lib> <runtime_globals_lib> <llvm_lib> [stream_mark]")
        return

    # Before anything that takes time, for a host that dies while the worker starts.
    _watch_host()

    var compiler_rt_lib = String(args[1])
    var runtime_globals_lib = String(args[2])
    var llvm_lib = String(args[3])
    var mark = String(args[4]) if len(args) >= 5 else String("")

    var _rt = OwnedDLHandle(compiler_rt_lib, RTLD.NOW | RTLD.GLOBAL)
    var _art = OwnedDLHandle(
        runtime_globals_lib, RTLD.NOW | RTLD.GLOBAL
    ) if runtime_globals_lib.byte_length() > 0 else OwnedDLHandle(
        compiler_rt_lib, RTLD.NOW | RTLD.GLOBAL
    )
    var llvm = OwnedDLHandle(llvm_lib, RTLD.NOW | RTLD.LOCAL)

    # Keep a no-op SIGINT handler while idle so late signals never kill the worker.
    # Around each cell, swap in what the previous cell left (SIG_DFL at first) so embedded
    # CPython sees SIG_DFL when it initializes and installs default_int_handler for itself
    # and subsequent cells.
    var noop_sigint = _noop_sigint_addr()
    var cell_sigint = Int(0)
    _ = _set_sigint(noop_sigint)

    comptime if CompilationTarget.is_x86():
        llvm.get_function[NoneType]("LLVMInitializeX86TargetInfo")()
        llvm.get_function[NoneType]("LLVMInitializeX86Target")()
        llvm.get_function[NoneType]("LLVMInitializeX86TargetMC")()
        llvm.get_function[NoneType]("LLVMInitializeX86AsmPrinter")()
        llvm.get_function[NoneType]("LLVMInitializeX86AsmParser")()
    else:
        llvm.get_function[NoneType]("LLVMInitializeAArch64TargetInfo")()
        llvm.get_function[NoneType]("LLVMInitializeAArch64Target")()
        llvm.get_function[NoneType]("LLVMInitializeAArch64TargetMC")()
        llvm.get_function[NoneType]("LLVMInitializeAArch64AsmPrinter")()
        llvm.get_function[NoneType]("LLVMInitializeAArch64AsmParser")()

    var create_lljit = llvm.get_function[Int]("LLVMOrcCreateLLJIT")
    var dispose_lljit = llvm.get_function[Int]("LLVMOrcDisposeLLJIT")
    var get_main_jd = llvm.get_function[Int]("LLVMOrcLLJITGetMainJITDylib")
    var get_prefix = llvm.get_function[Int8]("LLVMOrcLLJITGetGlobalPrefix")
    var create_proc_gen = llvm.get_function[Int](
        "LLVMOrcCreateDynamicLibrarySearchGeneratorForProcess"
    )
    var add_gen = llvm.get_function[NoneType]("LLVMOrcJITDylibAddGenerator")
    var add_obj = llvm.get_function[Int]("LLVMOrcLLJITAddObjectFile")
    var lookup_sym = llvm.get_function[Int]("LLVMOrcLLJITLookup")
    var read_membuf = llvm.get_function[c_int](
        "LLVMCreateMemoryBufferWithContentsOfFile"
    )
    var get_err_msg = llvm.get_function[Int]("LLVMGetErrorMessage")
    var dispose_err_msg = llvm.get_function[NoneType]("LLVMDisposeErrorMessage")

    var jit: Int = 0
    if create_lljit(Pointer(to=jit), 0) != 0:
        raise Error("LLVMOrcCreateLLJIT failed")
    var main_jd = get_main_jd(jit)
    var prefix = get_prefix(jit)
    var gen: Int = 0
    if create_proc_gen(Pointer(to=gen), prefix, 0, 0) != 0:
        raise Error("LLVMOrcCreateDynamicLibrarySearchGeneratorForProcess failed")
    add_gen(main_jd, gen)

    var state = WorkerState()
    var ctx = MoriHostCtx(
        _cb_set_slot,
        _cb_get_slot,
        _cb_set_error,
        _cb_set_result,
        _cb_get_input_ptr,
        _cb_get_input_len,
        _cb_fmt_i64,
        _cb_fmt_f64,
        Int(Pointer(to=state)),
    )
    var ctx_addr = Int(Pointer(to=ctx))
    mori_set_global_ctx(ctx_addr)
    var loaded_units = Dict[String, Bool]()

    # LLVM prints a stack dump of its own libraries when a cell crashes. A cell that raises
    # one of these signals ends the worker as it would end any other program.
    comptime SIGBUS = 10 if CompilationTarget.is_macos() else 7
    for sig in [4, 5, 6, 8, SIGBUS, 11]:  # SIGILL, SIGTRAP, SIGABRT, SIGFPE, SIGSEGV
        _ = external_call["signal", Int](c_int(sig), Int(0))

    var init_ms = Float64(perf_counter_ns() - t0) / 1e6
    var pid = external_call["getpid", Int32]()
    var ready_payload = List[Byte](capacity=16)
    _push_u32(ready_payload, UInt32(pid))
    _push_f64(ready_payload, init_ms)
    _send_frame(OP_READY, ready_payload)

    var hdr = List[Byte](capacity=5)
    var body = List[Byte]()
    while _read_exact(FD_CMD_IN, hdr, 5):
        var hpos = 0
        var plen = _read_u32(hdr, hpos)
        var op = hdr[4]
        body.clear()
        if plen > 0 and not _read_exact(FD_CMD_IN, body, plen):
            break

        if op == OP_QUIT:
            for i in range(len(state.slots)):
                state.clear_slot(i)
            _ = dispose_lljit(jit)
            var out = List[Byte](capacity=1)
            out.append(Byte(1))
            _send_frame(OP_QUIT, out)
            break

        elif op == OP_LOAD_OBJ:
            var pos = 0
            var unit_key = _read_str(body, pos)
            var obj_path = _read_str(body, pos)
            var tl0 = perf_counter_ns()
            var ok = True
            var err_str = String("")
            if unit_key not in loaded_units:
                var path_c = obj_path + String("\0")
                var membuf: Int = 0
                var em: Int = 0
                var rc = read_membuf(
                    path_c.as_bytes().unsafe_ptr(),
                    Pointer(to=membuf),
                    Pointer(to=em),
                )
                keep(path_c)
                if rc != 0:
                    ok = False
                    err_str = String("Failed to read object file: ") + obj_path
                else:
                    var err = add_obj(jit, main_jd, membuf)
                    if err != 0:
                        ok = False
                        var msg_ptr = get_err_msg(err)
                        err_str = _cstr_to_string(msg_ptr)
                        dispose_err_msg(msg_ptr)
                    else:
                        loaded_units[unit_key] = True
            var load_ms = Float64(perf_counter_ns() - tl0) / 1e6
            var out = List[Byte](capacity=32)
            out.append(Byte(1) if ok else Byte(0))
            _push_f64(out, load_ms)
            _push_str(out, err_str)
            _send_frame(OP_LOAD_OBJ, out)

        elif op == OP_FORGET_SLOTS:
            var pos = 0
            var count = _read_u32(body, pos)
            for _ in range(count):
                var slot_id = _read_u32(body, pos)
                state.clear_slot(slot_id)
            _ = external_call["fflush", c_int](Int(0))
            var out = List[Byte](capacity=1)
            out.append(Byte(1))
            _send_frame(OP_FORGET_SLOTS, out)

        elif op == OP_SET_INPUT:
            var pos = 0
            var slot_id = _read_u32(body, pos)
            var dlen = _read_u32(body, pos)
            state.ensure_input(slot_id)
            state.inputs[slot_id] = List[Byte](Span(body)[pos : pos + dlen])
            state.input_set[slot_id] = True
            var out = List[Byte](capacity=1)
            out.append(Byte(1))
            _send_frame(OP_SET_INPUT, out)

        elif op == OP_RUN_CELL:
            var pos = 0
            var req_id = _read_u32(body, pos)
            var sym = _read_str(body, pos)
            var n_retire = _read_u32(body, pos)
            for _ in range(n_retire):
                var sid = _read_u32(body, pos)
                state.clear_slot(sid)
            _emit_mark(mark, String("start:") + String(req_id))
            state.reset_call()
            var sym_c = sym + String("\0")
            var fn_addr: Int = 0
            var lookup_err = lookup_sym(
                jit, Pointer(to=fn_addr), sym_c.as_bytes().unsafe_ptr()
            )
            keep(sym_c)
            var status: Byte = 0
            var run_ms: Float64 = 0.0
            if lookup_err != 0:
                status = 1
                var msg_ptr = get_err_msg(lookup_err)
                state.last_error = _cstr_to_string(msg_ptr)
                dispose_err_msg(msg_ptr)
            else:
                var fn_ptr = Pointer(to=fn_addr).unsafe_bitcast[CellFn]()[]
                var tc0 = perf_counter_ns()
                _ = _set_sigint(cell_sigint)
                var rc = fn_ptr(ctx_addr)
                cell_sigint = _set_sigint(noop_sigint)
                run_ms = Float64(perf_counter_ns() - tc0) / 1e6
                if rc != 0 or state.has_error:
                    status = 1
                    # Roll back any early-stored slots written by a cell that subsequently failed.
                    for i in range(len(state.touched)):
                        state.clear_slot(state.touched[i])
                    state.touched.clear()
            _emit_mark(mark, String("end:") + String(req_id))
            var out = List[Byte](capacity=128)
            out.append(status)
            _push_f64(out, run_ms)
            _push_str(out, state.last_error)
            _push_u32(out, UInt32(len(state.touched)))
            for i in range(len(state.touched)):
                var sid = state.touched[i]
                _push_u32(out, UInt32(sid))
                _push_str(out, state.slots[sid].type_name)
                _push_str(out, state.slots[sid].preview)
            out.append(Byte(state.result_kind))
            _push_bytes(out, state.result_bytes)
            _send_frame(OP_RUN_CELL, out)

        elif op == OP_STATS:
            var live_slots = 0
            for i in range(len(state.slots)):
                if state.slots[i].occupied:
                    live_slots += 1
            var out = List[Byte](capacity=12)
            _push_u32(out, UInt32(pid))
            _push_u32(out, UInt32(len(loaded_units)))
            _push_u32(out, UInt32(live_slots))
            _send_frame(OP_STATS, out)

    _ = ctx^
    _ = state^
    _ = _rt^
    _ = _art^
    _ = llvm^


def _cstr_to_string(ptr_addr: Int) -> String:
    if ptr_addr == 0:
        return String("")
    var p = Pointer[Byte, ImmUnsafeUntrackedOrigin](unsafe_from_address=ptr_addr)
    var n = 0
    while p[unsafe_offset=n] != Byte(0):
        n += 1
    return String(unsafe_from_utf8=Span[Byte](unsafe_ptr=p, length=n))
