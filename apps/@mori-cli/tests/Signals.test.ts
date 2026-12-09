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
});
