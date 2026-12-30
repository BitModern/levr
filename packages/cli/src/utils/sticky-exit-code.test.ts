import { describe, expect, it } from 'vitest';
import { stickyExitCode } from './sticky-exit-code.js';

describe('stickyExitCode', () => {
  it('remembers nothing while only zero is written', () => {
    const target: { exitCode?: number } = {};
    const sticky = stickyExitCode(target);
    sticky.process.exitCode = 0;
    expect(sticky.failed()).toBeUndefined();
    expect(target.exitCode).toBe(0);
  });

  it('remembers a failing exit code', () => {
    const target: { exitCode?: number } = {};
    const sticky = stickyExitCode(target);
    sticky.process.exitCode = 2;
    expect(sticky.failed()).toBe(2);
    expect(target.exitCode).toBe(2);
  });

  it('keeps a failing exit code when a zero is written after it', () => {
    // The zero is what Stricli writes once the handler returns; a handler's
    // own zero looks the same, so it cannot take a failure back either.
    const target: { exitCode?: number } = {};
    const sticky = stickyExitCode(target);
    sticky.process.exitCode = 1;
    sticky.process.exitCode = 0;
    expect(sticky.failed()).toBe(1);
    expect(target.exitCode).toBe(0);
  });

  it('remembers the last of several failing exit codes', () => {
    const target: { exitCode?: number } = {};
    const sticky = stickyExitCode(target);
    sticky.process.exitCode = 1;
    sticky.process.exitCode = 3;
    expect(sticky.failed()).toBe(3);
  });

  it('passes every other property through', () => {
    const target: { exitCode?: number; title?: string } = {};
    const sticky = stickyExitCode(target);
    sticky.process.title = 'levr';
    expect(target.title).toBe('levr');
    expect(sticky.failed()).toBeUndefined();
  });
});
