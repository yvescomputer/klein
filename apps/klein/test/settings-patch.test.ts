import { describe, expect, it, vi } from "vitest";
import { changedFields, createSettingsFlusher, mergeSettingsPatch, patchDelta, type SettingsPatch } from "../src/renderer/settings-patch.js";
import { DEFAULT_SETTINGS, type Settings } from "../src/shared/ipc.js";

describe("settings patches", () => {
  it("merge nested settings field by field", () => {
    const next = mergeSettingsPatch(DEFAULT_SETTINGS, { backdrop: { strength: 0.5 }, theme: "dark" });
    expect(next.backdrop).toEqual({ ...DEFAULT_SETTINGS.backdrop, strength: 0.5 });
    expect(next.theme).toBe("dark");
    const pending = mergeSettingsPatch<SettingsPatch>({ backdrop: { strength: 0.5 } }, { backdrop: { dim: 0.2 } });
    expect(pending).toEqual({ backdrop: { strength: 0.5, dim: 0.2 } });
    expect(mergeSettingsPatch<SettingsPatch>({}, { computer: { watchWorkspace: 9 } })).toEqual({
      computer: { watchWorkspace: 9 },
    });
  });

  it("send only the backdrop fields that moved", () => {
    const before = DEFAULT_SETTINGS.backdrop;
    expect(changedFields(before, { ...before, strength: 0.9 })).toEqual({ strength: 0.9 });
    expect(changedFields(before, { ...before })).toEqual({});
  });

  it("go out one save at a time, never sending a field twice, and come back on failure", async () => {
    const saves: { patch: SettingsPatch; settle: (ok: boolean) => void }[] = [];
    const onSaved = vi.fn();
    const flusher = createSettingsFlusher({
      send: (patch) =>
        new Promise<Settings>((resolve, reject) =>
          saves.push({ patch, settle: (ok) => (ok ? resolve(mergeSettingsPatch(DEFAULT_SETTINGS, patch)) : reject(new Error("disk"))) }),
        ),
      onSaved,
    });
    flusher.queue({ backdrop: { strength: 0.5 } });
    const first = flusher.flush();
    // Changed while the first save is out; the backdrop timer and the settings timer both flush.
    flusher.queue({ backdrop: { dim: 0.3 } });
    const second = flusher.flush();
    const third = flusher.flush();
    expect(saves.map((save) => save.patch)).toEqual([{ backdrop: { strength: 0.5 } }]);
    // Main's settings don't show either yet: a paired device's update now must not drop them.
    expect(flusher.unsaved()).toEqual({ backdrop: { strength: 0.5, dim: 0.3 } });
    saves[0]!.settle(true);
    await first;
    await Promise.resolve();
    await Promise.resolve();
    // strength went out once; only dim follows.
    expect(saves.map((save) => save.patch)).toEqual([{ backdrop: { strength: 0.5 } }, { backdrop: { dim: 0.3 } }]);
    // That save fails: its change goes back in the queue, under anything newer.
    flusher.queue({ pet: { size: "large" } });
    saves[1]!.settle(false);
    await expect(second).rejects.toThrow("disk");
    await Promise.resolve();
    await Promise.resolve();
    // The flush still waiting in line sends it again, with the newer change, once.
    expect(saves.map((save) => save.patch)).toEqual([
      { backdrop: { strength: 0.5 } },
      { backdrop: { dim: 0.3 } },
      { backdrop: { dim: 0.3 }, pet: { size: "large" } },
    ]);
    saves[2]!.settle(true);
    await third;
    expect(flusher.unsaved()).toEqual({});
    expect(onSaved).toHaveBeenCalledTimes(2);
  });

  it("queue only the fields a whole nested object actually changes", () => {
    const pet = { ...DEFAULT_SETTINGS.pet };
    expect(patchDelta(DEFAULT_SETTINGS, { pet })).toEqual({});
    expect(patchDelta(DEFAULT_SETTINGS, { pet: { ...pet, size: pet.size === "large" ? "small" : "large" }, theme: "dark" })).toEqual({
      pet: { size: pet.size === "large" ? "small" : "large" },
      theme: "dark",
    });
  });
});
