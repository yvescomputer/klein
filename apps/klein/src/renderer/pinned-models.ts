import { createContext, useContext } from "react";
import type { ProviderId } from "@klein-kit/core";
import type { PinnedModel } from "../shared/ipc.js";

export interface PinnedModels {
  /** In the order they were pinned, whichever agent runs them. */
  pinned: readonly PinnedModel[];
  toggle: (provider: ProviderId, model: string) => void;
}

/** The models kept at the top of the model menu; App saves them with the settings. */
export const PinnedModelsContext = createContext<PinnedModels>({ pinned: [], toggle: () => undefined });

export const usePinnedModels = (): PinnedModels => useContext(PinnedModelsContext);

const same = (a: PinnedModel, provider: ProviderId, model: string) => a.provider === provider && a.model === model;

export const isPinned = (pinned: readonly PinnedModel[], provider: ProviderId, model: string): boolean =>
  pinned.some((entry) => same(entry, provider, model));

/** Without the model if it was pinned, else with it at the end. */
export const togglePinned = (pinned: readonly PinnedModel[], provider: ProviderId, model: string): PinnedModel[] =>
  isPinned(pinned, provider, model) ? pinned.filter((entry) => !same(entry, provider, model)) : [...pinned, { provider, model }];
