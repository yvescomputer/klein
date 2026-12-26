// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ConnectionInfo, MobileStatus } from "../src/shared/ipc.js";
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

it("says how the computer and mobile access are doing in its name, without a phone icon", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const show = (mobile: MobileStatus, remote?: Partial<ConnectionInfo>) => {
    act(() => root.render(
      <WorkspaceSwitcher
        connections={[
          { id: "local", kind: "local", label: "Desktop", status: "connected" },
          { id: "mac", kind: "remote", label: "Studio Mac", status: "connected", ...remote },
        ]}
        scope={remote ? "mac" : "local"}
        onSelect={vi.fn()}
        onManageConnections={vi.fn()}
        mobile={mobile}
        onManageMobile={vi.fn()}
        onStopMobile={vi.fn()}
      />,
    ));
    return {
      name: host.querySelector(".toolbar-switcher")?.getAttribute("aria-label"),
      phoneIcon: host.querySelector(".ki-smartphone") !== null,
      computerDot: host.querySelector(".conn-dot")?.getAttribute("data-status"),
    };
  };
  try {
    expect(show({ running: false })).toEqual({ name: "Switch computer, Local", phoneIcon: false, computerDot: undefined });
    expect(show({ running: true, phones: 0 })).toMatchObject({ name: "Switch computer, Local, mobile access on", phoneIcon: false });
    expect(show({ running: true, phones: 2 })).toMatchObject({ name: "Switch computer, Local, mobile access on, 2 devices connected", phoneIcon: false });
    expect(show({ running: false, waiting: "Tailscale is off" })).toMatchObject({ name: "Switch computer, Local, mobile access waiting", phoneIcon: false });
    expect(show({ running: true, portMoved: { saved: 1, port: 2 } })).toMatchObject({ name: "Switch computer, Local, mobile access needs attention", phoneIcon: false });
    expect(show({ running: false }, {})).toMatchObject({ name: "Switch computer, Studio Mac", computerDot: "connected" });
    expect(show({ running: false }, { status: "reconnecting" })).toMatchObject({ name: "Switch computer, Studio Mac, Reconnecting…", computerDot: "reconnecting" });
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
