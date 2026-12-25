// Pets in the window: the sprite itself, the one perched on the composer
// acting out the chat, the small ones in the chat list, and the frames
// notifications show. Which pet a chat gets and what it is doing come from
// shared/pets.ts; this is the drawing and the timing.

import { ItemButton } from "./controls.js";
import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  CELL_HEIGHT,
  CELL_WIDTH,
  lookAngle,
  lookCell,
  PET_ANIMATIONS,
  PET_HEIGHTS,
  petFor,
  petStateFor,
  petVisible,
  SHEET_COLUMNS,
  SHEET_ROWS,
  type ChatActivity,
  type PetInfo,
  type PetSettings,
  type PetState,
} from "../shared/pets.js";
import { DEFAULT_PET_SETTINGS } from "../shared/pets.js";
import { attentionOf, isWaiting, lastTurnEnd, type Attention, type AttentionEntry } from "./attention.js";
import { useMediaQuery } from "./hooks.js";
import { PaneActiveContext } from "./orb.js";
import { awaitingApproval, type Tab } from "./state.js";

// ---- sheets ----------------------------------------------------------------------

/** Sheets as object URLs, by pet and version: loaded once, shared by every sprite of that pet. */
const sheets = new Map<string, Promise<string | null>>();
const loaded = new Map<string, string | null>();

const sheetKey = (pet: PetInfo) => `${pet.id}@${pet.updatedAt}`;

function loadSheet(pet: PetInfo): Promise<string | null> {
  const key = sheetKey(pet);
  let pending = sheets.get(key);
  if (pending === undefined) {
    pending = window.klein.readPetSheet(pet.id).then(
      (bytes) => {
        if (bytes === null) return null;
        const type = bytes[0] === 0x89 ? "image/png" : "image/webp";
        // The older version of a redrawn sheet isn't drawn again.
        for (const [old, url] of loaded) {
          if (old !== key && old.startsWith(`${pet.id}@`) && url !== null) URL.revokeObjectURL(url);
          if (old !== key && old.startsWith(`${pet.id}@`)) {
            loaded.delete(old);
            sheets.delete(old);
          }
        }
        return URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
      },
      () => null,
    );
    pending.then((url) => loaded.set(key, url));
    sheets.set(key, pending);
  }
  return pending;
}

/** The pet's sheet as a URL to draw from; undefined until it has loaded (or if it can't). */
export function useSheet(pet: PetInfo | undefined): string | undefined {
  const key = pet !== undefined ? sheetKey(pet) : undefined;
  const [url, setUrl] = useState<string | undefined>(() => (key !== undefined ? (loaded.get(key) ?? undefined) : undefined));
  useEffect(() => {
    if (pet === undefined || key === undefined) {
      setUrl(undefined);
      return;
    }
    const ready = loaded.get(key);
    if (ready !== undefined) {
      setUrl(ready ?? undefined);
      return;
    }
    let live = true;
    void loadSheet(pet).then((next) => live && setUrl(next ?? undefined));
    return () => {
      live = false;
    };
    // `pet` changes identity with every list it comes in; the key is what matters.
  }, [key]);
  return url;
}

/** The OS asks for less motion: sprites hold their first frame. */
export function useReducedMotion(): boolean {
  return useMediaQuery("(prefers-reduced-motion: reduce)");
}

// ---- the sprite ------------------------------------------------------------------

export interface PetSpriteProps {
  pet: PetInfo;
  state: PetState;
  /** CSS pixels tall; the width follows the cell's 192:208. */
  height: number;
  /** Play the state once and hold its last frame, instead of looping. */
  once?: boolean;
  /** Called when a state played `once` has finished. */
  onDone?: () => void;
  /** Version 2 pets only: look this way (degrees clockwise from up) instead of animating. */
  look?: number | undefined;
  className?: string;
}

/**
 * One cell of the sheet, drawn at its own size and scaled down: positions in
 * the sheet stay whole pixels, so a neighbouring cell never bleeds in.
 */
