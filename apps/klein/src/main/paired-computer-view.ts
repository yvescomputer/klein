import type { ComputerService } from "@klein-kit/computer";
import type { PairedComputerHost } from "@klein-kit/server";

type View = ReturnType<PairedComputerHost>["computer.view"];
type ViewGrant = {
  viewer: string;
  approved: boolean;
  cancel: () => void;
  timer: NodeJS.Timeout;
  lastAt: number;
  capturing: boolean;
};

/** An operator can watch only the private desktop / approved Mac window of
 * the paired session. Captures are pull-only, rate limited and discarded on
 * any change of control. Leaving the pane also cancels pending approval. */
export class PairedComputerView {
  #grant: ViewGrant | undefined;
  #epoch = 0;
  readonly #chatId: string;
  readonly #service: ComputerService;
  readonly #ask: () => Promise<boolean>;
  readonly #changed: () => void;

  constructor(chatId: string, service: ComputerService, ask: () => Promise<boolean>, changed: () => void) {
    this.#chatId = chatId;
    this.#service = service;
    this.#ask = ask;
    this.#changed = changed;
  }

  get active(): boolean {
    return this.#grant?.approved === true;
  }

  /** A card opening invalidates an in-flight capture, even when answered quickly. */
  suspend(): void {
    ++this.#epoch;
  }

  end(): void {
    const grant = this.#grant;
    if (!grant) return;
    this.#grant = undefined;
    clearTimeout(grant.timer);
    grant.cancel();
    if (grant.approved) this.#service.setPairedView(this.#chatId, false);
    this.#changed();
  }

  #status() {
    const state = this.#service.state().chats.find((chat) => chat.chatId === this.#chatId);
    if (!state?.desktop) return "missing";
    return state.stopped || state.paused || state.waiting || state.control === "user" ? "hidden" : "ready";
  }

  readonly request: View = async ({ viewer, action }) => {
    if (action === "end") {
      if (this.#grant?.viewer === viewer) this.end();
      return { state: "ended" };
    }
    if (action === "begin") {
      if (this.#grant) return { state: "denied" };
      if (this.#status() !== "ready") return { state: "missing" };
      let cancel!: () => void;
      const cancelled = new Promise<boolean>((resolve) => { cancel = () => resolve(false); });
      const grant: ViewGrant = {
        viewer, approved: false, cancel, lastAt: 0, capturing: false,
        timer: setTimeout(() => this.end(), 120_000).unref(),
      };
      this.#grant = grant;
      const allow = await Promise.race([cancelled, this.#ask().catch(() => false)]);
      if (this.#grant !== grant) return { state: "ended" };
      if (!allow) {
        this.end();
        return { state: "denied" };
      }
      clearTimeout(grant.timer);
      grant.timer = setTimeout(() => this.end(), 10_000).unref();
      grant.approved = true;
      this.#service.setPairedView(this.#chatId, true);
      this.#changed();
      return { state: "active" };
    }
    const grant = this.#grant;
    if (!grant?.approved || grant.viewer !== viewer) return { state: "ended" };
    if (grant.capturing || Date.now() - grant.lastAt < 250) return { state: "hidden" };
    grant.lastAt = Date.now();
    grant.timer.refresh();
    const status = this.#status();
    if (status !== "ready") return { state: status };
    const epoch = this.#epoch;
    grant.capturing = true;
    try {
      const frame = await this.#service.liveFrame(this.#chatId, 960).catch(() => undefined);
      if (this.#grant !== grant) return { state: "ended" };
      if (this.#epoch !== epoch || this.#status() !== "ready") return { state: "hidden" };
      if (!frame || frame.image.length > 3_000_000) return { state: "missing" };
      return { state: "active", image: frame.image.toString("base64") };
    } finally {
      grant.capturing = false;
    }
  };
}
