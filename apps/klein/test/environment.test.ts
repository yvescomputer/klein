import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  adoptableEnv,
  createLoginShellAdopter,
  fallbackPath,
  parseShellEnv,
  preferMiseShims,
  runShellProbe,
  SHELL_PROBE,
} from "../src/main/environment.js";

describe("parseShellEnv", () => {
  it("reads only what's between the markers", () => {
    const stdout =
      "hello from .zshrc\n\x1b]0;title\x07\n__KLEIN_ENV_START__\n"
      + "PATH=/usr/bin:/bin\0MULTI=line one\nline two\0EMPTY=\0"
      + "\n__KLEIN_ENV_END__\nbye\n";
    expect(parseShellEnv(stdout)).toEqual({ PATH: "/usr/bin:/bin", MULTI: "line one\nline two", EMPTY: "" });
  });

  it.runIf(process.platform !== "win32")("reads what the probe prints, around an rc file's chatter", () => {
    const stdout = execFileSync("sh", ["-c", `echo hello; ${SHELL_PROBE}; echo bye`], {
      encoding: "utf8",
      env: { PATH: "/usr/local/bin:/usr/bin:/bin", KLEIN_PROBE_TEST: "a\nb" },
    });
    expect(parseShellEnv(stdout)).toMatchObject({ PATH: "/usr/local/bin:/usr/bin:/bin", KLEIN_PROBE_TEST: "a\nb" });
  });

  it("gives nothing when the markers are missing", () => {
    expect(parseShellEnv("/usr/bin:/bin")).toBeUndefined();
  });
});

describe("adoptableEnv", () => {
  it("takes PATH and allow-listed variables the app doesn't have yet", () => {
    const shell = {
      PATH: "/home/me/.local/bin:/usr/bin",
      OPENAI_API_KEY: "sk-shell",
      ANTHROPIC_API_KEY: "sk-ant",
      CODEX_HOME: "/home/me/.codex",
      https_proxy: "http://proxy:3128",
      PWD: "/home/me",
      SHLVL: "2",
      _: "/usr/bin/env",
      RANDOM_THING: "x",
    };
    expect(adoptableEnv(shell, { PATH: "/usr/bin", OPENAI_API_KEY: "sk-launcher" })).toEqual({
      PATH: "/home/me/.local/bin:/usr/bin",
      ANTHROPIC_API_KEY: "sk-ant",
      CODEX_HOME: "/home/me/.codex",
      https_proxy: "http://proxy:3128",
    });
  });

  it("keeps a shorter login PATH", () => {
    expect(adoptableEnv({ PATH: "/usr/bin" }, { PATH: "/a:/b:/c:/usr/bin" })).toEqual({ PATH: "/usr/bin" });
  });
});

describe("preferMiseShims", () => {
  const data = "/home/me/.local/share/mise";

  it("moves the shims ahead of the global installs, keeping those as a fallback", () => {
    const path = [
      "/home/me/.bun/bin",
      `${data}/installs/node/26.7.0/bin`,
      `${data}/installs/claude/latest`,
      `${data}/shims`,
      "/usr/bin",
    ].join(":");
    expect(preferMiseShims(path, data)).toBe(
      [
        "/home/me/.bun/bin",
        `${data}/shims`,
        `${data}/installs/node/26.7.0/bin`,
        `${data}/installs/claude/latest`,
        "/usr/bin",
      ].join(":"),
    );
  });

  it("leaves PATH alone without mise, or when the shims already come first", () => {
    expect(preferMiseShims("/usr/local/bin:/usr/bin", data)).toBe("/usr/local/bin:/usr/bin");
    const shimsFirst = `${data}/shims:${data}/installs/node/22/bin:/usr/bin`;
    expect(preferMiseShims(shimsFirst, data)).toBe(shimsFirst);
  });
});

