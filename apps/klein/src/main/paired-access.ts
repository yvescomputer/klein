import { ACCESS_LEVELS, type AccessLevel, type PairedAccess } from "../shared/machines.js";

interface PairedAccessOptions {
  get: () => PairedAccess;
  setWork: (allowed: boolean) => Promise<void>;
  setScreen: (allowed: boolean) => void;
  setAgents: (allowed: boolean) => void;
  /** Klein's own question to the person at this computer, outside the page. */
  confirm: (message: string, detail: string, action: string) => Promise<boolean>;
}

const EVERY = "This holds for every device paired with this computer, now or later. ";
const QUESTIONS: Record<Exclude<AccessLevel, "chat">, [message: string, detail: string]> = {
  work: ["Let paired devices work on this computer?", EVERY +
    "They can open a terminal, run commands as you, and read and change your files."],
  screen: ["Let paired devices see and control this computer?", EVERY +
    "They can see this screen, type and click, and unlock it with your password. " +
    "They can also open a terminal, run commands as you, and read and change your files. " +
    "You are still asked before an agent on a paired computer uses apps here."],
};

/**
 * The one choice about what paired devices may do here. Only Klein's window
 * makes it, over "remote:set-access": no tool, paired device or settings
 * patch gets here. More access is asked for first, less applies at once.
 */
export async function setPairedAccess(options: PairedAccessOptions, level: AccessLevel): Promise<void> {
  if (!Object.hasOwn(ACCESS_LEVELS, level)) throw new Error("Choose what paired devices may do.");
  const next = ACCESS_LEVELS[level];
  const now = options.get();
  const more = (next.work && !now.work) || (next.screen && !now.screen) || (next.agents && !now.agents);
  if (more && level !== "chat" && !await options.confirm(...QUESTIONS[level], "Allow")) return;
  // What is taken away goes first, so a failure half way never leaves more than was asked for.
  if (!next.agents) options.setAgents(false);
  if (!next.screen) options.setScreen(false);
  if (next.work !== now.work) await options.setWork(next.work);
  if (next.screen) options.setScreen(true);
  if (next.agents) options.setAgents(true);
}
