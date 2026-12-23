import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { untilAborted } from "../services/until-aborted";

/** A rejection nobody handles ends the backend (Node's default), so these watch for one. */
describe("untilAborted", () => {
  const unhandled: unknown[] = [];
  const note = (reason: unknown) => void unhandled.push(reason);
  beforeEach(() => {
    unhandled.length = 0;
    process.on("unhandledRejection", note);
  });
  afterEach(() => void process.off("unhandledRejection", note));
  const later = (error: Error) => new Promise<never>((_, reject) => setTimeout(() => reject(error), 5));
  const settled = () => new Promise((r) => setTimeout(r, 30));
  const gone = new Error("the client left");

  it("already aborted, and the work fails later: only the abort is reported", async () => {
    await expect(untilAborted(later(new Error("database down")), AbortSignal.abort(gone))).rejects.toBe(gone);
    await settled();
    expect(unhandled).toEqual([]);
  });

  it("aborted while waiting, and the work fails after that", async () => {
    const controller = new AbortController();
    const waiting = untilAborted(later(new Error("database down")), controller.signal);
    controller.abort(gone);
    await expect(waiting).rejects.toBe(gone);
    await settled();
    expect(unhandled).toEqual([]);
  });

  it("otherwise passes on what the work does, and an abort after that changes nothing", async () => {
    const controller = new AbortController();
    await expect(untilAborted(Promise.resolve(7), controller.signal)).resolves.toBe(7);
    const failed = new Error("runner down");
    await expect(untilAborted(later(failed), controller.signal)).rejects.toBe(failed);
    controller.abort(gone);
    await settled();
    expect(unhandled).toEqual([]);
  });
});
