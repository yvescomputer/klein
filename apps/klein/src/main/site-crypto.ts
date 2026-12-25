// Password protection for Klein Sites. Static hosts have no server-side auth,
// so a protected site's HTML pages are encrypted here (AES-256-GCM, with a key
// PBKDF2-SHA-256 derives from the password and the site's own salt) and each
// is replaced by a small unlock page carrying the ciphertext. The browser
// derives the same key from the password the visitor types, decrypts the page
// and writes it in place; the key stays in the tab's sessionStorage so the
// site's other pages open without asking again. The same files work on every
// host, Klein's own Tailscale server included. Files other than HTML pages
// (images, scripts, styles) are published as they are.

import { createCipheriv, createDecipheriv, pbkdf2, randomBytes, randomInt } from "node:crypto";
import { promisify } from "node:util";
import { FRAME_CONTROLS } from "./frame-controls.js";

const pbkdf2Async = promisify(pbkdf2);

/** OWASP's figure for PBKDF2-HMAC-SHA256 (2023): a fraction of a second in a browser, once per tab. */
export const SITE_KDF_ITERATIONS = 600_000;
const KEY_BYTES = 32;
const SALT_BYTES = 16;
const IV_BYTES = 12;
const TAG_BYTES = 16;

export interface SiteKey {
  /** The derived AES key: never the password. */
  key: Buffer;
  salt: Buffer;
  iterations: number;
}

export function newSalt(): Buffer {
  return randomBytes(SALT_BYTES);
}

export async function deriveSiteKey(password: string, salt: Buffer, iterations = SITE_KDF_ITERATIONS): Promise<SiteKey> {
  if (!password) throw new Error("the password is empty.");
  const key = await pbkdf2Async(password.normalize("NFC"), salt, iterations, KEY_BYTES, "sha256");
  return { key, salt, iterations };
}

/** Easy to read out and type: no 0/O, 1/l/I. 16 characters from 31 ≈ 79 bits. */
const PASSWORD_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

export function generatePassword(): string {
  const groups: string[] = [];
  for (let group = 0; group < 4; group += 1) {
    let part = "";
    for (let i = 0; i < 4; i += 1) part += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)];
    groups.push(part);
  }
  return groups.join("-");
}

/** What an unlock page carries: everything but the password. */
export interface SealedPage {
  v: 1;
  site: string;
  salt: string;
  iterations: number;
  iv: string;
  /** Ciphertext with the GCM tag appended, as WebCrypto produces and expects it. */
  data: string;
}

