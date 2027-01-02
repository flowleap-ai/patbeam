import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KeepAwake } from './keepAwake';

describe('KeepAwake', () => {
  let enabled: boolean;
  let nextId: number;
  const active = new Set<number>();
  const blocker = {
    start: vi.fn(() => {
      active.add(nextId);
      return nextId++;
    }),
    stop: vi.fn((id: number) => {
      active.delete(id);
    }),
  };
  let keepAwake: KeepAwake;

  beforeEach(() => {
    enabled = true;
    nextId = 0;
    active.clear();
    vi.clearAllMocks();
    keepAwake = new KeepAwake(blocker, () => enabled);
  });

  it('blocks sleep only while a window is working', () => {
    expect(active.size).toBe(0);
    keepAwake.setWindowWorking(1, true);
    expect(blocker.start).toHaveBeenCalledWith('prevent-app-suspension');
    expect(active.size).toBe(1);
    keepAwake.setWindowWorking(1, false);
    expect(active.size).toBe(0);
  });

  it('holds one blocker until the last working window finishes', () => {
    keepAwake.setWindowWorking(1, true);
    keepAwake.setWindowWorking(2, true);
    expect(blocker.start).toHaveBeenCalledTimes(1);
    keepAwake.setWindowWorking(1, false);
    expect(active.size).toBe(1);
    keepAwake.setWindowWorking(2, false);
    expect(active.size).toBe(0);
  });

  it('applies a setting change to work that is already running', () => {
    enabled = false;
    keepAwake.setWindowWorking(1, true);
    expect(active.size).toBe(0);
    enabled = true;
    keepAwake.refresh();
    expect(active.size).toBe(1);
    enabled = false;
    keepAwake.refresh();
    expect(active.size).toBe(0);
  });
});