export const PetSprite = memo(function PetSprite({ pet, state, height, once = false, onDone, look, className }: PetSpriteProps) {
  const paneActive = useContext(PaneActiveContext);
  const url = useSheet(pet);
  const reduced = useReducedMotion();
  const [frame, setFrame] = useState(0);
  const done = useRef(onDone);
  done.current = onDone;
  const looking = look !== undefined && pet.version === 2;
  useEffect(() => {
    setFrame(0);
    const { durations } = PET_ANIMATIONS[state];
    if (looking || !paneActive) return;
    if (reduced) {
      // Still told when a one-off is over, so whatever waits on it moves on.
      if (!once) return;
      const timer = setTimeout(() => done.current?.(), durations.reduce((sum, ms) => sum + ms, 0));
      return () => clearTimeout(timer);
    }
    let index = 0;
    let timer: ReturnType<typeof setTimeout>;
    const next = () => {
      timer = setTimeout(() => {
        index += 1;
        if (index >= durations.length) {
          if (once) {
            done.current?.();
            return;
          }
          index = 0;
        }
        setFrame(index);
        next();
      }, durations[index]);
    };
    next();
    return () => clearTimeout(timer);
  }, [state, once, reduced, looking, paneActive, pet.id]);
  const cell = looking ? lookCell(look) : { row: PET_ANIMATIONS[state].row, column: frame };
  const scale = height / CELL_HEIGHT;
  return (
    <span
      aria-hidden="true"
      className={className !== undefined ? `pet-sprite ${className}` : "pet-sprite"}
      data-state={looking ? "look" : state}
      style={{ width: Math.round(CELL_WIDTH * scale), height }}
    >
      {url !== undefined && (
        <span
          className="pet-cell"
          style={{
            backgroundImage: `url("${url}")`,
            backgroundPosition: `-${cell.column * CELL_WIDTH}px -${cell.row * CELL_HEIGHT}px`,
            backgroundSize: `${SHEET_COLUMNS * CELL_WIDTH}px ${SHEET_ROWS[pet.version] * CELL_HEIGHT}px`,
            transform: `scale(${scale})`,
          }}
        />
      )}
    </span>
  );
});

// ---- which pet, where ------------------------------------------------------------

export interface PetEnvironment {
  pets: readonly PetInfo[];
  settings: PetSettings;
  /** The pet a chat gets (its project's, its agent's, or the default). */
  petFor: (chat: Pick<Tab, "projectId" | "provider">) => PetInfo | undefined;
  /** The chat that needs an answer from the user, other than `tabId`. */
  waitingElsewhere: (tabId: string | undefined) => AttentionEntry | undefined;
  /** Bring a chat forward. */
  focusTab: (tabId: string) => void;
}

const NO_PETS: PetEnvironment = {
  pets: [],
  settings: DEFAULT_PET_SETTINGS,
  petFor: () => undefined,
  waitingElsewhere: () => undefined,
  focusTab: () => undefined,
};

export const PetContext = createContext<PetEnvironment>(NO_PETS);

export function usePets(): PetEnvironment {
  return useContext(PetContext);
}

/** What a chat is doing, as its pet sees it. */
export function chatActivity(tab: Tab): ChatActivity {
  const attention = attentionOf(tab);
  return {
    running: tab.running || tab.status === "starting",
    waiting: awaitingApproval(tab),
    ...(attention !== undefined && !isWaiting(attention) ? { ended: attention as "done" | "failed" | "stopped" } : {}),
  };
}

// ---- on the composer -------------------------------------------------------------

/** A one-off the pet acts out before going back to what the chat is doing. */
type Burst = "jumping" | "failed" | "waving";

/** Beyond this, the pointer is too far away to be looked at. */
const LOOK_RANGE = 640;

/**
 * The pet sitting on the composer's top edge. It does what the chat is
 * doing: works while a turn runs, asks while an approval waits, jumps when a
 * turn finishes and slumps when one fails. When another chat is waiting on
 * the user, it walks to the side of the composer nearest that chat and asks
 * there; clicking it goes to that chat. Version 2 pets watch the pointer.
 */
