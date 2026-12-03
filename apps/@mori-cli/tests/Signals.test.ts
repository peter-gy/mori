import { describe, expect, it } from "vite-plus/test";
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
