import { describe, expect, it } from "vitest";
import { githubOwner } from "../src/main/avatars.js";

describe("githubOwner", () => {
  it("reads the owner from every usual spelling of a GitHub remote", () => {
    for (const url of [
      "git@github.com:yvescomputer/klein.git",
      "git@github.com:yvescomputer/klein",
      "https://github.com/yvescomputer/klein.git",
      "https://github.com/yvescomputer/klein/",
      "https://token@github.com/yvescomputer/klein",
      "ssh://git@github.com/yvescomputer/klein.git",
      "git://github.com/yvescomputer/klein.git",
      "https://github.com/yvescomputer/klein\n",
    ]) {
      expect(githubOwner(url), url).toBe("yvescomputer");
    }
  });

  it("ignores other hosts, lookalikes and names GitHub wouldn't allow", () => {
    for (const url of [
      "",
      "git@gitlab.com:someone/repo.git",
      "https://github.com.evil.example/someone/repo",
      "https://notgithub.com/someone/repo",
      "https://github.com/someone",
      "https://github.com/../repo",
      "https://github.com/some_one/repo",
    ]) {
      expect(githubOwner(url), url).toBeUndefined();
    }
  });
});