export function sealPage(siteId: string, key: SiteKey, html: string): SealedPage {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key.key, iv);
  const data = Buffer.concat([cipher.update(html, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return {
    v: 1,
    site: siteId,
    salt: key.salt.toString("base64"),
    iterations: key.iterations,
    iv: iv.toString("base64"),
    data: data.toString("base64"),
  };
}

/** The inverse of sealPage, for tests and for checking a password against a published page. */
export function openPage(sealed: SealedPage, key: Buffer): string {
  const data = Buffer.from(sealed.data, "base64");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(sealed.iv, "base64"));
  decipher.setAuthTag(data.subarray(data.length - TAG_BYTES));
  return Buffer.concat([decipher.update(data.subarray(0, data.length - TAG_BYTES)), decipher.final()]).toString("utf8");
}

const PAYLOAD_ID = "klein-site-payload";

/** The SealedPage an unlock page carries, or undefined if it isn't one. */
export function readSealedPage(html: string): SealedPage | undefined {
  const match = new RegExp(`<script id="${PAYLOAD_ID}" type="application/json">([^<]*)</script>`).exec(html);
  if (!match) return undefined;
  try {
    return JSON.parse(match[1]!) as SealedPage;
  } catch {
    return undefined;
  }
}

/** The page a visitor sees first: a password field, and the encrypted page. No outside requests. */
export function unlockPage(sealed: SealedPage): string {
  // JSON in a script element: "<" is escaped so nothing in it can close the element.
  const payload = JSON.stringify(sealed).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>Password required</title>
<style>
:root { color-scheme: light dark; --bg: #f7f7f5; --card: #fff; --fg: #1d1d1f; --muted: #6e6e73; --border: rgba(0,0,0,.1); --danger: #c4372c; }
@media (prefers-color-scheme: dark) { :root { --bg: #151516; --card: #1e1e20; --fg: #ececee; --muted: #9a9aa0; --border: rgba(255,255,255,.1); --danger: #ff6b5e; } }
* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body { display: grid; place-items: center; background: var(--bg); color: var(--fg); font: 14px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; -webkit-font-smoothing: antialiased; }
form { width: min(340px, calc(100vw - 32px)); padding: 24px; background: var(--card); border: 1px solid var(--border); border-radius: 14px; box-shadow: 0 1px 2px rgba(0,0,0,.04), 0 8px 24px rgba(0,0,0,.06); }
.lock { width: 32px; height: 32px; display: grid; place-items: center; border-radius: 9px; border: 1px solid var(--border); margin-bottom: 14px; color: var(--muted); }
h1 { font-size: 15px; font-weight: 600; margin: 0 0 4px; letter-spacing: -.01em; }
p { margin: 0 0 16px; color: var(--muted); font-size: 13px; }
:root { --popover: var(--card); --input: var(--border); --foreground: var(--fg); --ring: var(--primary); }
${FRAME_CONTROLS}
#klein-password, #klein-open { width: 100%; min-height: 36px; }
#klein-open { margin-top: 10px; }
.error { min-height: 18px; margin: 8px 0 0; font-size: 12.5px; color: var(--danger); }
</style>
</head>
<body>
<form id="klein-unlock" autocomplete="off">
<div class="lock" aria-hidden="true"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></div>
<h1>This page is protected</h1>
<p>Enter the password you were given to open it.</p>
<input id="klein-password" type="password" placeholder="Password" aria-label="Password" autofocus required>
<button id="klein-open" class="btn btn-primary" type="submit">Open</button>
<div class="error" id="klein-error" role="alert"></div>
</form>
<script id="${PAYLOAD_ID}" type="application/json">${payload}</script>
<script>
(function () {
  var sealed = JSON.parse(document.getElementById("${PAYLOAD_ID}").textContent);
  var slot = "klein-site-key:" + sealed.site + ":" + sealed.salt;
  var form = document.getElementById("klein-unlock");
  var field = document.getElementById("klein-password");
  var button = document.getElementById("klein-open");
  var error = document.getElementById("klein-error");
  function bytes(text) { var raw = atob(text); var out = new Uint8Array(raw.length); for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i); return out; }
  function base64(buffer) { var view = new Uint8Array(buffer); var raw = ""; for (var i = 0; i < view.length; i++) raw += String.fromCharCode(view[i]); return btoa(raw); }
  function open(raw) {
    return crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]).then(function (key) {
      return crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(sealed.iv) }, key, bytes(sealed.data));
    }).then(function (plain) {
      try { sessionStorage.setItem(slot, base64(raw)); } catch (e) {}
      var html = new TextDecoder().decode(plain);
      document.open();
      document.write(html);
      document.close();
    });
  }
  function derive(password) {
    return crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFC")), "PBKDF2", false, ["deriveBits"]).then(function (base) {
      return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: bytes(sealed.salt), iterations: sealed.iterations }, base, 256);
    });
  }
  if (!window.crypto || !crypto.subtle) {
    error.textContent = "This browser can't open protected pages here (it needs an https address).";
    button.disabled = true;
    return;
  }
  var saved = null;
  try { saved = sessionStorage.getItem(slot); } catch (e) {}
  if (saved) {
    // Unlocked earlier in this tab: straight to the page, without the form flashing up.
    form.style.visibility = "hidden";
    open(bytes(saved)).catch(function () {
      try { sessionStorage.removeItem(slot); } catch (e) {}
      form.style.visibility = "";
    });
  }
  form.addEventListener("submit", function (event) {
    event.preventDefault();
    if (!field.value) return;
    button.disabled = true;
    error.textContent = "";
    derive(field.value).then(open).catch(function () {
      button.disabled = false;
      error.textContent = "That password isn't right.";
      field.select();
    });
  });
})();
</script>
</body>
</html>
`;
}