describe("fallbackPath", () => {
  it("appends standard user and Homebrew bin directories without duplicating existing entries", () => {
    expect(fallbackPath("/usr/bin:/bin:/usr/local/bin", "/Users/ada", "darwin")).toBe(
      "/usr/bin:/bin:/usr/local/bin:/Users/ada/.local/bin:/Users/ada/.bun/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/Users/ada/.cargo/bin",
    );
  });

  it("omits macOS Homebrew directories on Linux", () => {
    expect(fallbackPath("/usr/bin", "/home/ada", "linux")).toBe(
      "/usr/bin:/home/ada/.local/bin:/home/ada/.bun/bin:/usr/local/bin:/home/ada/.cargo/bin",
    );
  });
});

describe("createLoginShellAdopter", () => {
  const marked = (entries: Record<string, string>) =>
    `\n__KLEIN_ENV_START__\n${Object.entries(entries).map(([k, v]) => `${k}=${v}`).join("\0")}\0\n__KLEIN_ENV_END__\n`;

  it("falls back to -lc when -ilc fails and retries -ilc after the cooldown", async () => {
    let now = 1_000;
    let interactiveReady = false;
    const calls: Array<{ shell: string; flag: string }> = [];
    const env: NodeJS.ProcessEnv = { SHELL: "/opt/homebrew/bin/zsh", PATH: "/usr/bin:/bin" };

    const adopter = createLoginShellAdopter({
      platform: "darwin",
      env,
      home: () => "/Users/ada",
      now: () => now,
      async run(shell, args) {
        const flag = args[0] ?? "";
        calls.push({ shell, flag });
        if (flag === "-ilc") {
          return interactiveReady
            ? marked({ PATH: "/Users/ada/.bun/bin:/Users/ada/.local/bin:/opt/homebrew/bin:/usr/bin", EDITOR: "nvim" })
            : undefined;
        }
        return marked({ PATH: "/Users/ada/.local/bin:/opt/homebrew/bin:/usr/bin" });
      },
    });

    await adopter.adopt({ force: true });
    expect(adopter.adoptedInteractive).toBe(false);
    expect(env["PATH"]).toBe("/Users/ada/.local/bin:/opt/homebrew/bin:/usr/bin");
    expect(calls).toEqual([
      { shell: "/opt/homebrew/bin/zsh", flag: "-ilc" },
      { shell: "/opt/homebrew/bin/zsh", flag: "-lc" },
    ]);

    // Within cooldown: does not re-run.
    interactiveReady = true;
    now += 5_000;
    await adopter.adopt();
    expect(calls).toHaveLength(2);

    // After cooldown: retries -ilc and adopts the full interactive environment.
    now += 10_000;
    await adopter.adopt();
    expect(adopter.adoptedInteractive).toBe(true);
    expect(env["PATH"]).toBe("/Users/ada/.bun/bin:/Users/ada/.local/bin:/opt/homebrew/bin:/usr/bin");
    expect(env["EDITOR"]).toBe("nvim");

    // Once interactive env is adopted, further calls are no-ops.
    now += 60_000;
    await adopter.adopt();
    expect(calls).toHaveLength(3);
  });

  it("adds fallback user bin paths when both shell probes fail", async () => {
    const env: NodeJS.ProcessEnv = { SHELL: "/opt/homebrew/bin/zsh", PATH: "/usr/bin:/bin" };
    const adopter = createLoginShellAdopter({
      platform: "darwin",
      env,
      home: () => "/Users/ada",
      now: () => 1_000,
      async run() {
        return undefined;
      },
    });

    await adopter.adopt({ force: true });
    expect(adopter.adoptedInteractive).toBe(false);
    expect(env["PATH"]).toContain("/Users/ada/.local/bin");
    expect(env["PATH"]).toContain("/Users/ada/.bun/bin");
    expect(env["PATH"]).toContain("/opt/homebrew/bin");
  });

  it.runIf(process.platform !== "win32")(
    "accepts probe output even if the shell exits non-zero after printing the markers",
    async () => {
      const stdout = await runShellProbe("/bin/sh", ["-c", `${SHELL_PROBE}; exit 1`], 5_000, {
        PATH: "/Users/ada/.local/bin:/usr/bin:/bin",
      });
      expect(stdout).toBeDefined();
      expect(parseShellEnv(stdout!)?.["PATH"]).toBe("/Users/ada/.local/bin:/usr/bin:/bin");
    },
  );
});
