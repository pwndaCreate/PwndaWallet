import { describe, expect, it } from "vitest";
import { consoleCreateTaskWanted, disableConsoleCreateTask } from "./devConsoleTaskGuard";

/**
 * React 19.2's development build evaluates
 * `console.createTask ? console.createTask : () => null` once at import. The
 * guard works only if it has removed the function BEFORE that line runs, so
 * the contract pinned here is "after the guard, a truthiness check on
 * createTask is false", which is exactly what React tests.
 */
describe("disableConsoleCreateTask", () => {
  it("makes React's `console.createTask ? ... : ...` check take the fallback", () => {
    const fake: { createTask?: unknown } = { createTask: () => ({ run: (f: () => void) => f() }) };
    expect(fake.createTask ? "uses createTask" : "fallback").toBe("uses createTask");
    const restore = disableConsoleCreateTask(fake);
    expect(fake.createTask ? "uses createTask" : "fallback").toBe("fallback");
    restore();
    expect(typeof fake.createTask).toBe("function");
  });

  it("is a no-op where the runtime has no createTask", () => {
    const fake: { createTask?: unknown } = {};
    const restore = disableConsoleCreateTask(fake);
    expect("createTask" in fake).toBe(false);
    restore();
    expect("createTask" in fake).toBe(false);
  });

  it("works on a non-writable, configurable property, as the inspector installs it", () => {
    const fake: { createTask?: unknown } = {};
    Object.defineProperty(fake, "createTask", { value: () => null, writable: false, configurable: true });
    const restore = disableConsoleCreateTask(fake);
    expect(fake.createTask).toBeUndefined();
    restore();
    expect(typeof fake.createTask).toBe("function");
  });
});

describe("consoleCreateTaskWanted", () => {
  it("is opt-in, and false when storage throws", () => {
    expect(consoleCreateTaskWanted({ getItem: () => null })).toBe(false);
    expect(consoleCreateTaskWanted({ getItem: () => "1" })).toBe(true);
    expect(
      consoleCreateTaskWanted({
        getItem: () => {
          throw new Error("blocked");
        },
      }),
    ).toBe(false);
  });
});