export const ComposerPet = memo(function ComposerPet({ tab, variant, active = true }: { tab: Tab; variant: "dock" | "hero"; active?: boolean }) {
  const env = usePets();
  // A chat's pane in the back waits at home, so the walk is seen once it's in front.
  const paneActive = useContext(PaneActiveContext) && active;
  const pet = env.petFor(tab);
  const activity = chatActivity(tab);
  // A new chat's page greets; calling the user off to other chats is for chats.
  const elsewhere = variant === "dock" ? env.waitingElsewhere(tab.id) : undefined;
  const height = PET_HEIGHTS[env.settings.size];

  // Turns ending while the chat is in front: a jump for done, a slump for failed.
  const [burst, setBurst] = useState<Burst | undefined>(variant === "hero" ? "waving" : undefined);
  const wasRunning = useRef(activity.running);
  useEffect(() => {
    const was = wasRunning.current;
    wasRunning.current = activity.running;
    if (activity.running) {
      setBurst(undefined);
      return;
    }
    if (!was || tab.status === "draft") return;
    const end = lastTurnEnd(tab);
    setBurst(end === "failed" ? "failed" : end === "done" ? "jumping" : undefined);
    // Only the turn ending matters; the tab changes all the time.
  }, [activity.running]);

  // Off to the side of the chat that's waiting, or home on the right.
  const perch = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState<"left" | "right">("right");
  const [walking, setWalking] = useState<"left" | "right" | undefined>(undefined);
  const target = paneActive && elsewhere !== undefined && !activity.waiting ? "left" : "right";
  useLayoutEffect(() => {
    if (target === side) return;
    setWalking(target);
    setSide(target);
  }, [target, side]);
  // Arriving ends the walk; this is for when no transition runs (reduced motion, hidden pane).
  useEffect(() => {
    if (walking === undefined) return;
    const timer = setTimeout(() => setWalking(undefined), 1600);
    return () => clearTimeout(timer);
  }, [walking, side]);

  const look = useLook(
    perch,
    paneActive && pet?.version === 2 && burst === undefined && walking === undefined && !activity.running && !activity.waiting && elsewhere === undefined,
    height,
  );
  const onClick = useCallback(() => {
    if (elsewhere !== undefined && !activity.waiting) env.focusTab(elsewhere.tab.id);
    else setBurst("waving");
  }, [activity.waiting, elsewhere, env]);

  if (pet === undefined) return null;
  const visible = petVisible(env.settings.visibility, activity) || elsewhere !== undefined || burst !== undefined;
  if (!visible) return null;

  const state: PetState =
    walking === "left"
      ? "running-left"
      : walking === "right"
        ? "running-right"
        : burst ?? (elsewhere !== undefined && !activity.waiting ? "waiting" : petStateFor(activity));
  const label =
    elsewhere !== undefined && !activity.waiting
      ? `${pet.name}: ${elsewhere.tab.title} is ${elsewhere.kind === "question" ? "asking you something" : "waiting on your approval"}. Click to go there.`
      : `${pet.name}${activity.waiting ? ": waiting on you" : activity.running ? ": working" : ""}`;
  return (
    <div
      className="pet-perch"
      data-side={side}
      data-variant={variant}
      data-walking={walking !== undefined ? "true" : "false"}
      ref={perch}
      style={{ "--pet-height": `${height}px` } as React.CSSProperties}
      onTransitionEnd={(event) => {
        if (event.propertyName === "left") setWalking(undefined);
      }}
    >
      <ItemButton kind="tile" aria-label={label} className="pet-button" title={label} onClick={onClick}>
        <PetSprite
          height={height}
          look={look}
          once={burst !== undefined && walking === undefined}
          pet={pet}
          state={state}
          onDone={() => setBurst(undefined)}
        />
      </ItemButton>
    </div>
  );
});

/** Where the pointer is, as a look direction, while it's near the pet but not on it. */
function useLook(perch: React.RefObject<HTMLElement>, enabled: boolean, height: number): number | undefined {
  const [look, setLook] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (!enabled) {
      setLook(undefined);
      return;
    }
    let frame = 0;
    let pointer: { x: number; y: number } | undefined;
    const update = () => {
      frame = 0;
      const box = perch.current?.getBoundingClientRect();
      if (box === undefined || pointer === undefined) return;
      const dx = pointer.x - (box.left + box.width / 2);
      const dy = pointer.y - (box.top + box.height * 0.4);
      const distance = Math.hypot(dx, dy);
      // On the pet itself, or far off: it just idles.
      setLook(distance < height * 0.6 || distance > LOOK_RANGE ? undefined : lookAngle(dx, dy));
    };
    const onMove = (event: PointerEvent) => {
      pointer = { x: event.clientX, y: event.clientY };
      if (frame === 0) frame = requestAnimationFrame(update);
    };
    const onLeave = () => {
      pointer = undefined;
      setLook(undefined);
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", onLeave);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
    };
  }, [enabled, height, perch]);
  return look;
}

