import { Effect } from "effect";
import * as NodeTimers from "node:timers/promises";
import { describe, expect, it, vi } from "vite-plus/test";
import * as Signals from "../src/Signals.ts";

const listening = () =>
  process.listenerCount("SIGINT") + process.listenerCount("SIGTERM");

describe("shutdown", () => {
  it("installs no handlers for a wait already abandoned", () => {
    const before = listening();

    void Signals.shutdown(AbortSignal.abort());

    expect(listening()).toBe(before);
  });

  it("removes its handlers once its wait is abandoned", () => {
    const before = listening();
    const abandon = new AbortController();

    void Signals.shutdown(abandon.signal);
    expect(listening()).toBe(before + 2);
    abandon.abort();

    expect(listening()).toBe(before);
  });
});

describe("a repeated signal", () => {
  it("changes nothing until the shutdown takes long, and then ends the process", async () => {
    const before = listening();
    const kill = vi.spyOn(process, "kill").mockReturnValue(true);
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    const done = new AbortController();

    try {
      const first = Signals.shutdown(done.signal);
      process.emit("SIGTERM", "SIGTERM");
      expect(await first).toBe("SIGTERM");
      now.mockReturnValue(1400);
      process.emit("SIGINT", "SIGINT");
      expect(kill).not.toHaveBeenCalled();
      expect(listening()).toBe(before + 2);

      now.mockReturnValue(1500);
      process.emit("SIGINT", "SIGINT");
      // With its handlers gone, the process ends by the signal it sends itself.
      expect(kill).toHaveBeenCalledExactlyOnceWith(process.pid, "SIGINT");
      expect(listening()).toBe(before);
    } finally {
      done.abort();
      kill.mockRestore();
      now.mockRestore();
    }
  });
});

describe("scheduleShutdownFeedback", () => {
  it("stays silent when canceled before the delay elapses", async () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const cancel = Signals.scheduleShutdownFeedback(25);
    cancel();
    await NodeTimers.setTimeout(50);
    expect(write).not.toHaveBeenCalled();
    write.mockRestore();
  });

  it("writes a notice to stderr when teardown exceeds the delay", async () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const cancel = Signals.scheduleShutdownFeedback(15);
    await NodeTimers.setTimeout(40);
    cancel();
    expect(write).toHaveBeenCalledTimes(1);
    expect(String(write.mock.calls[0]?.[0])).toContain("Shutting down...");
    write.mockRestore();
  });

  it("names the work a stop waits for, while it is under way", async () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const notice = async () => {
      write.mockClear();
      const cancel = Signals.scheduleShutdownFeedback(1);
      await NodeTimers.setTimeout(20);
      cancel();
      return String(write.mock.calls[0]?.[0]);
    };

    const during = await Effect.runPromise(
      Signals.naming("the examples are written", Effect.promise(notice)),
    );
    const after = await notice();

    expect(during).toContain("Shutting down once the examples are written...");
    expect(after).toContain("Shutting down...");
    write.mockRestore();
  });
});
