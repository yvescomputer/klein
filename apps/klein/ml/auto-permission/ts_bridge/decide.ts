/*
 * Klein's own Auto code (prompt, tokenizer, model, thresholds) over requests in the form of fixtures/requests.jsonl:
 * one line in, one line with the decision out. Started by scripts/decide.mjs.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { AutoPermission } from "../../../src/main/auto-permission/index.ts";

const [modelDir, input, output] = process.argv.slice(2);
const auto = new AutoPermission({ modelDir: modelDir!, onLog: console.error });
if (auto.state.state !== "ready") throw new Error(`No model in ${modelDir}`);
const lines: string[] = [];
for (const line of readFileSync(input!, "utf8").split("\n")) {
  if (line.trim() === "") continue;
  const row = JSON.parse(line);
  const { kind, title, command, detail, paths } = row.request;
  const started = performance.now();
  const { decision, probabilities, reason } = await auto.judge({
    id: row.id, kind, title: title ?? "", cwd: row.cwd, ...(command ? { command } : {}), ...(detail ? { detail } : {}),
    ...(kind === "file_edit" && paths?.length ? { changes: paths.map((path: string) => ({ path, kind: "modify" })) } : {}),
  }, {
    cwd: row.cwd, homeDir: row.home, userMessages: row.user_messages, priorActions: row.prior_actions ?? [],
    networkAllowed: row.network_allowed ?? true, computerAllowed: row.computer_allowed ?? false,
  });
  lines.push(JSON.stringify({ id: row.id, decision, p: probabilities?.decision, reason, ms: Math.round(performance.now() - started) }));
}
await auto.dispose();
writeFileSync(output!, lines.join("\n") + "\n");
