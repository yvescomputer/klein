// Controls an earlier tour met that this one never did, and where they were.
import { readFileSync } from "node:fs";
const [base, mine] = process.argv.slice(2);
const load = (dir) => { const seen = {}, problems = []; for (const part of ["chat", "start", "settings", "dialogs", "panels", "surfaces"]) { const t = JSON.parse(readFileSync(`${dir}/tour-${part}.json`)); Object.assign(seen, t.seen); problems.push(...t.problems); } return { seen, problems }; };
const a = load(base), b = load(mine);
const have = new Set(Object.values(b.seen).flat().map((x) => x.toLowerCase()));
const names = new Set([...have].map((x) => x.slice(x.indexOf("|") + 1)));
let missing = 0, moved = 0;
for (const [where, list] of Object.entries(a.seen)) {
  const gone = list.filter((x) => !names.has(x.slice(x.indexOf("|") + 1).toLowerCase()));
  for (const x of gone) for (const [w, l] of Object.entries(a.seen)) if (w !== where) a.seen[w] = l.filter((y) => y !== x);
  if (gone.length) { missing += gone.length; console.log(`\n${where}`); for (const x of gone) console.log("  missing  " + x); }
}
const extra = b.problems.filter((p) => !a.problems.includes(p));
if (extra.length) console.log("\nsteps that failed here but not before:\n  " + extra.join("\n  "));
console.log(`\n${missing} of ${new Set(Object.values(load(base).seen).flat()).size} earlier controls not met; ${extra.length} steps failed`);
