// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useRemoteScope } from "../src/renderer/remote-scope.js";
import type { ConnectionStatus } from "../src/shared/ipc.js";

it("asks another computer once when it comes into view and when it connects, never as it fails", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const load = vi.fn(async () => undefined);
  const Scope = ({ id, status }: { id: string; status?: ConnectionStatus }) => { useRemoteScope(id, status, load); return null; };
  const root = createRoot(document.createElement("div"));
  const show = (id: string, status?: ConnectionStatus) => act(() => root.render(<Scope id={id} {...(status && { status })} />));
  show("local", "connected");
  expect(load).not.toHaveBeenCalled();
  // Out of reach: looking at it tries once, and each failed attempt changes its state.
  show("studio", "closed");
  for (let attempt = 0; attempt < 5; attempt += 1) { show("studio", "connecting"); show("studio", "closed"); }
  show("studio", "blocked");
  expect(load).toHaveBeenCalledExactlyOnceWith("studio");
  show("studio", "connected");
  show("studio", "reconnecting");
  show("studio", "connected");
  expect(load).toHaveBeenCalledTimes(3);
  // Coming back to it asks again.
  show("local", "connected");
  show("studio", "closed");
  expect(load).toHaveBeenCalledTimes(4);
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
