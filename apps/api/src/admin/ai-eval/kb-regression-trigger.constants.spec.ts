import {
  KB_REGRESSION_TRIGGER_INFLIGHT_STATUSES,
  KB_REGRESSION_TRIGGER_STATUSES,
  KB_REGRESSION_TRIGGER_TERMINAL_STATUSES,
  activeKeyFor,
  isTerminalTriggerStatus,
} from './kb-regression-trigger.constants';

const TARGET = 'https://api.example.com/api';

describe('kb-regression-trigger constants', () => {
  it('defines the full state machine', () => {
    expect(KB_REGRESSION_TRIGGER_STATUSES).toEqual([
      'PENDING',
      'DISPATCHED',
      'RUNNING',
      'SUCCEEDED',
      'FAILED',
    ]);
  });

  it('treats only SUCCEEDED and FAILED as terminal', () => {
    expect(KB_REGRESSION_TRIGGER_TERMINAL_STATUSES).toEqual([
      'SUCCEEDED',
      'FAILED',
    ]);
    for (const status of KB_REGRESSION_TRIGGER_STATUSES) {
      expect(isTerminalTriggerStatus(status)).toBe(
        status === 'SUCCEEDED' || status === 'FAILED',
      );
    }
  });

  it('keeps every non-terminal status in flight', () => {
    const inflight = new Set<string>(KB_REGRESSION_TRIGGER_INFLIGHT_STATUSES);
    for (const status of KB_REGRESSION_TRIGGER_STATUSES) {
      expect(inflight.has(status)).toBe(!isTerminalTriggerStatus(status));
    }
  });

  it('holds the active key only while in flight', () => {
    for (const status of KB_REGRESSION_TRIGGER_STATUSES) {
      expect(activeKeyFor(status, TARGET)).toBe(
        isTerminalTriggerStatus(status) ? null : TARGET,
      );
    }
  });
});
