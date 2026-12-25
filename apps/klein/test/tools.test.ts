import { mkdtemp, mkdir, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ shell: {} }));

const { findCommands, findFiles, frontmatter } = await import("../src/main/tools.js");
const { git } = await import("../src/main/git.js");

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "klein-tools-"));
  // Codex's folder comes from the test's home, not the machine's CODEX_HOME.
  vi.stubEnv("CODEX_HOME", "");
  delete process.env["CODEX_HOME"];
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

async function skill(dir: string, name: string, header: string): Promise<void> {
  await mkdir(join(dir, name), { recursive: true });
  await writeFile(join(dir, name, "SKILL.md"), `---\n${header}\n---\nBody of ${name}.\n`);
}

describe("frontmatter", () => {
  it("folds block-scalar values into one line", () => {
    const { fields, body } = frontmatter(
      "---\nname: omarchy\ndescription: >\n  Use for desktop\n  customization.\n\n  More.\nallowed-tools: Bash\n---\nBody\n",
    );
    expect(fields).toEqual({ name: "omarchy", description: "Use for desktop customization. More.", "allowed-tools": "Bash" });
    expect(body).toBe("Body\n");
  });

  it("reads literal blocks and plain quoted values", () => {
    expect(frontmatter("---\ndescription: |-\n  one\n  two\n---\n").fields["description"]).toBe("one two");
    expect(frontmatter('---\ndescription: "Quoted"\n---\n').fields["description"]).toBe("Quoted");
  });
});

// Creating symlinks on Windows needs privileges CI doesn't have.
describe.skipIf(process.platform === "win32")("findCommands", () => {
  it("follows symlinked skills and reads Codex and shared skills", async () => {
    const home = join(root, "home");
    const project = join(root, "project");
    const shared = join(root, "shared");
    await skill(shared, "omarchy", "name: omarchy\ndescription: >\n  Desktop help.");
    await mkdir(join(home, ".claude", "skills"), { recursive: true });
    await symlink(join(shared, "omarchy"), join(home, ".claude", "skills", "omarchy"));
    // A dangling link is skipped, not fatal.
    await symlink(join(shared, "gone"), join(home, ".claude", "skills", "gone"));
    await skill(join(home, ".codex", "skills"), "pc-control", "description: Codex only");
    await skill(join(home, ".codex", "skills"), "omarchy", "description: Codex copy");
    await skill(join(home, ".agents", "skills"), "slidev", "description: Slides");
    await mkdir(join(project, ".claude", "commands"), { recursive: true });
    await writeFile(join(shared, "fix.md"), "Fix $ARGUMENTS\n");
    await symlink(join(shared, "fix.md"), join(project, ".claude", "commands", "fix.md"));

    const commands = await findCommands(project, home);
    const byName = Object.fromEntries(commands.map((entry) => [entry.name, entry]));
    expect(Object.keys(byName).sort()).toEqual(["fix", "omarchy", "pc-control", "slidev"]);
    expect(byName["omarchy"]).toMatchObject({ description: "Desktop help.", readByClaude: true, source: "user" });
    expect(byName["pc-control"]).toMatchObject({ kind: "skill", readByClaude: false });
    expect(byName["slidev"]).toMatchObject({ readByClaude: false });
    expect(byName["fix"]).toMatchObject({ kind: "command", readByClaude: true, source: "project" });
  });

  it("survives a symlink loop among command folders", async () => {
    const home = join(root, "home");
    const commands = join(root, "project", ".claude", "commands");
    await mkdir(commands, { recursive: true });
    await writeFile(join(commands, "a.md"), "A\n");
    await symlink(commands, join(commands, "loop"));
    const found = await findCommands(join(root, "project"), home);
    expect(found.filter((entry) => entry.name.endsWith("a")).map((entry) => entry.name)).toEqual(["a"]);
  });
});

describe("findFiles", () => {
  it("leaves out tracked files deleted from the worktree", async () => {
    await git(root, ["init", "-q", "-b", "main"]);
    await git(root, ["config", "user.email", "test@example.com"]);
    await git(root, ["config", "user.name", "Test"]);
    await writeFile(join(root, "kept.txt"), "kept\n");
    await writeFile(join(root, "removed.txt"), "removed\n");
    await git(root, ["add", "-A"]);
    await git(root, ["commit", "-q", "-m", "init"]);
    await unlink(join(root, "removed.txt"));
    const paths = (await findFiles(root, "")).map((match) => match.path);
    expect(paths).toContain("kept.txt");
    expect(paths).not.toContain("removed.txt");
  });
});

describe("desktop skills", () => {
  it("makes the report skill available with its template even in a chat without a project", async () => {
    const { desktopCommands } = await import("../src/main/finder.js");
    const skills = join(process.cwd(), "skills");
    const found = await desktopCommands(undefined, skills);
    const report = found.find((command) => command.name === "klein-report");
    expect(report).toMatchObject({ source: "builtin", kind: "skill", readByClaude: false });
    expect(report?.body).toContain(join(skills, "klein-report"));
    expect(report?.body).toContain("assets/report.html");
  });

  it("keeps an existing project skill with the same name", async () => {
    const { desktopCommands } = await import("../src/main/finder.js");
    await skill(join(root, ".agents", "skills"), "klein-report", "description: Local report");
    const found = await desktopCommands(root, join(process.cwd(), "skills"));
    expect(found.filter((entry) => entry.name === "klein-report").map((entry) => entry.source)).toEqual(["project"]);
  });
});
