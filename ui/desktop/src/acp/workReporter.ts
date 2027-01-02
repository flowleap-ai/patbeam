import { hasWorkingAcpSession, subscribeToAcpSessionWork } from './chatSessionStore';
import { acpListSchedules } from './schedules';

const SCHEDULE_POLL_INTERVAL_MS = 30_000;

// Scheduled runs belong to the server and send this window no session updates, so they are polled.
export function startWorkReporter(): () => void {
  let sessionsWorking = hasWorkingAcpSession();
  let schedulesWorking = false;
  let reported = false;
  let polling = false;
  let stopped = false;

  const report = () => {
    const working = sessionsWorking || schedulesWorking;
    if (working !== reported) {
      reported = working;
      window.electron.setWorkRunning(working);
    }
  };

  const pollSchedules = async () => {
    if (polling) return;
    polling = true;
    try {
      const enabled = await window.electron.getWakelockState();
      const running = enabled && (await acpListSchedules()).some((job) => job.currentlyRunning);
      if (stopped) return;
      schedulesWorking = running;
    } catch {
      if (stopped) return;
      schedulesWorking = false;
    } finally {
      polling = false;
    }
    report();
  };

  const unsubscribe = subscribeToAcpSessionWork((working) => {
    sessionsWorking = working;
    report();
  });
  const timer = setInterval(() => void pollSchedules(), SCHEDULE_POLL_INTERVAL_MS);
  report();

  return () => {
    stopped = true;
    unsubscribe();
    clearInterval(timer);
    if (reported) window.electron.setWorkRunning(false);
  };
}
