// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { WorkspaceSwitcher } from "../src/renderer/remote-workspace.js";

it("switches computers and keeps the local mobile server controls separate", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const onSelect = vi.fn();
  const onStopMobile = vi.fn();
  const onManageMobile = vi.fn();
  const render = (scope: string) => act(() => root.render(
    <WorkspaceSwitcher
      connections={[
        { id: "local", kind: "local", label: "Desktop", status: "connected" },
        { id: "mac", kind: "remote", label: "Studio Mac", status: "reconnecting" },
      ]}
      scope={scope}
      onSelect={onSelect}
      onManageConnections={vi.fn()}
      mobile={{ running: true, phones: 1 }}
      onManageMobile={onManageMobile}
      onStopMobile={onStopMobile}
    />,
  ));
  const choose = (label: string) => {
    act(() => host.querySelector<HTMLButtonElement>(".toolbar-switcher")!.click());
    const item = Array.from(host.querySelectorAll<HTMLButtonElement>(".menu-item")).find(b => b.textContent?.startsWith(label));
    act(() => item!.click());
    expect(host.querySelector(".menu")).toBeNull();
  };
  try {
    render("local");
    expect(host.querySelector(".workspace-switcher-label")?.textContent).toBe("Local");
    choose("Studio Mac");
    expect(onSelect).toHaveBeenCalledWith("mac");
    render("mac");
    expect(host.querySelector(".workspace-switcher-label")?.textContent).toBe("Studio Mac");
    expect(host.querySelector(".conn-dot")?.getAttribute("data-status")).toBe("reconnecting");
    choose("Mobile access on this computer");
    choose("Stop mobile server");
    expect(onManageMobile).toHaveBeenCalledOnce();
    expect(onStopMobile).toHaveBeenCalledOnce();
    expect(onSelect).toHaveBeenCalledOnce();
    choose("This computer");
    expect(onSelect).toHaveBeenLastCalledWith("local");
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
