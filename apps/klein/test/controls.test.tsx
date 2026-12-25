// @vitest-environment jsdom
import { act, createRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Button, ButtonLink, Checkbox, Disclosure, IconButton, ItemButton, Row, Segmented, SendButton, Slider, TextField, Toggle,
} from "../src/renderer/controls.js";
import { CopyButton } from "../src/renderer/copy-button.js";
import { Dialog } from "../src/renderer/dialog.js";

let mount: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  mount = document.createElement("div");
  document.body.append(mount);
  root = createRoot(mount);
});

afterEach(() => {
  act(() => root.unmount());
  mount.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("shared desktop controls", () => {
  it("submits only explicit submit actions, forwards refs and leaves links native", () => {
    const submit = vi.fn();
    const button = createRef<HTMLButtonElement>();
    const field = createRef<HTMLInputElement>();
    act(() => root.render(
      <form onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <TextField aria-label="Name" ref={field} />
        <Button ref={button}>Cancel</Button>
        <IconButton aria-label="Delete" danger>×</IconButton>
        <ItemButton kind="row">Details</ItemButton>
        <ButtonLink href="#more" size="sm">More</ButtonLink>
        <Button type="submit" variant="primary">Save</Button>
      </form>,
    ));
    const buttons = [...mount.querySelectorAll("button")];
    expect(button.current).toBe(buttons[0]);
    expect(field.current).toBe(mount.querySelector("input"));
    expect(buttons[1]!.title).toBe("Delete");
    expect(mount.querySelector("a")?.getAttribute("href")).toBe("#more");
    for (const action of buttons.slice(0, -1)) action.click();
    expect(submit).not.toHaveBeenCalled();
    buttons.at(-1)!.click();
    expect(submit).toHaveBeenCalledOnce();
  });

  it("shows a partially staged file with a native mixed checkbox", () => {
    const change = vi.fn();
    const stage = (checked: boolean, partly: boolean) => act(() => root.render(
      <Checkbox aria-label="Stage" checked={checked} indeterminate={partly} onChange={change} />,
    ));
    stage(false, true);
    const input = mount.querySelector("input")!;
    expect(input.indeterminate).toBe(true);
    act(() => input.click());
    expect(change).toHaveBeenCalledOnce();
    stage(true, false);
    expect(input.indeterminate).toBe(false);
    expect(input.checked).toBe(true);
  });

  it("keeps aria-disabled choices focusable without allowing activation, propagation or submit", () => {
    const unexpected = vi.fn();
    act(() => root.render(
      <form onClick={unexpected} onSubmit={unexpected}>
        <Button aria-disabled type="submit" onClick={unexpected}>Saving…</Button>
        <IconButton aria-disabled="true" aria-label="Retry" onClick={unexpected} />
        <ItemButton kind="trigger" aria-disabled onClick={unexpected}>Offline</ItemButton>
      </form>,
    ));
    for (const choice of mount.querySelectorAll("button")) {
      choice.focus();
      expect(document.activeElement).toBe(choice);
      choice.click();
    }
    expect(unexpected).not.toHaveBeenCalled();
  });

  it("names Send and Stop and preserves the circular action across state changes", () => {
    const send = vi.fn();
    const stop = vi.fn();
    act(() => root.render(<SendButton compact disabled onClick={send} />));
    const button = mount.querySelector("button")!;
    expect(button.getAttribute("aria-label")).toBe("Send");
    expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    button.click();
    expect(send).not.toHaveBeenCalled();
    act(() => root.render(<SendButton stop onClick={stop} />));
    expect(mount.querySelector("button")).toBe(button);
    expect(button.getAttribute("aria-label")).toBe("Stop");
    expect(button.querySelector(".stop-dot")).not.toBeNull();
    button.click();
    expect(stop).toHaveBeenCalledOnce();
  });

  it("associates each setting and its hint with its own switch", () => {
    const change = vi.fn();
    act(() => root.render(
      <>
        <Row title="Notifications" hint="Show alerts">
          {(label) => <Toggle {...label} checked onChange={change} />}
        </Row>
        <Row title="Background">
          {(label) => <Toggle {...label} checked={false} onChange={change} />}
        </Row>
      </>,
    ));
    const [alerts, background] = mount.querySelectorAll<HTMLButtonElement>('[role="switch"]');
    const label = (id: string | null) => document.getElementById(id!)?.textContent;
    expect(label(alerts!.getAttribute("aria-labelledby"))).toBe("Notifications");
    expect(label(alerts!.getAttribute("aria-describedby"))).toBe("Show alerts");
    expect(label(background!.getAttribute("aria-labelledby"))).toBe("Background");
    expect(background!.hasAttribute("aria-describedby")).toBe(false);
    alerts!.click();
    background!.click();
    expect(change.mock.calls).toEqual([[false], [true]]);
  });

  it("gives the group one tab stop and skips disabled options, including at wraparound", () => {
    function Choices() {
      const [value, setValue] = useState("b");
      return <Segmented aria-label="Choice" value={value} onChange={setValue} options={[
        { label: "A", value: "a" }, { label: "B", value: "b", disabled: true }, { label: "C", value: "c" },
      ]} />;
    }
    act(() => root.render(<Choices />));
    const buttons = [...mount.querySelectorAll("button")];
    const tabStops = () => buttons.filter((b) => b.tabIndex === 0);
    expect(tabStops()).toEqual([buttons[0]]);
    buttons[0]!.focus();
    for (const [key, to] of [["ArrowRight", 2], ["ArrowDown", 0], ["ArrowLeft", 2], ["Home", 0], ["End", 2]] as const) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      act(() => { document.activeElement!.dispatchEvent(event); });
      expect(event.defaultPrevented).toBe(true);
      expect(tabStops()).toEqual([buttons[to]]);
      expect(document.activeElement).toBe(buttons[to]);
      expect(buttons[to]!.getAttribute("aria-checked")).toBe("true");
    }
  });

  it("keeps closed disclosure content mounted and computes slider fill from both bounds", () => {
    const change = vi.fn();
    act(() => root.render(
      <Disclosure title="Filters">
        <Slider aria-label="Amount" min={-10} max={30} value={0} onChange={change} />
      </Disclosure>,
    ));
    const details = mount.querySelector("details")!;
    const slider = details.querySelector("input")!;
    expect(details.open).toBe(false);
    expect(slider.style.getPropertyValue("--fill")).toBe("25%");
    details.querySelector("summary")!.click();
    expect(details.open).toBe(true);
    expect(details.querySelector("input")).toBe(slider);
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(slider, "6");
      slider.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(change).toHaveBeenCalledWith(6);
  });

  it("requests a secret only on click, reports failures without leaking data and resets feedback", async () => {
    const read = vi.fn().mockResolvedValue("private value");
    const write = vi.fn().mockRejectedValueOnce(new Error("private error")).mockResolvedValue(true);
    act(() => root.render(<CopyButton label="Copy token" text={read} write={write} />));
    const button = mount.querySelector("button")!;
    expect(read).not.toHaveBeenCalled();
    await act(async () => button.click());
    expect(write).toHaveBeenCalledWith("private value");
    expect(mount.querySelector('[role="status"]')?.textContent).toBe("Copy failed");
    expect(mount.innerHTML).not.toContain("private");
    await act(async () => button.click());
    expect(button.title).toBe("Copied");
    expect(mount.querySelector('[role="status"]')?.textContent).toBe("Copied");
    act(() => vi.advanceTimersByTime(1700));
    expect(button.title).toBe("Copy token");
  });

  it("does not dismiss a dialog when a selection starts inside and ends on the backdrop", () => {
    const close = vi.fn();
    act(() => root.render(<Dialog aria-label="Edit" onClose={close}><TextField aria-label="Text" /></Dialog>));
    const backdrop = mount.querySelector(".overlay")!;
    const field = mount.querySelector("input")!;
    const pointerDown = () => new MouseEvent("pointerdown", { bubbles: true });
    const click = () => new MouseEvent("click", { detail: 1, bubbles: true });
    field.dispatchEvent(pointerDown());
    backdrop.dispatchEvent(click());
    expect(close).not.toHaveBeenCalled();
    backdrop.dispatchEvent(pointerDown());
    backdrop.dispatchEvent(click());
    expect(close).toHaveBeenCalledOnce();
  });
});
