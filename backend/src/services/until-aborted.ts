/**
 * Settle with `work`, or reject as soon as the signal aborts, whichever is first. `work` can't be
 * stopped, only no longer waited for, so whatever it does later is handled here: a rejection
 * nobody handles ends the whole process.
 */
export async function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  work.catch(() => undefined); // before anything here can throw
  signal.throwIfAborted();
  let stop: () => void = () => undefined;
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener("abort", stop, { once: true });
  });
  return Promise.race([work, aborted]).finally(() => signal.removeEventListener("abort", stop));
}
