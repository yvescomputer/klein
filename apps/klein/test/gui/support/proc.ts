import { isRunning, type ProcessRef } from "@klein-kit/computer";

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function signal(pid: number, sig: NodeJS.Signals): void {
  try {
    process.kill(pid, sig);
  } catch {
    // Already gone.
  }
}

/** SIGTERM, then SIGKILL after `graceMs`. Checks each process again first, so a recycled pid is never signalled. */
export async function terminateProcesses(refs: readonly ProcessRef[], graceMs: number): Promise<void> {
  const signalRunning = async (sig: NodeJS.Signals) => {
    for (const ref of refs) if (await isRunning(ref)) signal(ref.pid, sig);
  };
  await signalRunning("SIGTERM");
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline && (await Promise.all(refs.map((ref) => isRunning(ref)))).includes(true)) await sleep(25);
  await signalRunning("SIGKILL");
}
