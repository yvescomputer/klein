import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { nightlyVersion, release } from "./release.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

export function skipReason(today, tree, previous) {
  if (!previous) return "";
  if (previous.created_at.slice(0, 10) >= today) return "Already attempted today (UTC)";
  if (previous.tree === tree) return "Source tree unchanged since the last build attempt";
  return "";
}

export function stableVersion(base, tags) {
  if (release("v" + base, base).channel !== "latest") throw new Error("Expected stable desktop version");
  const compare = (a, b) => {
    const [x, y, z] = a.split(".").map(Number);
    const [i, j, k] = b.split(".").map(Number);
    return x - i || y - j || z - k;
  };
  const versions = tags.filter(tag => /^v\d+\.\d+\.\d+$/.test(tag)).map(tag => tag.slice(1));
  const last = versions.sort(compare).at(-1);
  if (last && compare(base, last) > 0) return base;
  // With no remote history, reserve the manifest version for existing builds.
  const [major, minor, patch] = (last ?? base).split(".");
  return [major, minor, Number(patch) + 1].join(".");
}

// The workflow serializes each branch. Record the attempt before starting CI
// so a cancellation or failure cannot cause another build of the same tree.
function plan() {
  const { SOURCE, GITHUB_REPOSITORY, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY,
    GITHUB_RUN_NUMBER, PREVIEW } = process.env;
  if (!["main", "nightly"].includes(SOURCE)) throw new Error("Unknown source branch");
  const sha = git("rev-parse", "HEAD");
  git("merge-base", "--is-ancestor", sha, "origin/" + SOURCE);
  if (git("status", "--porcelain")) throw new Error("Release checkout must be clean");
  const environment = "desktop-" + SOURCE;
  const path = "repos/" + GITHUB_REPOSITORY + "/deployments";
  const api = (url, body) => JSON.parse(execFileSync("gh", ["api", url,
    ...(body ? ["--method", "POST", "--input", "-"] : [])], { encoding: "utf8", input: JSON.stringify(body) }));
  const [previous] = api(path + "?task=desktop-build&environment=" + environment + "&per_page=1");
  if (previous) previous.tree = git("rev-parse", previous.sha + "^{tree}");
  const reason = skipReason(new Date().toISOString().slice(0, 10), git("rev-parse", "HEAD^{tree}"), previous);
  const report = message => {
    console.log(message);
    appendFileSync(GITHUB_STEP_SUMMARY, SOURCE + " — " + message + "\n");
  };
  if (reason) return report(reason);
  const base = JSON.parse(readFileSync("apps/klein/package.json", "utf8")).version;
  const tags = git("tag", "--list", "v*").split("\n");
  if (previous) tags.push(previous.description); // Includes unpublished drafts.
  const version = SOURCE === "nightly" ? nightlyVersion(base, GITHUB_RUN_NUMBER) : stableVersion(base, tags);
  const tag = "v" + version;
  if (release(tag, version).branch !== SOURCE || tags.includes(tag)) throw new Error("Invalid or reused tag");
  if (PREVIEW !== "false") return report("Would build " + tag + " at " + sha);
  const deployment = api(path, { ref: sha, environment, task: "desktop-build", description: tag,
    auto_merge: false, required_contexts: [], production_environment: false });
  if (!deployment.id || deployment.sha !== sha) throw new Error("Daily build reservation failed");
  appendFileSync(GITHUB_OUTPUT, "sha=" + sha + "\ntag=" + tag + "\ndeployment=" + deployment.id + "\n");
  report("Reserved " + tag + " at " + sha);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) plan();
