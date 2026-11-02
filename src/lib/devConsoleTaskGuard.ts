/**
 * Dev-only: take `console.createTask` away from React's development build.
 *
 * ## What happened (2026-10-18, and once before on 2026-09-19)
 *
 * The wallet's renderer died after 7 h 06 min with `STATUS_BREAKPOINT`
 * (`0x80000003`), inside V8, and left a black window. The Crashpad dump's
 * stack, innermost first:
 *
 *     v8::internal::Factory::CopyJSObject          <- the int3
 *     v8::internal::(anonymous)::InstantiateObject
 *     v8::ObjectTemplate::NewInstance
 *     v8_inspector::V8Console::createTask
 *     ... Builtins_CallApiCallbackOptimizedNoProfiling
 *
 * The 2026-09-19 renderer dump (a different Edge build, 153 against 155)
 * stops in the same function, `CopyJSObject`. Both were `tauri dev` sessions.
 *
 * The only caller of `console.createTask` in this app is React's development
 * build: `react-jsx-dev-runtime.development.js` reads it at module load and
 * calls it for every element it creates, so the call sits on the hottest path
 * in the renderer for the whole session. A production build never calls it.
 *
 * ## What this does
 *
 * Hides `console.createTask` before React is evaluated. React 19.2 checks
 * `console.createTask ? console.createTask : () => null` once, at import, so
 * the guard must run first. Without it React keeps its Error-stack owner
 * stacks (the component stack in warnings) and loses only DevTools' async
 * "ignore list" task tagging.
 *
 * This is a MITIGATION, not a proven root cause: the dump shows where V8 gave
 * up, not why. It removes the path both known crashes were on. If renderers
 * still die, `webview-process-failed.jsonl` (see `webview_recovery.rs`) will
 * say so and this guard is not the answer.
 *
 * Opt out to use async stack traces in DevTools:
 * `localStorage["pwnda-dev-console-createtask"] = "1"`, then reload.
 */

type ConsoleWithTask = { createTask?: unknown };

/** Whether the operator asked to keep `console.createTask` (DevTools sessions). */
export function consoleCreateTaskWanted(
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): boolean {
  try {
    return storage?.getItem("pwnda-dev-console-createtask") === "1";
  } catch {
    return false;
  }
}

/**
 * Hide `createTask` on `target`. Returns a restore function (tests; never
 * needed at runtime). Does nothing when there is no `createTask` to hide.
 */
export function disableConsoleCreateTask(
  target: ConsoleWithTask = globalThis.console as ConsoleWithTask,
): () => void {
  if (!target || typeof target.createTask !== "function") return () => {};
  const original = target.createTask;
  Object.defineProperty(target, "createTask", {
    value: undefined,
    writable: true,
    configurable: true,
    enumerable: false,
  });
  return () => {
    Object.defineProperty(target, "createTask", {
      value: original,
      writable: true,
      configurable: true,
      enumerable: false,
    });
  };
}

// Import side effect, DEV only: `import.meta.env.DEV` is statically false in a
// production build, so the whole body is dead-code-eliminated there.
if (import.meta.env.DEV && !consoleCreateTaskWanted()) {
  disableConsoleCreateTask();
}
