import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { nightlyVersion, release } from "./release.mjs";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();

export function skipReason(today, tree, scheduled, manual, event = "schedule") {
  if (event === "workflow_dispatch") return "";
  if (scheduled && scheduled.created_at.slice(0, 10) >= today) return "Already attempted today (UTC)";
  // Manual builds update the source baseline without using the scheduled slot.
  const latest = !scheduled || manual?.id > scheduled.id ? manual : scheduled;
  if (latest?.tree === tree) return "Source tree unchanged since the last build attempt";
  return "";
}

const compare = (a, b) => {
  const [x, y, z] = a.split(".").map(Number);
  const [i, j, k] = b.split(".").map(Number);
  return x - i || y - j || z - k;
};

const stable = tag => /^v\d+\.\d+\.\d+$/.test(tag);

// The manifest names the next planned release. Once that is out, count up from
// the newest stable tag, so nobody has to edit the manifest after a release.
export function stableVersion(base, tags, bump = "patch") {
  if (release("v" + base, base).channel !== "latest") throw new Error("Expected stable desktop version");
  const last = tags.filter(stable).map(tag => tag.slice(1)).sort(compare).at(-1);
  if (!last || compare(base, last) > 0) return base;
  const [major, minor, patch] = last.split(".").map(Number);
  if (bump === "major") return [major + 1, 0, 0].join(".");
  if (bump === "minor") return [major, minor + 1, 0].join(".");
  if (bump === "patch") return [major, minor, patch + 1].join(".");
  throw new Error("Expected a patch, minor or major release");
}

// A failed or cancelled build leaves no draft, so its version can be used again.
export function reservedTags(builds, stateOf) {
  return builds.filter(build => stable(build.description ?? "") && !["failure", "error"].includes(stateOf(build)))
    .map(build => build.description);
}

// The workflow serializes each branch. Record the attempt before starting CI
// to reserve a unique version for every build, including manual retries.
function plan() {
  const { SOURCE, GITHUB_REPOSITORY, GITHUB_OUTPUT, GITHUB_STEP_SUMMARY,
    GITHUB_RUN_NUMBER, GITHUB_EVENT_NAME, PREVIEW, BUMP } = process.env;
  if (!["main", "nightly"].includes(SOURCE)) throw new Error("Unknown source branch");
  const sha = git("rev-parse", "HEAD");
  git("merge-base", "--is-ancestor", sha, "origin/" + SOURCE);
  if (git("status", "--porcelain")) throw new Error("Release checkout must be clean");
  const environment = "desktop-" + SOURCE;
  const path = "repos/" + GITHUB_REPOSITORY + "/deployments";
  const api = (url, body) => JSON.parse(execFileSync("gh", ["api", url,
    ...(body ? ["--method", "POST", "--input", "-"] : [])], { encoding: "utf8", input: JSON.stringify(body) }));
  const latestFor = task => {
    const [build] = api(path + "?task=" + task + "&environment=" + environment + "&per_page=1");
    if (build && GITHUB_EVENT_NAME !== "workflow_dispatch") build.tree = git("rev-parse", build.sha + "^{tree}");
    return build;
  };
  const scheduled = latestFor("desktop-build");
  const manual = latestFor("desktop-manual");
  const reason = skipReason(new Date().toISOString().slice(0, 10), git("rev-parse", "HEAD^{tree}"),
    scheduled, manual, GITHUB_EVENT_NAME);
  const report = message => {
    console.log(message);
    appendFileSync(GITHUB_STEP_SUMMARY, SOURCE + " — " + message + "\n");
  };
  if (reason) return report(reason);
  const base = JSON.parse(readFileSync("apps/klein/package.json", "utf8")).version;
  const tags = git("tag", "--list", "v*").split("\n");
  let version;
  if (SOURCE === "nightly") {
    // A nightly previews the next minor release, or the manifest's if higher.
    version = nightlyVersion(stableVersion(base, tags, "minor"), GITHUB_RUN_NUMBER);
  } else {
    // Unpublished drafts have no tag yet. Keep their versions reserved.
    const drafts = api(path + "?environment=" + environment + "&per_page=100")
      .filter(build => !tags.includes(build.description));
    tags.push(...reservedTags(drafts, build => api(path + "/" + build.id + "/statuses?per_page=1")[0]?.state));
    version = stableVersion(base, tags, BUMP || "patch");
  }
  const tag = "v" + version;
  if (release(tag, version).branch !== SOURCE || tags.includes(tag)) throw new Error("Invalid or reused tag");
  if (PREVIEW !== "false") return report("Would build " + tag + " at " + sha);
  const task = GITHUB_EVENT_NAME === "workflow_dispatch" ? "desktop-manual" : "desktop-build";
  const deployment = api(path, { ref: sha, environment, task, description: tag,
    auto_merge: false, required_contexts: [], production_environment: false });
  if (!deployment.id || deployment.sha !== sha) throw new Error("Daily build reservation failed");
  appendFileSync(GITHUB_OUTPUT, "sha=" + sha + "\ntag=" + tag + "\ndeployment=" + deployment.id + "\n");
  report("Reserved " + tag + " at " + sha);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) plan();
