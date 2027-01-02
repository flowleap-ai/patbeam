export interface SleepBlocker {
  start(type: 'prevent-app-suspension'): number;
  stop(id: number): void;
}

export class KeepAwake {
  private readonly workingWindowIds = new Set<number>();
  private blockerId: number | null = null;

  constructor(
    private readonly blocker: SleepBlocker,
    private readonly isEnabled: () => boolean
  ) {}

  setWindowWorking(windowId: number, working: boolean): void {
    if (working) {
      this.workingWindowIds.add(windowId);
    } else {
      this.workingWindowIds.delete(windowId);
    }
    this.refresh();
  }

  refresh(): void {
    const shouldBlock = this.workingWindowIds.size > 0 && this.isEnabled();
    if (shouldBlock && this.blockerId === null) {
      this.blockerId = this.blocker.start('prevent-app-suspension');
    } else if (!shouldBlock && this.blockerId !== null) {
      this.blocker.stop(this.blockerId);
      this.blockerId = null;
    }
  }
}