// ---- in the chat list ------------------------------------------------------------

/** What a chat's pet shows beside it in the list, if anything: only chats working or needing you. */
export function listPetState(running: boolean, attention: Attention | undefined): PetState | undefined {
  if (attention === "approval" || attention === "question") return "waiting";
  if (running) return "running";
  if (attention === "failed") return "failed";
  if (attention === "done") return "review";
  return undefined;
}

/** A chat's pet, small, in its tab or sidebar row. */
export function ListPet({ pet, state }: { pet: PetInfo; state: PetState }) {
  return <PetSprite className="list-pet" height={20} pet={pet} state={state} />;
}

// ---- in notifications ------------------------------------------------------------

const icons = new Map<string, Promise<Uint8Array | undefined>>();

/**
 * One frame of a pet as a PNG, for a notification's icon: from the middle of
 * the state, where the pose says the most.
 */
export function petIcon(pet: PetInfo, state: PetState): Promise<Uint8Array | undefined> {
  const key = `${sheetKey(pet)}:${state}`;
  let pending = icons.get(key);
  if (pending === undefined) {
    pending = loadSheet(pet).then(async (url) => {
      if (url === null) return undefined;
      const image = new Image();
      image.src = url;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = CELL_WIDTH;
      canvas.height = CELL_HEIGHT;
      const context = canvas.getContext("2d");
      if (context === null) return undefined;
      const { row, durations } = PET_ANIMATIONS[state];
      const column = Math.floor(durations.length / 2);
      context.drawImage(image, column * CELL_WIDTH, row * CELL_HEIGHT, CELL_WIDTH, CELL_HEIGHT, 0, 0, CELL_WIDTH, CELL_HEIGHT);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      return blob === null ? undefined : new Uint8Array(await blob.arrayBuffer());
    }).catch(() => undefined);
    icons.set(key, pending);
  }
  return pending;
}

/** Settings' previews: the states a pet can show, in the order worth seeing them. */
export const PREVIEW_STATES: readonly PetState[] = ["idle", "running", "waiting", "review", "jumping", "failed", "waving"];

/** A pet's environment for the app: which pet each chat gets, and who's waiting where. */
export function usePetEnvironment(input: {
  pets: readonly PetInfo[];
  settings: PetSettings;
  projectPets: ReadonlyMap<string, string | undefined>;
  tabs: readonly Tab[];
  /** Optional pre-filtered subset of tabs with waiting attention to avoid rescanning all tabs per render. */
  waitingTabs?: readonly Tab[];
  focusTab: (tabId: string) => void;
}): PetEnvironment {
  const { pets, settings, projectPets, tabs, waitingTabs, focusTab } = input;
  const forChat = useCallback(
    (chat: Pick<Tab, "projectId" | "provider">) =>
      petFor(settings, pets, { provider: chat.provider, projectPet: projectPets.get(chat.projectId) }),
    [pets, projectPets, settings],
  );
  // Only who's waiting matters here, so the environment doesn't change with every streamed token.
  const waiting = waitingTabs ?? tabs.filter((tab) => {
    const kind = attentionOf(tab);
    return kind !== undefined && isWaiting(kind);
  });
  const waitingKey = waiting.length === 0 ? "" : waiting.map((tab) => `${tab.id}:${attentionOf(tab)}:${tab.title}`).join("|");
  const waitingRef = useRef(waiting);
  waitingRef.current = waiting;
  const waitingElsewhere = useCallback(
    (tabId: string | undefined) => {
      const tab = waitingRef.current.find((entry) => entry.id !== tabId);
      const kind = tab !== undefined ? attentionOf(tab) : undefined;
      return tab !== undefined && kind !== undefined ? { tab, kind } : undefined;
    },
    [waitingKey],
  );
  return useMemo(
    () => ({ pets, settings, petFor: forChat, waitingElsewhere, focusTab }),
    [pets, settings, forChat, waitingElsewhere, focusTab],
  );
}
