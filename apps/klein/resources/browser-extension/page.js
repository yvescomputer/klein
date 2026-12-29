// What the Klein extension runs inside a page: a classic script injected into
// the extension's isolated world (never the page's own), defining
// globalThis.__klein once per document. The service worker calls its methods
// with chrome.scripting.executeScript. It reads the page (interactive
// elements with refs like r12, the page's text), finds where an element is so
// the worker can click it with real input, and does what needs no real input:
// focusing, scrolling, choosing an option.
//
// Refs stay with their element for the life of the document, so a ref from an
// earlier read still works once the page has changed around it; a new page
// (navigation) starts over, and an old ref then fails as stale.

(() => {
  if (globalThis.__klein?.version === 4) return;

  /** ref -> WeakRef<Element> */
  const refs = new Map();
  /** Element -> ref */
  const ids = new WeakMap();
  let next = 1;
  let rev = 0;

  const INTERACTIVE = [
    "a[href]",
    "button",
    "input:not([type=hidden])",
    "select",
    "textarea",
    "summary",
    "[contenteditable='']",
    "[contenteditable='true']",
    "[contenteditable='plaintext-only']",
    "[role=button]",
    "[role=link]",
    "[role=checkbox]",
    "[role=radio]",
    "[role=switch]",
    "[role=tab]",
    "[role=menuitem]",
    "[role=menuitemcheckbox]",
    "[role=menuitemradio]",
    "[role=option]",
    "[role=combobox]",
    "[role=textbox]",
    "[role=searchbox]",
    "[role=slider]",
    "[role=spinbutton]",
    "[role=treeitem]",
    "[role=gridcell][tabindex]",
    "[role=row][tabindex]",
    "[tabindex]:not([tabindex='-1'])",
    "[onclick]",
  ].join(",");

  const IMPLICIT_INPUT_ROLE = {
    button: "button",
    submit: "button",
    reset: "button",
    image: "button",
    checkbox: "checkbox",
    radio: "radio",
    range: "slider",
    number: "spinbutton",
    search: "searchbox",
    file: "file",
    color: "button",
  };

  function* walk(root) {
    for (const element of root.querySelectorAll("*")) {
      yield element;
      if (element.shadowRoot) yield* walk(element.shadowRoot);
    }
  }

  function refOf(element) {
    let ref = ids.get(element);
    if (!ref) {
      ref = `r${next++}`;
      ids.set(element, ref);
      refs.set(ref, new WeakRef(element));
    }
    return ref;
  }

  function elementOf(ref) {
    const element = refs.get(ref)?.deref();
    if (!element || !element.isConnected) return undefined;
    return element;
  }

  function roleOf(element) {
    const explicit = element.getAttribute("role");
    if (explicit) return explicit.split(/\s+/)[0];
    const tag = element.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button" || tag === "summary") return "button";
    if (tag === "select") return element.multiple ? "listbox" : "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "input") return IMPLICIT_INPUT_ROLE[(element.type || "text").toLowerCase()] ?? "textbox";
    if (tag === "img") return "img";
    if (/^h[1-6]$/.test(tag)) return "heading";
    if (element.isContentEditable) return "textbox";
    return "clickable";
  }

  const squash = (text, max = 100) => {
    const flat = (text || "").replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
  };

  function labelledBy(element) {
    const ids = element.getAttribute("aria-labelledby");
    if (!ids) return "";
    const root = element.getRootNode();
    return ids
      .split(/\s+/)
      .map((id) => (root.getElementById ? root.getElementById(id) : document.getElementById(id))?.innerText ?? "")
      .join(" ");
  }

  function nameOf(element) {
    const aria = element.getAttribute("aria-label") || labelledBy(element);
    if (aria) return squash(aria);
    const tag = element.tagName.toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") {
      const label = element.labels?.[0]?.innerText;
      if (label) return squash(label);
      if (tag === "input" && ["button", "submit", "reset"].includes(element.type)) return squash(element.value);
      return squash(element.getAttribute("placeholder") || element.getAttribute("title") || element.getAttribute("name") || "");
    }
    if (tag === "img") return squash(element.getAttribute("alt") || element.getAttribute("title") || "");
    const text = element.innerText;
    if (text && text.trim()) return squash(text);
    const img = element.querySelector("img[alt]");
    if (img) return squash(img.getAttribute("alt"));
    return squash(element.getAttribute("title") || "");
  }

  function visible(element, rect) {
    if (rect.width < 1 || rect.height < 1) return false;
    const style = getComputedStyle(element);
    if (style.visibility === "hidden" || style.visibility === "collapse" || style.display === "none") return false;
    if (Number(style.opacity) === 0) return false;
    return true;
  }

  /** A div that is clickable only by its pointer cursor (web mail rows, menus), not each of its descendants. */
  function pointerTarget(element) {
    if (getComputedStyle(element).cursor !== "pointer") return false;
    const parent = element.parentElement;
    return !parent || getComputedStyle(parent).cursor !== "pointer";
  }

  /** What Klein needs to know before acting on an element: its kind. */
  function infoOf(element) {
    const tag = element.tagName.toLowerCase();
    const type = tag === "input" ? (element.type || "text").toLowerCase() : undefined;
    const editable = tag === "textarea" || tag === "select" || element.isContentEditable || (tag === "input" && !["button", "submit", "reset", "image", "checkbox", "radio", "file", "range", "color"].includes(type));
    const info = {
      role: roleOf(element),
      name: nameOf(element),
      tag,
      editable,
    };
    if (type) info.type = type;
    if (tag === "a" && element.href) info.href = element.href;
    const form = element.form || element.closest?.("form");
    if (form?.action) info.form = form.action;
    return info;
  }

  function stateOf(element) {
    const flags = [];
    if (element.disabled || element.getAttribute("aria-disabled") === "true") flags.push("disabled");
    const checked = element.getAttribute("aria-checked") ?? (element.type === "checkbox" || element.type === "radio" ? String(element.checked) : null);
    if (checked === "true") flags.push("checked");
    else if (checked === "false") flags.push("unchecked");
    const expanded = element.getAttribute("aria-expanded");
    if (expanded !== null) flags.push(expanded === "true" ? "expanded" : "collapsed");
    if (element.getAttribute("aria-selected") === "true" || element.selected) flags.push("selected");
    if (element.getAttribute("aria-current") && element.getAttribute("aria-current") !== "false") flags.push("current");
    if (element.required || element.getAttribute("aria-required") === "true") flags.push("required");
    if (element === deepActive()) flags.push("focused");
    return flags;
  }

  function valueOf(element) {
    const tag = element.tagName.toLowerCase();
    if (tag === "input") {
      if (element.type === "password") return element.value ? "(filled)" : "";
      if (element.type === "file") return Array.from(element.files, (file) => file.name).join(", ");
      if (["checkbox", "radio", "button", "submit", "reset", "image"].includes(element.type)) return "";
      return element.value;
    }
    if (tag === "textarea") return element.value;
    if (tag === "select") return [...element.selectedOptions].map((option) => option.text).join(", ");
    if (element.isContentEditable) return element.innerText;
    return element.getAttribute("aria-valuenow") ?? element.getAttribute("aria-valuetext") ?? "";
  }

  function deepActive() {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    return active;
  }

  /** Text lines of the page, each line as innerText gives it, blank runs collapsed. */
  function pageText() {
    const text = document.body ? document.body.innerText : document.documentElement.innerText;
    return (text || "")
      .split("\n")
      .map((line) => line.replace(/[ \t ]+/g, " ").trim())
      .filter((line, index, lines) => line.length > 0 || (index > 0 && lines[index - 1].length > 0))
      .join("\n");
  }

  function snapshot({ scale = 1, query, text = true, textOffset = 0, maxText = 8000, maxElements = 400 }) {
    rev += 1;
    const width = innerWidth;
    const height = innerHeight;
    const needle = query ? query.toLowerCase() : undefined;
    const lines = [];
    let total = 0;
    let more = 0;
    for (const element of walk(document)) {
      const tag = element.tagName.toLowerCase();
      const heading = /^h[1-3]$/.test(tag);
      let interactive = false;
      try {
        interactive = element.matches(INTERACTIVE) || (!heading && tag !== "body" && tag !== "html" && pointerTarget(element));
      } catch {
        interactive = false;
      }
      if (!interactive && !heading) continue;
      const rect = element.getBoundingClientRect();
      // Styled upload buttons often hide the actual file input entirely.
      const file = tag === "input" && element.type === "file";
      const hidden = !visible(element, rect);
      if (hidden && !file) continue;
      // A pointer-cursor wrapper whose only content is one interactive element: that element stands for it.
      if (interactive && !element.matches(INTERACTIVE) && element.querySelector(INTERACTIVE)) continue;
      const name = nameOf(element);
      const value = interactive ? squash(valueOf(element), 200) : "";
      const role = heading ? `heading${tag.slice(1)}` : roleOf(element);
      const flags = interactive ? stateOf(element) : [];
      if (heading && !name) continue;
      const accept = file ? squash(element.accept, 200) : "";
      if (file) {
        if (element.multiple) flags.push("multiple");
        if (element.webkitdirectory) flags.push("directory");
        if (element.matches(":disabled") && !flags.includes("disabled")) flags.push("disabled");
      }
      if (needle && !`${role} ${name} ${value} ${file ? `type=file ${accept}` : ""}`.toLowerCase().includes(needle)) continue;
      total += 1;
      if (lines.length >= maxElements) {
        more += 1;
        continue;
      }
      const onScreen = rect.bottom > 0 && rect.right > 0 && rect.top < height && rect.left < width;
      const where = onScreen
        ? `@${Math.round(rect.left * scale)},${Math.round(rect.top * scale)} ${Math.round(rect.width * scale)}x${Math.round(rect.height * scale)}`
        : rect.top >= height
          ? "(below)"
          : rect.bottom <= 0
            ? "(above)"
            : "(offscreen)";
      const parts = [interactive ? refOf(element) : "--", role];
      if (name) parts.push(JSON.stringify(name));
      if (tag === "input" && element.type && !["text", "submit", "button"].includes(element.type)) parts.push(`type=${element.type}`);
      if (accept) parts.push(`accept=${JSON.stringify(accept)}`);
      if (value && value !== name) parts.push(`value=${JSON.stringify(value)}`);
      if (flags.length) parts.push(`[${flags.join(" ")}]`);
      parts.push(hidden ? "(hidden)" : where);
      lines.push(parts.join(" "));
    }
    const result = {
      rev,
      url: location.href,
      title: document.title,
      viewport: { width, height, scrollX: Math.round(scrollX), scrollY: Math.round(scrollY), pageHeight: document.documentElement.scrollHeight },
      elements: lines,
      ...(more > 0 ? { more_elements: more } : {}),
    };
    if (text) {
      let all = pageText();
      if (needle) {
        all = all
          .split("\n")
          .filter((line) => line.toLowerCase().includes(needle))
          .join("\n");
      }
      result.text = all.slice(textOffset, textOffset + maxText);
      result.text_length = all.length;
      if (textOffset + maxText < all.length) result.text_next_offset = textOffset + maxText;
    }
    return result;
  }

  // Read rendered content only. Never query arbitrary selectors from a
  // caller, return hidden form values or expose non-web link schemes.
  function extract({ kind, url, query, offset, limit }) {
    if (url !== location.href) return stale("The document");
    const selector = {
      links: "a[href]",
      headings: 'h1,h2,h3,h4,h5,h6,[role="heading"]',
      fields: 'input:not([type="hidden"]),textarea,select,[role="textbox"],[role="combobox"]',
      rows: 'tr,[role="row"]',
    }[kind];
    const rendered = (element) => visible(element, element.getBoundingClientRect()) &&
      !element.closest('[hidden],[aria-hidden="true"]');
    const needle = query?.toLowerCase();
    const items = [];
    let matched = 0;
    let size = 0;
    let next;
    const tables = new Map();
    for (const element of walk(document)) {
      if (!element.matches(selector) || !rendered(element)) continue;
      let data;
      if (kind === "links") {
        if (!/^https?:$/i.test(element.protocol)) continue;
        const href = new URL(element.href);
        href.username = "";
        href.password = "";
        data = { name: nameOf(element), href: squash(href.href, 2000) };
      } else if (kind === "headings") {
        data = { name: squash(nameOf(element)), level: Number(element.getAttribute("aria-level") || element.localName[1]) || null };
      } else if (kind === "fields") {
        // A custom textbox often holds its value directly in innerText.
        const name = element.matches("input,textarea,select") ? nameOf(element) :
          squash(element.getAttribute("aria-label") || labelledBy(element) || element.getAttribute("aria-placeholder") || element.title);
        data = { name, role: roleOf(element), type: element.type, state: stateOf(element) };
      } else {
        const table = element.closest('table,[role="table"],[role="grid"]');
        if (!tables.has(table)) tables.set(table, tables.size + 1);
        const cells = Array.from(element.children)
          .filter((child) => child.matches('td,th,[role="cell"],[role="gridcell"],[role="columnheader"],[role="rowheader"]') && rendered(child));
        if (!cells.length) continue;
        data = {
          table: tables.get(table),
          cells: cells.slice(0, 64).map((cell) => squash(cell.innerText, 500)),
          ...(cells.length > 64 ? { truncated: true } : {}),
        };
      }
      const serialized = JSON.stringify(data);
      if (needle && !Object.values(data).flat().some((value) => typeof value === "string" && value.toLowerCase().includes(needle))) continue;
      if (matched++ < offset) continue;
      if (items.length >= limit || (size + serialized.length > 60000 && items.length)) {
        next = offset + items.length;
        break;
      }
      items.push({ ref: refOf(element), ...data });
      size += serialized.length;
    }
    return { kind, url, offset, items, ...(next !== undefined ? { next_offset: next } : {}) };
  }

  function stale(ref) {
    return { error: "STALE_ELEMENT", message: `${ref} is gone from the page (it changed or navigated); call browser_read again.` };
  }

  // Called through CDP in this isolated world. Return the node itself so
  // the debugger can use that exact input, even inside an open shadow root.
  function fileInput({ ref, url, count }) {
    const element = elementOf(ref);
    if (!element || element.ownerDocument !== document || location.href !== url) return null;
    if (!(element instanceof HTMLInputElement) || element.type !== "file") return `${ref} is not a file input. Use browser_read with query "type=file".`;
    if (element.matches(":disabled") || element.getAttribute("aria-disabled") === "true") return `${ref} is disabled.`;
    if (element.webkitdirectory) return `${ref} requires a folder. Choose a file input instead.`;
    if (count > 1 && !element.multiple) return `${ref} accepts only one file.`;
    return element;
  }

  /**
   * Where to click an element (its middle, in CSS pixels of the viewport),
   * after scrolling it into view, or what is at a point.
   */
  function target({ ref, x, y, scale = 1 }) {
    let element;
    if (ref) {
      element = elementOf(ref);
      if (!element) return stale(ref);
      element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
      const rect = element.getBoundingClientRect();
      const cx = Math.min(innerWidth - 1, Math.max(0, rect.left + rect.width / 2));
      const cy = Math.min(innerHeight - 1, Math.max(0, rect.top + rect.height / 2));
      return { x: cx, y: cy, info: infoOf(element), ref };
    }
    const cx = x / scale;
    const cy = y / scale;
    element = document.elementFromPoint(cx, cy);
    while (element?.shadowRoot) {
      const inner = element.shadowRoot.elementFromPoint(cx, cy);
      if (!inner || inner === element) break;
      element = inner;
    }
    if (!element) return { x: cx, y: cy };
    const actionable = element.closest(INTERACTIVE) || element;
    return { x: cx, y: cy, info: infoOf(actionable), ref: refOf(actionable) };
  }

  /** Focuses an element for typing; with `replace`, selects what it holds so typing replaces it. */
  function focus({ ref, replace }) {
    const element = ref ? elementOf(ref) : deepActive();
    if (ref && !element) return stale(ref);
    if (!element || element === document.body) return { info: undefined };
    element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    element.focus({ preventScroll: true });
    if (replace) {
      if (typeof element.select === "function" && /^(input|textarea)$/i.test(element.tagName)) element.select();
      else if (element.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(element);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
      }
    }
    return { info: infoOf(element), ref: refOf(element) };
  }

  /** Without real input (the debugger refused): set the field's value the way a framework notices. */
  function insertText({ ref, text, replace }) {
    const element = ref ? elementOf(ref) : deepActive();
    if (ref && !element) return stale(ref);
    if (!element) return { error: "INVALID_ARGUMENT", message: "nothing has the focus to type into; name an element." };
    element.focus();
    if (element.isContentEditable) {
      if (replace) document.execCommand("selectAll");
      document.execCommand("insertText", false, text);
      return { ok: true };
    }
    const proto = element.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    const value = replace ? text : `${element.value ?? ""}${text}`;
    if (setter) setter.call(element, value);
    else element.value = value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true };
  }

  function click({ ref }) {
    const element = elementOf(ref);
    if (!element) return stale(ref);
    element.click();
    return { ok: true };
  }

  function scrollable(element) {
    for (let node = element; node && node !== document.documentElement; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (/(auto|scroll|overlay)/.test(style.overflowY + style.overflowX) && (node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth)) return node;
    }
    return document.scrollingElement || document.documentElement;
  }

  function scroll({ ref, x, y, dx = 0, dy = 0, scale = 1 }) {
    let element;
    if (ref) {
      element = elementOf(ref);
      if (!element) return stale(ref);
      if (dx === 0 && dy === 0) {
        element.scrollIntoView({ block: "center", behavior: "instant" });
        return { ok: true };
      }
    } else if (x !== undefined && y !== undefined) element = document.elementFromPoint(x / scale, y / scale);
    const box = scrollable(element || document.body);
    const before = { left: box.scrollLeft, top: box.scrollTop };
    box.scrollBy({ left: dx * 100, top: dy * 100, behavior: "instant" });
    const moved = box.scrollLeft !== before.left || box.scrollTop !== before.top;
    return { ok: true, moved, scrollY: Math.round(scrollY) };
  }

  function select({ ref, value }) {
    const element = elementOf(ref);
    if (!element) return stale(ref);
    if (element.tagName !== "SELECT") return { error: "INVALID_ARGUMENT", message: `${ref} is not a drop-down (<select>); click it and pick the option instead.` };
    const wanted = String(value).trim().toLowerCase();
    const option = [...element.options].find((o) => o.value.toLowerCase() === wanted) ?? [...element.options].find((o) => o.text.trim().toLowerCase() === wanted) ?? [...element.options].find((o) => o.text.trim().toLowerCase().includes(wanted));
    if (!option) return { error: "INVALID_ARGUMENT", message: `${ref} has no option ${JSON.stringify(value)}; its options: ${[...element.options].map((o) => JSON.stringify(o.text.trim())).slice(0, 30).join(", ")}` };
    element.value = option.value;
    element.dispatchEvent(new Event("input", { bubbles: true }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
    return { ok: true, selected: option.text.trim() };
  }

  function contains({ text }) {
    return { found: pageText().toLowerCase().includes(String(text).toLowerCase()), url: location.href, title: document.title };
  }

  function waitForText({ text, ms = 1000 }) {
    const needle = String(text).toLowerCase();
    const check = () => pageText().toLowerCase().includes(needle);
    if (check()) return { found: true, url: location.href, title: document.title };
    const budget = Math.max(0, Number(ms) || 0);
    if (budget === 0 || typeof MutationObserver !== "function") {
      return { found: false, url: location.href, title: document.title };
    }
    return new Promise((resolve) => {
      let done = false;
      let queued = false;
      let trailingTimer;
      let lastCheck = 0;
      const finish = (found) => {
        if (done) return;
        done = true;
        observer.disconnect();
        clearTimeout(timer);
        clearTimeout(trailingTimer);
        resolve({ found, url: location.href, title: document.title });
      };
      const runCheck = () => {
        queued = false;
        if (done) return;
        lastCheck = Date.now();
        if (check()) finish(true);
      };
      // Use a microtask (never throttled in background tabs, unlike setTimeout
      // which Chromium clamps to 1000 ms) so DOM updates resolve immediately.
      const observer = new MutationObserver(() => {
        if (done || queued) return;
        if (Date.now() - lastCheck >= 25) {
          queued = true;
          Promise.resolve().then(runCheck);
        } else if (trailingTimer === undefined) {
          trailingTimer = setTimeout(() => {
            trailingTimer = undefined;
            runCheck();
          }, 50);
        }
      });
      const root = document.documentElement || document.body;
      if (!root) return finish(false);
      observer.observe(root, { childList: true, subtree: true, characterData: true });
      const timer = setTimeout(() => finish(check()), budget);
      // Re-check once after attaching in case a mutation raced before observe().
      if (check()) finish(true);
    });
  }

  // The ring around a page an agent works in, in a closed shadow root that
  // takes no pointer events, hidden while the worker takes a screenshot.
  let overlay;
  let overlayTimer;
  function mark({ on, label, color = "#7c5cff" }) {
    clearTimeout(overlayTimer);
    if (!on) {
      overlay?.host.remove();
      overlay = undefined;
      return { ok: true };
    }
    if (!overlay || !overlay.host.isConnected) {
      const host = document.createElement("klein-agent-overlay");
      host.style.cssText = "all: initial; position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;";
      const root = host.attachShadow({ mode: "closed" });
      root.innerHTML = `<style>
        .ring { position: fixed; inset: 0; border: 2px solid var(--c); border-radius: 6px; box-shadow: inset 0 0 18px color-mix(in srgb, var(--c) 35%, transparent); pointer-events: none; }
        .pill { position: fixed; top: 8px; right: 10px; padding: 3px 9px; border-radius: 999px; background: var(--c); color: white; font: 600 11px/1.6 system-ui, sans-serif; letter-spacing: .01em; pointer-events: none; box-shadow: 0 1px 4px rgb(0 0 0 / .25); }
      </style><div class="ring"></div><div class="pill"></div>`;
      (document.documentElement || document.body).appendChild(host);
      overlay = { host, root };
    }
    overlay.host.style.setProperty("--c", color);
    overlay.root.querySelector(".pill").textContent = label || "Klein is working here";
    overlay.host.style.display = "";
    // Gone by itself once the agent has stopped acting for a while.
    overlayTimer = setTimeout(() => {
      overlay?.host.remove();
      overlay = undefined;
    }, 8000);
    return { ok: true };
  }

  function hideMark({ hidden }) {
    if (overlay) overlay.host.style.display = hidden ? "none" : "";
    return { ok: true };
  }

  // A change too small to see, so a background tab draws the frame a screenshot waits for.
  let nudger;
  function nudge({ on }) {
    if (!on) {
      nudger?.remove();
      nudger = undefined;
      return { ok: true };
    }
    if (!nudger || !nudger.isConnected) {
      nudger = document.createElement("klein-nudge");
      nudger.style.cssText = "all: initial; position: fixed; left: 0; top: 0; width: 1px; height: 1px; pointer-events: none; z-index: 2147483647;";
      (document.documentElement || document.body).appendChild(nudger);
    }
    nudger.style.background = nudger.style.background.includes("0.02") ? "rgb(128 128 128 / 0.03)" : "rgb(128 128 128 / 0.02)";
    return { ok: true };
  }

  function info() {
    return { url: location.href, title: document.title, ready: document.readyState };
  }

  globalThis.__klein = { version: 4, extract, snapshot, target, focus, insertText, click, scroll, select, fileInput, contains, waitForText, mark, hideMark, nudge, info };
})();
