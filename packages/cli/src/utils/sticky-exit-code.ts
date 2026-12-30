/**
 * The exit code rule of the `levr` binary, in one place so that the entry
 * point and the handler tests share it — [issue:internal].
 *
 * Stricli's `run()` overwrites `process.exitCode` with its own code once a
 * handler returns, so `src/bin/cli.ts` hands handlers a proxy of `process`
 * that remembers the last NON-ZERO exit code written, and puts it back
 * afterwards. A zero is not remembered: it cannot be told apart from the zero
 * Stricli itself writes through the same proxy when the handler is done.
 *
 * The consequence every handler must respect: **a failing exit code sticks.**
 * A handler that writes 1 "until proven otherwise" and 0 on success exits 1
 * every time. Write a non-zero exit code only on a path that fails.
 *
 * `levr gates judge` broke this rule in 0.16.0: it wrote 1 first and 0 on a
 * recorded PASS, so the published command exited 1 after a pass. Its tests
 * used a plain object as `process`, on which the later 0 simply won, and
 * passed. A test context built with `stickyExitCode` exits as the binary does.
 */
export interface StickyExitCode<P extends object> {
  /** Hand this to the handlers (and to Stricli) in place of `process`. */
  readonly process: P;
  /** The last non-zero exit code written through `process`, if any. */
  readonly failed: () => number | undefined;
}

export function stickyExitCode<P extends object>(target: P): StickyExitCode<P> {
  let failed: number | undefined;
  const proxy = new Proxy(target, {
    set(obj, prop, value: unknown) {
      if (prop === 'exitCode' && typeof value === 'number' && value !== 0) {
        failed = value;
      }
      return Reflect.set(obj, prop, value);
    },
  });
  return { process: proxy, failed: () => failed };
}
