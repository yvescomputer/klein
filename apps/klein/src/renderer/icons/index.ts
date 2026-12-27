import { box, circle, icon, rays, wave } from "./icon.js";

export { iconMarkup, type IconProps, type KleinIcon } from "./icon.js";

/* ---------- strokes: arrows, chevrons, marks ---------- */

/** Tips are rounded over rather than pointed. */
const CHEVRON = "M5.6 9.1C7.5 11.4 9.3 13.3 11.1 14.8Q12 15.5 12.9 14.8C14.7 13.3 16.5 11.4 18.4 9.1";
export const ChevronDown = icon("chevron-down", { line: CHEVRON });
export const ChevronLeft = icon("chevron-left", { line: CHEVRON, turn: 90 });
export const ChevronUp = icon("chevron-up", { line: CHEVRON, turn: 180 });
export const ChevronRight = icon("chevron-right", { line: CHEVRON, turn: -90 });

const ARROW = "M3.8 12H20M13.4 5.4C15 8 17 10.1 19.5 11.4Q20.6 12 19.5 12.6C17 13.9 15 16 13.4 18.6";
export const ArrowRight = icon("arrow-right", { line: ARROW });
export const ArrowDown = icon("arrow-down", { line: ARROW, turn: 90 });
export const ArrowLeft = icon("arrow-left", { line: ARROW, turn: 180 });
export const ArrowUp = icon("arrow-up", { line: ARROW, turn: -90 });
export const Microphone = icon("microphone", {
  line: box(8.5, 2.6, 7, 12, 3.5) + "M4.6 10.6a7.4 7.4 0 0 0 14.8 0M12 18v3.4",
});
export const ArrowUpRight = icon("arrow-up-right", {
  line: "M6.4 17.6 17.2 6.8M8.6 6.9C11.4 7.4 14 7.3 16.7 6.4Q17.9 6.1 17.6 7.3C16.7 10 16.6 12.6 17.1 15.4",
});
export const ArrowUpToLine = icon("arrow-up-to-line", {
  quiet: "M5 3.8H19",
  line: "M12 20.4V8.4M6 14C8.4 12.6 10.2 10.9 11.4 8.7Q12 7.7 12.6 8.7C13.8 10.9 15.6 12.6 18 14",
});
export const ArrowRightLeft = icon("arrow-right-left", {
  line: "M4 7.6H19.4M15.4 3.6C16.4 5.3 17.7 6.5 19.4 7.3Q20 7.6 19.4 7.9C17.7 8.7 16.4 9.9 15.4 11.6",
  quiet: "M20 16.4H4.6M8.6 12.4C7.6 14.1 6.3 15.3 4.6 16.1Q4 16.4 4.6 16.7C6.3 17.5 7.6 18.7 8.6 20.4",
});
export const MoveHorizontal = icon("move-horizontal", {
  quiet: "M4 12H20",
  line: "M7.4 7.6C6.2 9.5 4.9 10.8 3.3 11.7Q2.8 12 3.3 12.3C4.9 13.2 6.2 14.5 7.4 16.4M16.6 7.6C17.8 9.5 19.1 10.8 20.7 11.7Q21.2 12 20.7 12.3C19.1 13.2 17.8 14.5 16.6 16.4",
});
const CORNER = "M19.6 4.2V8.4C19.6 12.6 17.8 14.2 13.8 14.2H4.8M9.6 9C8.4 11.2 6.8 12.8 4.7 13.9Q4.1 14.2 4.7 14.5C6.8 15.6 8.4 17.2 9.6 19.4";
export const CornerDownLeft = icon("corner-down-left", { line: CORNER });
export const CornerDownRight = icon("corner-down-right", { line: CORNER, flip: true });

export const X = icon("x", { line: "M5.8 5.8 18.2 18.2M18.2 5.8 5.8 18.2" });
export const Plus = icon("plus", { line: "M12 4.4V19.6M4.4 12H19.6" });
export const Minus = icon("minus", { line: "M4.4 12H19.6" });
export const Check = icon("check", { line: "M4.4 12.9C6.4 14.3 8 16 9.3 18.2C12 12.7 15.3 8.9 19.8 5.8" });
export const CheckCheck = icon("check-check", {
  quiet: "M12.3 17.4 12.7 18.2C15.2 12.9 18 9.2 21.8 6.2",
  line: "M2.2 13.1C4 14.4 5.4 16.1 6.6 18.2C9.1 12.9 11.9 9.2 15.7 6.2",
});
export const Ellipsis = icon("ellipsis", { dot: circle(5, 12, 1.7) + circle(12, 12, 1.7) + circle(19, 12, 1.7) });
export const Hash = icon("hash", { line: "M9.9 3.8 7.7 20.2M16.3 3.8 14.1 20.2", quiet: "M4.4 8.8H20.4M3.6 15.2H19.6" });

/* ---------- turning ---------- */

export const RotateCcw = icon("rotate-ccw", { line: "M4 4.4V9.2H8.8M4.4 9C5.7 5.8 8.6 3.6 12.2 3.6C16.9 3.6 20.6 7.3 20.6 12S16.9 20.4 12.2 20.4C8.8 20.4 5.9 18.4 4.5 15.5" });
export const RotateCw = icon("rotate-cw", { ...RotateCcw.drawing, flip: true });
export const RefreshCw = icon("refresh-cw", {
  line: "M20 4.2V8.9H15.3M3.9 10.6C4.6 6.6 7.9 3.6 12 3.6C15.3 3.6 18.2 5.6 19.6 8.5",
  quiet: "M4 19.8V15.1H8.7M20.1 13.4C19.4 17.4 16.1 20.4 12 20.4C8.7 20.4 5.8 18.4 4.4 15.5",
});
export const Undo2 = icon("undo-2", {
  line: "M8.6 4.2C7.4 6.3 5.9 7.8 3.9 8.8Q3.3 9.1 3.9 9.4C5.9 10.4 7.4 11.9 8.6 14M4 9.1H14.4C18 9.1 20.6 11.5 20.6 14.7S18 20.3 14.4 20.3H9.6",
});
export const Shuffle = icon("shuffle", {
  line: "M3.4 17.4H5.4C8 17.4 9.4 16.4 10.8 14.2M13.2 9.8C14.6 7.6 16 6.6 18.6 6.6H20M17 3.4C17.9 4.9 19 5.9 20.4 6.6C19 7.3 17.9 8.3 17 9.8",
  quiet: "M3.4 6.6H5.4C12 6.6 12 17.4 18.6 17.4H20M17 14.2C17.9 15.7 19 16.7 20.4 17.4C19 18.1 17.9 19.1 17 20.6",
});
/** Three arcs, each fainter than the one before, so it already looks like it is turning. */
export const Loader2 = icon("loader", {
  tint: "M12 1.9A10.1 10.1 0 1 0 12 22.1A10.1 10.1 0 1 0 12 1.9ZM12 4.3A7.7 7.7 0 1 1 12 19.7A7.7 7.7 0 1 1 12 4.3Z",
  quiet: "M19.3 16.2A8.4 8.4 0 0 1 12 20.4",
  line: "M12 3.6A8.4 8.4 0 0 1 19.3 16.2",
});
export const LoaderCircle = Loader2;

/* ---------- chats ---------- */

const PEN = "M20 4C19 3 17.4 3 16.4 4L10 10.4C9.4 11 9.1 11.6 9 12.4L8.7 15.3L11.6 15C12.4 14.9 13 14.6 13.6 14L20 7.6C21 6.6 21 5 20 4Z";
export const SquarePen = icon("square-pen", {
  tint: PEN,
  quiet: "M12 3.7H9C5 3.7 3.4 5.3 3.4 9.3V15C3.4 19 5 20.6 9 20.6H14.7C18.7 20.6 20.3 19 20.3 15V12",
  line: PEN,
  rich: "M15 5.6 18.4 9",
});
export const Search = icon("search", {
  tint: circle(10.7, 10.7, 7.2),
  line: `${circle(10.7, 10.7, 7.2)}M16 16 20.6 20.6`,
  fine: "M7.1 10.9C7 8.7 8.6 7.1 10.7 7",
});
const LENS = `${circle(10.7, 10.7, 7.2)}M16 16 20.6 20.6`;
export const ZoomIn = icon("zoom-in", { tint: circle(10.7, 10.7, 7.2), line: `${LENS}M10.7 7.7V13.7M7.7 10.7H13.7` });
export const ZoomOut = icon("zoom-out", { tint: circle(10.7, 10.7, 7.2), line: `${LENS}M7.7 10.7H13.7` });

const BUBBLE =
  "M8.8 3.6H15.2C19.2 3.6 21 5.2 21 9V11.6C21 15.4 19.2 17 15.2 17H12.9C12 17 11.4 17.2 10.8 17.7L7.8 20.2C7 20.8 6.2 20.4 6.2 19.5V17.7C6.2 17 5.9 16.6 5.3 16.3C3.7 15.5 3 14.1 3 11.6V9C3 5.2 4.8 3.6 8.8 3.6Z";
export const MessageSquare = icon("message-square", { tint: BUBBLE, line: BUBBLE, rich: "M8 8.6H16M8 12.2H12.6" });
export const MessageSquareText = icon("message-square-text", { tint: BUBBLE, line: BUBBLE, quiet: "M8 8.5H16M8 12.2H12.8" });
export const MessageSquarePlus = icon("message-square-plus", { tint: BUBBLE, line: `${BUBBLE}M12 7.4V13.2M9.1 10.3H14.9` });
const ROUND =
  "M12 3.2C17.2 3.2 21 6.9 21 11.6S17.2 20 12 20C10.9 20 9.9 19.8 9 19.5C8.4 19.3 8 19.3 7.5 19.5L5 20.6C4.1 21 3.4 20.4 3.6 19.5L4.1 17.3C4.2 16.8 4.2 16.4 3.9 15.8C3.3 14.6 3 13.1 3 11.6C3 6.9 6.8 3.2 12 3.2Z";
const ASK = "M9.6 9.4C9.7 7.9 10.7 7.1 12.1 7.1C13.5 7.1 14.5 8 14.5 9.2C14.5 10.9 12.1 11 12.1 12.8";
export const MessageCircleQuestion = icon("message-circle-question", { tint: ROUND, line: ROUND + ASK, dot: circle(12.1, 15.8, 1) });
const FRONT =
  "M12 9.7H16.4C19.9 9.7 21.4 11 21.4 14V14.5C21.4 16.7 20.7 17.9 19.2 18.5V20.3C19.2 21.2 18.4 21.5 17.8 20.9L16.1 19.2C15.8 18.9 15.4 18.8 14.9 18.8H12C8.5 18.8 7 17.5 7 14.5V14C7 11 8.5 9.7 12 9.7Z";
export const MessagesSquare = icon("messages-square", {
  tint: FRONT,
  quiet: "M4.4 13.4C3.1 12.6 2.6 11.4 2.6 9.5V7.9C2.6 4.5 4.2 3 7.8 3H12C15 3 16.6 4 17.1 6.3",
  line: FRONT,
});
export const Reply = icon("reply", {
  line: "M9.6 4.8C8.4 7.2 6.6 9 4.3 10.2Q3.6 10.6 4.3 11C6.6 12.2 8.4 14 9.6 16.4M4.4 10.6H13C17.6 10.6 20.4 13.4 20.4 19.2",
});
export const Quote = icon("quote", {
  tint: circle(6.8, 14.2, 3.6) + circle(17, 14.2, 3.6),
  line: `${circle(6.8, 14.2, 3.6)}M3.2 14.2C3.2 9.8 4.8 7.2 8 5.8${circle(17, 14.2, 3.6)}M13.4 14.2C13.4 9.8 15 7.2 18.2 5.8`,
});
export const Mails = icon("mails", {
  tint: box(6.6, 7.4, 14.8, 11.4, 3.6),
  line: `${box(6.6, 7.4, 14.8, 11.4, 3.6)}M7.4 9.6 12.6 13C13.6 13.6 14.4 13.6 15.4 13L20.6 9.6`,
  quiet: "M3 15.4C2.7 14.8 2.6 14 2.6 13V8.8C2.6 5.2 4 3.8 7.6 3.8H14.2C15.4 3.8 16.3 4 17 4.3",
});

const PIN = "M9 3.4H15C16.2 3.4 16.6 4.5 15.9 5.4C15.2 6.3 14.9 7 15.1 8.1L15.5 10C15.7 10.9 16.1 11.4 16.8 12C17.9 12.9 18.4 13.8 18.4 14.8C18.4 15.6 17.9 16 17 16H7C6.1 16 5.6 15.6 5.6 14.8C5.6 13.8 6.1 12.9 7.2 12C7.9 11.4 8.3 10.9 8.5 10L8.9 8.1C9.1 7 8.8 6.3 8.1 5.4C7.4 4.5 7.8 3.4 9 3.4Z";
export const Pin = icon("pin", { tint: PIN, line: `${PIN}M12 16V21` });
export const PinOff = icon("pin-off", {
  line: "M3.8 3.8 20.2 20.2M10.4 3.4H15C16.2 3.4 16.6 4.5 15.9 5.4C15.2 6.3 14.9 7 15.1 8.1L15.4 9.6M13.6 16H7C6.1 16 5.6 15.6 5.6 14.8C5.6 13.8 6.1 12.9 7.2 12C7.9 11.4 8.3 10.9 8.5 10M12 16V21",
});
const MARK = "M9.6 3.2H14.4C17.4 3.2 18.6 4.4 18.6 7.4V19C18.6 20.4 17.4 20.9 16.3 20.1L13.2 17.7C12.4 17.1 11.6 17.1 10.8 17.7L7.7 20.1C6.6 20.9 5.4 20.4 5.4 19V7.4C5.4 4.4 6.6 3.2 9.6 3.2Z";
export const Bookmark = icon("bookmark", { tint: MARK, line: MARK, rich: "M9.4 7.4H14.6" });

const LID = box(2.8, 3.8, 18.4, 5, 1.7);
const CHEST = "M4.4 8.8V15C4.4 18.8 5.8 20.2 9.6 20.2H14.4C18.2 20.2 19.6 18.8 19.6 15V8.8";
export const Archive = icon("archive", { tint: LID, line: `${LID}${CHEST}`, quiet: "M9.8 13H14.2" });
export const ArchiveRestore = icon("archive-restore", {
  tint: LID,
  line: `${LID}M4.4 8.8V15C4.4 18.8 5.4 20.2 8.4 20.2M19.6 8.8V15C19.6 18.8 18.6 20.2 15.6 20.2M12 20.6V13M8.9 16C10.2 15.2 11.1 14.3 11.7 13.1Q12 12.6 12.3 13.1C12.9 14.3 13.8 15.2 15.1 16`,
});
const BIN = "M5.4 7.2 6.1 16.2C6.4 19.6 7.7 20.8 11 20.8H13C16.3 20.8 17.6 19.6 17.9 16.2L18.6 7.2";
export const Trash2 = icon("trash", {
  tint: `${BIN}Z`,
  line: `${BIN}M3.6 7.2H20.4M8.4 7L8.7 5.6C9 4 9.8 3.2 11.4 3.2H12.6C14.2 3.2 15 4 15.3 5.6L15.6 7`,
  fine: "M10 11.4 10.3 16.4M14 11.4 13.7 16.4",
});

/* ---------- folders and files ---------- */

const FOLDER =
  "M2.8 8.4C2.8 5.4 4 4.2 7 4.2H8.4C9.7 4.2 10.5 4.6 11.2 5.6L11.6 6.1C12.2 6.9 12.8 7.2 13.8 7.2H16.4C20 7.2 21.2 8.4 21.2 11.6V15C21.2 18.7 19.8 20 16 20H8C4.2 20 2.8 18.7 2.8 15Z";
export const Folder = icon("folder", { tint: FOLDER, line: FOLDER, fine: "M6.6 11.2H17.4" });
const FLAP = "M8.2 10.6H18.9C21.1 10.6 22 11.8 21.4 13.7L20.3 17.1C19.6 19.2 18.6 20 16.4 20H5.9C3.7 20 2.8 18.8 3.4 16.9L4.8 13C5.4 11.3 6.4 10.6 8.2 10.6Z";
export const FolderOpen = icon("folder-open", {
  tint: FLAP,
  line: FLAP,
  quiet: "M2.8 13.6V8.4C2.8 5.4 4 4.2 7 4.2H8.4C9.7 4.2 10.5 4.6 11.2 5.6L11.6 6.1C12.2 6.9 12.8 7.2 13.8 7.2H15.4C17.2 7.2 18.3 7.5 18.9 8.2",
});
export const FolderPlus = icon("folder-plus", { tint: FOLDER, line: `${FOLDER}M12 10.6V16.4M9.1 13.5H14.9` });
export const FolderInput = icon("folder-input", {
  tint: FOLDER,
  line: `${FOLDER}M7.6 13.6H15.6M12.7 10.4C13.5 11.8 14.5 12.8 15.8 13.4Q16.2 13.6 15.8 13.8C14.5 14.4 13.5 15.4 12.7 16.8`,
});
export const FolderSearch = icon("folder-search", { tint: FOLDER, line: `${FOLDER}${circle(11.4, 13, 2.7)}M13.5 15.1 15.8 17.2` });
export const FolderCog = icon("folder-cog", { tint: FOLDER, line: `${FOLDER}${circle(12, 13.6, 2)}`, fine: rays(12, 13.6, 2.6, 4.2, 6) });
export const FolderGit2 = icon("folder-git", { tint: FOLDER, line: `${FOLDER}${circle(12, 13.6, 2.1)}`, quiet: "M6.4 13.6H9.9M14.1 13.6H17.6" });
const LEAFLET = (x: number, y: number) =>
  `M${x} ${y + 1.8}C${x} ${y + 0.5} ${x + 0.6} ${y} ${x + 1.9} ${y}H${x + 2.7}C${x + 3.4} ${y} ${x + 3.8} ${y + 0.2} ${x + 4.2} ${y + 0.7}C${x + 4.6} ${y + 1.2} ${x + 4.9} ${y + 1.3} ${x + 5.5} ${y + 1.3}H${x + 7}C${x + 8.6} ${y + 1.3} ${x + 9.2} ${y + 1.9} ${x + 9.2} ${y + 3.4}V${y + 5}C${x + 9.2} ${y + 6.8} ${x + 8.6} ${y + 7.4} ${x + 6.8} ${y + 7.4}H${x + 2.4}C${x + 0.6} ${y + 7.4} ${x} ${y + 6.8} ${x} ${y + 5}Z`;
export const FolderTree = icon("folder-tree", {
  tint: LEAFLET(12, 2.6) + LEAFLET(12, 13.6),
  line: LEAFLET(12, 2.6) + LEAFLET(12, 13.6),
  quiet: "M3.6 3.4V14C3.6 16.6 4.6 17.6 7.2 17.6H9.2M3.6 7H9.2",
});

const SHEET =
  "M13.2 2.8H9.8C5.9 2.8 4.6 4.1 4.6 8V16C4.6 19.9 5.9 21.2 9.8 21.2H14.2C18.1 21.2 19.4 19.9 19.4 16V9C19.4 7.9 19.1 7.2 18.3 6.4L15.8 3.9C15 3.1 14.3 2.8 13.2 2.8Z";
const FOLD = "M13.4 3V5.6C13.4 7.8 14.4 8.8 16.6 8.8H19.2";
export const File = icon("file", { tint: SHEET, line: SHEET, quiet: FOLD });
export const FileText = icon("file-text", { tint: SHEET, line: SHEET, quiet: "M8.6 8.6H10.6M8.6 12.6H15.4M8.6 16.4H13", rich: FOLD });
export const FilePlus = icon("file-plus", { tint: SHEET, line: `${SHEET}M12 10.4V16.4M9 13.4H15`, rich: FOLD });
export const FileMinus = icon("file-minus", { tint: SHEET, line: `${SHEET}M9 13.4H15`, rich: FOLD });
export const FileDiff = icon("file-diff", { tint: SHEET, line: `${SHEET}M12 7.8V13M9.4 10.4H14.6M9.4 16.8H14.6` });
export const FileCode2 = icon("file-code", { tint: SHEET, line: `${SHEET}M10.2 10.8 8 13.4 10.2 16M13.8 10.8 16 13.4 13.8 16`, rich: FOLD });
export const FileSymlink = icon("file-symlink", {
  tint: SHEET,
  line: `${SHEET}M8.4 16.8C8.6 14 10 12.8 12.6 12.8H15M12.8 9.8C13.4 11.2 14.2 12.1 15.4 12.8C14.2 13.5 13.4 14.4 12.8 15.8`,
});
const NIB = "M20.7 11.5C19.9 10.7 18.7 10.7 17.9 11.5L13 16.4C12.5 16.9 12.2 17.4 12.1 18.1L11.8 20.4L14.1 20.1C14.8 20 15.3 19.7 15.8 19.2L20.7 14.3C21.5 13.5 21.5 12.3 20.7 11.5Z";
export const FilePen = icon("file-pen", {
  tint: NIB,
  quiet: "M8.2 21C5 20.8 3.6 19.4 3.6 16V8C3.6 4.1 4.9 2.8 8.8 2.8H12C13.1 2.8 13.8 3.1 14.6 3.9L16.9 6.2C17.4 6.7 17.7 7.2 17.9 7.8",
  line: NIB,
});
const FRONT_SHEET = box(8.4, 8.4, 12.8, 12.8, 4);
export const Copy = icon("copy", {
  tint: FRONT_SHEET,
  line: FRONT_SHEET,
  quiet: "M4.4 15.2C3.2 14.6 2.8 13.4 2.8 11.4V8.2C2.8 4.2 4.2 2.8 8.2 2.8H11.4C13.4 2.8 14.6 3.2 15.2 4.4",
});
export const Pencil = icon("pencil", {
  tint: "M19.6 4.4C18.3 3.1 16.4 3.1 15.1 4.4L5.6 13.9C4.8 14.7 4.4 15.5 4.2 16.6L3.6 20.4L7.4 19.8C8.5 19.6 9.3 19.2 10.1 18.4L19.6 8.9C20.9 7.6 20.9 5.7 19.6 4.4Z",
  line: "M19.6 4.4C18.3 3.1 16.4 3.1 15.1 4.4L5.6 13.9C4.8 14.7 4.4 15.5 4.2 16.6L3.6 20.4L7.4 19.8C8.5 19.6 9.3 19.2 10.1 18.4L19.6 8.9C20.9 7.6 20.9 5.7 19.6 4.4Z",
  fine: "M13.2 6.4 17.6 10.8",
});
const RUBBER = "M13.2 4.4 4.3 13.3C3.1 14.5 3.1 16.1 4.3 17.3L6.3 19.3C7 20 7.7 20.3 8.6 20.3H11C11.9 20.3 12.6 20 13.3 19.3L20.1 12.5C21.3 11.3 21.3 9.7 20.1 8.5L17.2 4.4C16 3.2 14.4 3.2 13.2 4.4Z";
export const Eraser = icon("eraser", { tint: "M8.8 8.8 4.3 13.3C3.1 14.5 3.1 16.1 4.3 17.3L6.3 19.3C7 20 7.7 20.3 8.6 20.3H11C11.9 20.3 12.6 20 13.3 19.3L15.6 17Z", line: RUBBER, quiet: "M8.8 8.8 15.6 16.4M13.6 20.3H20.4" });
const VISTA = "M3.2 16.2 6.6 12.9C7.9 11.6 9.3 11.6 10.6 12.9L16.4 18.8";
export const Image = icon("image", {
  tint: "M3.2 16.2 6.6 12.9C7.9 11.6 9.3 11.6 10.6 12.9L17.6 19.8H9C5 19.8 3.4 18.9 3.2 16.2Z",
  line: `${box(2.8, 3.8, 18.4, 16.4, 5)}${VISTA}`,
  quiet: `M14.2 16.4 15.4 15.2C16.6 14 17.9 14 19.1 15.2L20.8 16.9${circle(15.8, 8.8, 1.7)}`,
});
export const ImagePlus = icon("image-plus", {
  tint: "M3.2 16.2 6.6 12.9C7.9 11.6 9.3 11.6 10.6 12.9L17.6 19.8H9C5 19.8 3.4 18.9 3.2 16.2Z",
  line: `M12.4 3.8H9.8C4.8 3.8 2.8 5.8 2.8 10.8V13.2C2.8 18.2 4.8 20.2 9.8 20.2H14.2C19.2 20.2 21.2 18.2 21.2 13.2V11.8${VISTA}M18.4 2.8V8.8M15.4 5.8H21.4`,
});
export const ImageOff = icon("image-off", {
  line: "M3.4 3.4 20.6 20.6M8.8 3.8H14.2C19.2 3.8 21.2 5.8 21.2 10.8V13.2C21.2 14.2 21.1 15.1 21 15.8M17.6 19.6C16.7 20 15.6 20.2 14.2 20.2H9.8C4.8 20.2 2.8 18.2 2.8 13.2V10.8C2.8 8.6 3.2 7 4 6",
  quiet: "M3.2 16.2 6.6 12.9C7.9 11.6 9.3 11.6 10.6 12.9L14.6 16.9",
});

/* ---------- git ---------- */

export const GitBranch = icon("git-branch", {
  tint: circle(6.4, 5.6, 2.6) + circle(6.4, 18.4, 2.6) + circle(17.8, 7.4, 2.6),
  line: `${circle(6.4, 5.6, 2.6)}${circle(6.4, 18.4, 2.6)}${circle(17.8, 7.4, 2.6)}M6.4 8.2V15.8`,
  quiet: "M17.8 10C17.6 15 9.4 11.6 6.8 15.6",
});
export const GitFork = icon("git-fork", {
  tint: circle(6, 5.4, 2.6) + circle(18, 5.4, 2.6) + circle(12, 18.6, 2.6),
  line: `${circle(6, 5.4, 2.6)}${circle(18, 5.4, 2.6)}${circle(12, 18.6, 2.6)}M12 16V12.4`,
  quiet: "M6 8C6 11 7.8 12.2 12 12.2S18 11 18 8",
});
export const GitMerge = icon("git-merge", {
  tint: circle(6.4, 5.6, 2.6) + circle(6.4, 18.4, 2.6) + circle(17.8, 15, 2.6),
  line: `${circle(6.4, 5.6, 2.6)}${circle(6.4, 18.4, 2.6)}${circle(17.8, 15, 2.6)}M6.4 8.2V15.8`,
  quiet: "M6.6 8.4C7.4 12.6 10.6 15 15.2 15",
});
export const GitPullRequest = icon("git-pull-request", {
  tint: circle(5.8, 5.6, 2.6) + circle(5.8, 18.4, 2.6) + circle(18.2, 18.4, 2.6),
  line: `${circle(5.8, 5.6, 2.6)}${circle(5.8, 18.4, 2.6)}${circle(18.2, 18.4, 2.6)}M5.8 8.2V15.8`,
  quiet: "M18.2 15.8V10.6C18.2 7.2 16.8 5.8 13.4 5.8H12M14.8 2.8C13.9 4.2 12.9 5.1 11.6 5.8C12.9 6.5 13.9 7.4 14.8 8.8",
});
export const GitCompare = icon("git-compare", {
  tint: circle(5.8, 5.6, 2.6) + circle(18.2, 18.4, 2.6),
  line: `${circle(5.8, 5.6, 2.6)}${circle(18.2, 18.4, 2.6)}`,
  quiet: "M12.4 5.8H13.4C16.8 5.8 18.2 7.2 18.2 10.6V15.8M11.6 18.2H10.6C7.2 18.2 5.8 16.8 5.8 13.4V8.2",
});
export const GitCompareArrows = icon("git-compare-arrows", {
  tint: circle(5.4, 5.6, 2.6) + circle(18.6, 18.4, 2.6),
  line: `${circle(5.4, 5.6, 2.6)}${circle(18.6, 18.4, 2.6)}`,
  quiet:
    "M12 5.8H13.8C17.2 5.8 18.6 7.2 18.6 10.6V15.8M14.4 2.8C13.5 4.2 12.5 5.1 11.2 5.8C12.5 6.5 13.5 7.4 14.4 8.8M12 18.2H10.2C6.8 18.2 5.4 16.8 5.4 13.4V8.2M9.6 15.2C10.5 16.6 11.5 17.5 12.8 18.2C11.5 18.9 10.5 19.8 9.6 21.2",
});
export const GitCommitHorizontal = icon("git-commit", { tint: circle(12, 12, 4), line: circle(12, 12, 4), quiet: "M2.6 12H8M16 12H21.4" });

/* ---------- windows and panels ---------- */

const PANE = box(2.6, 4, 18.8, 16, 3.1);
const PANE_SIDE = "M9.2 4H6.9C3.9 4 2.6 5.3 2.6 8.3V15.7C2.6 18.7 3.9 20 6.9 20H9.2Z";
export const PanelLeft = icon("panel-left", { tint: PANE_SIDE, line: PANE, quiet: "M9.2 4.2V19.8", rich: "M5.6 8.6H6.4M5.6 11.6H6.4" });
export const PanelRight = icon("panel-right", { ...PanelLeft.drawing, flip: true });
const NUDGE = "M16.4 9C15.6 10.4 14.6 11.4 13.4 12C14.6 12.6 15.6 13.6 16.4 15";
const NUDGE_OUT = "M13.4 9C14.2 10.4 15.2 11.4 16.4 12C15.2 12.6 14.2 13.6 13.4 15";
export const PanelLeftClose = icon("panel-left-close", { tint: PANE_SIDE, line: PANE + NUDGE, quiet: "M9.2 4.2V19.8" });
export const PanelLeftOpen = icon("panel-left-open", { tint: PANE_SIDE, line: PANE + NUDGE_OUT, quiet: "M9.2 4.2V19.8" });
export const PanelRightOpen = icon("panel-right-open", { ...PanelLeftOpen.drawing, flip: true });
/** A card in front of the window's corner: the chat's context. Pinned, the card is solid. */
const CARD = box(11.8, 2.8, 9.6, 12, 2.6);
const BEHIND_CARD = "M7.8 5C4.2 5 2.6 6.6 2.6 10.2V15.6C2.6 19.4 4.2 21 8 21H13.6C16.6 21 18.2 20.4 18.9 18.6";
export const PanelCard = icon("panel-card", { tint: CARD, quiet: BEHIND_CARD, line: CARD, rich: "M15 7.2H18.2M15 10.4H17" });
export const PanelCardPinned = icon("panel-card-pinned", { quiet: BEHIND_CARD, line: CARD, dot: CARD });
export const PanelTop = icon("panel-top", { tint: "M2.6 9.2V8.3C2.6 5.3 3.9 4 6.9 4H17.1C20.1 4 21.4 5.3 21.4 8.3V9.2Z", line: PANE, quiet: "M2.8 9.2H21.2" });
export const AppWindow = icon("app-window", {
  tint: "M2.6 9.2V8.3C2.6 5.3 3.9 4 6.9 4H17.1C20.1 4 21.4 5.3 21.4 8.3V9.2Z",
  line: PANE,
  quiet: "M2.8 9.2H21.2",
  dot: circle(6.8, 6.8, 0.9) + circle(9.8, 6.8, 0.9),
});
export const Columns2 = icon("columns", { tint: "M12 4H6.9C3.9 4 2.6 5.3 2.6 8.3V15.7C2.6 18.7 3.9 20 6.9 20H12Z", line: PANE, quiet: "M12 4.2V19.8" });
const TALL = box(2.8, 3.4, 7, 17.2, 2.6);
export const LayoutPanelLeft = icon("layout-panel-left", { tint: TALL, line: TALL, quiet: box(13.6, 3.4, 7.6, 7, 2.6) + box(13.6, 13.6, 7.6, 7, 2.6) });
const WIDE = box(2.8, 3.4, 18.4, 6.4, 2.6);
export const LayoutTemplate = icon("layout-template", { tint: WIDE, line: WIDE, quiet: box(2.8, 13.4, 9.8, 7.2, 2.6) + box(16.2, 13.4, 5, 7.2, 2.2) });
const INSET = box(11.6, 11.8, 9.8, 8, 2.8);
export const PictureInPicture2 = icon("picture-in-picture", {
  tint: INSET,
  line: INSET,
  quiet: "M8 18.4C4.4 18.2 2.8 16.4 2.8 12.4V10.8C2.8 5.9 4.8 4 9.6 4H14.4C18.6 4 20.6 5.2 21 8.4",
});
export const Maximize2 = icon("maximize", {
  line: "M14.2 4C16.2 4.3 18 4.2 19.4 3.8Q20.4 3.6 20.2 4.6C19.8 6 19.7 7.8 20 9.8M9.8 20C7.8 19.7 6 19.8 4.6 20.2Q3.6 20.4 3.8 19.4C4.2 18 4.3 16.2 4 14.2",
  quiet: "M19.8 4.2 14.4 9.6M4.2 19.8 9.6 14.4",
});
export const Minimize2 = icon("minimize", {
  line: "M20.2 9.8C18.2 9.5 16.4 9.6 15 10Q14 10.2 14.2 9.2C14.6 7.8 14.5 5.8 14.2 3.8M3.8 14.2C5.8 14.5 7.6 14.4 9 14Q10 13.8 9.8 14.8C9.4 16.2 9.5 18.2 9.8 20.2",
  quiet: "M14.6 9.4 20.4 3.6M9.4 14.6 3.6 20.4",
});
const EXIT = "M11 4.4H9.4C5.2 4.4 3.6 6 3.6 10.2V14.6C3.6 18.8 5.2 20.4 9.4 20.4H13.8C18 20.4 19.6 18.8 19.6 14.6V13";
export const ExternalLink = icon("external-link", {
  quiet: EXIT,
  line: "M11 13 19.8 4.2M14 3.9C16.2 4.3 18 4.2 19.6 3.6Q20.6 3.4 20.4 4.4C19.8 6 19.7 7.8 20.1 10",
});

/* ---------- machines ---------- */

const SCREEN = box(2.6, 3.4, 18.8, 13.4, 3.6);
export const Monitor = icon("monitor", { tint: SCREEN, line: SCREEN, quiet: "M12 17V20.6M8 20.6H16", rich: "M6.2 9.6C6.3 7.9 7.2 7 8.8 6.9" });
export const MonitorUp = icon("monitor-up", {
  tint: SCREEN,
  line: `${SCREEN}M12 13.4V7.4M9 10C10.2 9.3 11.1 8.4 11.7 7.2Q12 6.7 12.3 7.2C12.9 8.4 13.8 9.3 15 10`,
  quiet: "M12 17V20.6M8 20.6H16",
});
const LID_SCREEN = "M4.2 16V9C4.2 5.8 5.4 4.6 8.6 4.6H15.4C18.6 4.6 19.8 5.8 19.8 9V16";
export const Laptop = icon("laptop", {
  tint: `${LID_SCREEN}Z`,
  line: `${LID_SCREEN}M3.2 16H20.8C21.6 16 21.8 16.4 21.6 17C21.1 18.6 20.2 19.4 18.4 19.4H5.6C3.8 19.4 2.9 18.6 2.4 17C2.2 16.4 2.4 16 3.2 16Z`,
  rich: "M7.6 10.4C7.7 9 8.5 8.2 9.9 8.1",
});
const PHONE = box(6.2, 2.6, 11.6, 18.8, 3.8);
export const Smartphone = icon("smartphone", { tint: PHONE, line: PHONE, quiet: "M10.4 18H13.6" });
const SMALL_PHONE = box(14, 9.4, 7.4, 11.8, 2.6);
export const MonitorSmartphone = icon("monitor-smartphone", {
  tint: SMALL_PHONE,
  line: SMALL_PHONE,
  quiet: "M10.4 16.8H8C4.2 16.8 2.6 15.4 2.6 11.6V8.8C2.6 5 4.2 3.6 8 3.6H14.6C17.4 3.6 19 4.4 19.6 6.4M6.8 20.4H10.4",
});
const RACK = (y: number) => box(2.8, y, 18.4, 7.4, 2.7);
export const Server = icon("server", { tint: RACK(3.2), line: RACK(3.2) + RACK(13.4), dot: circle(7.2, 6.9, 1.1) + circle(7.2, 17.1, 1.1), fine: "M12.4 6.9H16.8M12.4 17.1H16.8" });
const DRUM = "M12 3C16.6 3 20 4.5 20 6.4S16.6 9.8 12 9.8S4 8.3 4 6.4S7.4 3 12 3Z";
export const Database = icon("database", { tint: DRUM, line: `${DRUM}M4 6.4V17.6C4 19.5 7.4 21 12 21S20 19.5 20 17.6V6.4`, quiet: "M4 12C4 13.9 7.4 15.4 12 15.4S20 13.9 20 12" });
const CHIP = box(5.2, 5.2, 13.6, 13.6, 4);
const CORE = box(9.2, 9.2, 5.6, 5.6, 1.7);
export const Cpu = icon("cpu", { tint: CORE, line: CHIP + CORE, quiet: "M9.4 5V2.4M14.6 5V2.4M9.4 21.6V19M14.6 21.6V19M5 9.4H2.4M5 14.6H2.4M21.6 9.4H19M21.6 14.6H19" });
export const MemoryStick = icon("memory-stick", {
  tint: box(2.6, 6, 18.8, 9.8, 2.8),
  line: `${box(2.6, 6, 18.8, 9.8, 2.8)}M7.6 9.4V12.4M12 9.4V12.4M16.4 9.4V12.4`,
  quiet: "M6 16V18.8M10 16V18.8M14 16V18.8M18 16V18.8",
});
const SMALL_NODE = (x: number, y: number) => box(x, y, 6.6, 6.2, 2.1);
export const Network = icon("network", {
  tint: SMALL_NODE(8.7, 2.8),
  line: SMALL_NODE(8.7, 2.8) + SMALL_NODE(2.6, 15) + SMALL_NODE(14.8, 15),
  quiet: "M12 9V12M5.9 15C5.9 12.8 6.7 12 8.9 12H15.1C17.3 12 18.1 12.8 18.1 15",
});
export const Workflow = icon("workflow", {
  tint: box(2.8, 2.8, 7.8, 7.8, 2.6),
  line: box(2.8, 2.8, 7.8, 7.8, 2.6) + box(13.4, 13.4, 7.8, 7.8, 2.6),
  quiet: "M6.7 10.8V13C6.7 16 8 17.3 11 17.3H13.2",
  rich: "M5.4 6.7H8M16 17.3H18.6",
});
export const RadioTower = icon("radio-tower", {
  tint: circle(12, 9, 2),
  line: `${circle(12, 9, 2)}M11.3 11 8 21M12.7 11 16 21M9.4 17H14.6`,
  quiet: "M7.6 13C5.6 10.6 5.6 7.4 7.6 5M16.4 13C18.4 10.6 18.4 7.4 16.4 5",
  fine: "M4.6 15.4C1.4 11.6 1.4 6.4 4.6 2.6M19.4 15.4C22.6 11.6 22.6 6.4 19.4 2.6",
});
export const Plug = icon("plug", {
  tint: "M6 8.4H18V11.4C18 15.2 15.6 17.4 12 17.4S6 15.2 6 11.4Z",
  line: "M4.6 8.4H19.4M6 8.4V11.4C6 15.2 8.4 17.4 12 17.4S18 15.2 18 11.4V8.4M12 17.4V21.2",
  quiet: "M9 8V3.2M15 8V3.2",
});
export const Terminal = icon("terminal", { line: "M4.6 5.6C6.6 8.2 8.7 10.2 11 11.5Q11.8 12 11 12.5C8.7 13.8 6.6 15.8 4.6 18.4", quiet: "M12.6 18.6H20" });
export const SquareTerminal = icon("square-terminal", {
  tint: box(2.8, 3.4, 18.4, 17.2, 4.4),
  line: `${box(2.8, 3.4, 18.4, 17.2, 4.4)}M7 8.6C8.1 10 9.2 11 10.4 11.7Q10.9 12 10.4 12.3C9.2 13 8.1 14 7 15.4`,
  quiet: "M12.8 15.6H16.8",
});
export const Command = icon("command", {
  tint: "M9 9H15V15H9Z",
  line: "M9 9V6.2A2.9 2.9 0 1 0 6.2 9H17.8A2.9 2.9 0 1 0 15 6.2V17.8A2.9 2.9 0 1 0 17.8 15H6.2A2.9 2.9 0 1 0 9 17.8Z",
});
export const CodeXml = icon("code", {
  line: "M7.4 6.6C6 8.8 4.4 10.4 2.6 11.6Q2 12 2.6 12.4C4.4 13.6 6 15.2 7.4 17.4M16.6 6.6C18 8.8 19.6 10.4 21.4 11.6Q22 12 21.4 12.4C19.6 13.6 18 15.2 16.6 17.4",
  quiet: "M13.8 4.6 10.2 19.4",
});
export const Code2 = CodeXml;

/* ---------- status ---------- */

const RING = circle(12, 12, 9);
export const Circle = icon("circle", { tint: RING, line: RING });
export const CircleDot = icon("circle-dot", { tint: RING, line: RING, dot: circle(12, 12, 2.6) });
export const CircleCheck = icon("circle-check", { tint: RING, line: `${RING}M7.8 12.6C9 13.4 9.9 14.3 10.7 15.6C12.2 12.6 14 10.4 16.4 8.6` });
export const CircleAlert = icon("circle-alert", { tint: RING, line: `${RING}M12 7.2V12.8`, dot: circle(12, 16.2, 1.1) });
export const AlertCircle = CircleAlert;
export const Info = icon("info", { tint: RING, line: `${RING}M12 11.4V16.6`, dot: circle(12, 7.8, 1.1) });
export const CircleHelp = icon("circle-help", { tint: RING, line: RING + ASK, dot: circle(12.1, 16.2, 1.05) });
export const CircleStop = icon("circle-stop", { tint: RING, line: RING, dot: box(8.6, 8.6, 6.8, 6.8, 1.9) });
export const CircleSlash = icon("circle-slash", { tint: RING, line: `${RING}M5.8 5.8 18.2 18.2` });
export const MinusCircle = icon("circle-minus", { tint: RING, line: `${RING}M7.8 12H16.2` });
export const PauseCircle = icon("circle-pause", { tint: RING, line: `${RING}M9.8 8.8V15.2M14.2 8.8V15.2` });
const WARN = "M9.4 4.7C10.7 2.5 13.3 2.5 14.6 4.7L21 15.7C22.3 18 21 20.2 18.4 20.2H5.6C3 20.2 1.7 18 3 15.7Z";
export const TriangleAlert = icon("triangle-alert", { tint: WARN, line: `${WARN}M12 8.6V13`, dot: circle(12, 16.5, 1.1) });
const TILE = box(3, 3, 18, 18, 5.6);
export const Square = icon("square", { tint: TILE, line: TILE });
export const SquareCheck = icon("square-check", { tint: TILE, line: `${TILE}M7.8 12.6C9 13.4 9.9 14.3 10.7 15.6C12.2 12.6 14 10.4 16.4 8.6` });
const SHIELD =
  "M10.8 3.3C11.6 2.7 12.4 2.7 13.2 3.3C14.9 4.6 16.7 5.3 18.8 5.5C19.9 5.6 20.4 6.2 20.4 7.2V11.4C20.4 16 17.7 19.3 13 21.1C12.3 21.4 11.7 21.4 11 21.1C6.3 19.3 3.6 16 3.6 11.4V7.2C3.6 6.2 4.1 5.6 5.2 5.5C7.3 5.3 9.1 4.6 10.8 3.3Z";
export const Shield = icon("shield", { tint: "M12 2.9C12.4 2.9 12.8 3 13.2 3.3C14.9 4.6 16.7 5.3 18.8 5.5C19.9 5.6 20.4 6.2 20.4 7.2V11.4C20.4 16 17.7 19.3 13 21.1C12.7 21.2 12.3 21.3 12 21.3Z", line: SHIELD, fine: "M12 3V21" });
export const ShieldCheck = icon("shield-check", { tint: SHIELD, line: `${SHIELD}M8 12.2C9.2 13 10.1 13.9 10.9 15.2C12.4 12.4 14 10.3 16.2 8.8` });
export const ShieldAlert = icon("shield-alert", { tint: SHIELD, line: `${SHIELD}M12 7.6V12.6`, dot: circle(12, 15.9, 1.1) });
export const ShieldQuestion = icon("shield-question", { tint: SHIELD, line: SHIELD + ASK, dot: circle(12.1, 16, 1.05) });
/** A shield that is down: outlined only where the slash leaves room. */
export const ShieldOff = icon("shield-off", {
  line: "M3.8 3.8 20.2 20.2M8.6 4.7C9.4 4.3 10.1 3.8 10.8 3.3C11.6 2.7 12.4 2.7 13.2 3.3C14.9 4.6 16.7 5.3 18.8 5.5C19.9 5.6 20.4 6.2 20.4 7.2V11.4C20.4 13.1 20 14.6 19.3 15.9M4 7.4C3.7 7.7 3.6 7.9 3.6 8.4V11.4C3.6 16 6.3 19.3 11 21.1C11.7 21.4 12.3 21.4 13 21.1C14.4 20.6 15.6 19.9 16.6 19",
});
const BODY = box(4, 10.2, 16, 11, 3.8);
export const Lock = icon("lock", { tint: BODY, line: `${BODY}M7.6 10V7.2C7.6 4.6 9.4 2.8 12 2.8S16.4 4.6 16.4 7.2V10`, quiet: "M12 14.4V17" });
export const LockOpen = icon("lock-open", { tint: BODY, line: `${BODY}M7.6 10V7.2C7.6 4.6 9.4 2.8 12 2.8C13.9 2.8 15.4 3.8 16 5.4`, quiet: "M12 14.4V17" });
export const KeyRound = icon("key", {
  tint: circle(8.2, 15.8, 5.2),
  line: `${circle(8.2, 15.8, 5.2)}M12 12 20.4 3.6M16.6 7.4 19.8 10.6`,
  dot: circle(8.2, 15.8, 1.2),
});
const EYE = "M2.7 13C2.2 12.3 2.2 11.7 2.7 11C5 7.4 8.2 5.2 12 5.2S19 7.4 21.3 11C21.8 11.7 21.8 12.3 21.3 13C19 16.6 15.8 18.8 12 18.8S5 16.6 2.7 13Z";
export const Eye = icon("eye", { tint: EYE, line: EYE + circle(12, 12, 3.1), rich: "M10.6 12C10.6 11.2 11.2 10.6 12 10.6" });
export const EyeOff = icon("eye-off", {
  line: "M4 4 20 20M9.8 5.5C10.5 5.3 11.2 5.2 12 5.2C15.8 5.2 19 7.4 21.3 11C21.8 11.7 21.8 12.3 21.3 13C20.6 14 19.9 14.9 19 15.7M15.8 18C14.6 18.5 13.4 18.8 12 18.8C8.2 18.8 5 16.6 2.7 13C2.2 12.3 2.2 11.7 2.7 11C3.7 9.5 4.8 8.2 6.2 7.2",
  quiet: "M9.8 9.9C8.4 11.4 8.6 13.4 9.9 14.4C11 15.3 12.8 15.4 14 14.2",
});
export const ScanEye = icon("scan-eye", {
  tint: "M6 12C7.5 9.5 9.6 8.2 12 8.2S16.5 9.5 18 12C16.5 14.5 14.4 15.8 12 15.8S7.5 14.5 6 12Z",
  line: "M6 12C7.5 9.5 9.6 8.2 12 8.2S16.5 9.5 18 12C16.5 14.5 14.4 15.8 12 15.8S7.5 14.5 6 12Z",
  dot: circle(12, 12, 1.4),
  quiet: "M3 8C3 4.4 4.4 3 8 3M16 3C19.6 3 21 4.4 21 8M21 16C21 19.6 19.6 21 16 21M8 21C4.4 21 3 19.6 3 16",
});
export const CloudOff = icon("cloud-off", {
  line: "M3.6 3.6 20.4 20.4M10 5.4C10.6 5.2 11.2 5.1 11.8 5.1C14.7 5.1 17 7 17.7 9.7C20 10 21.6 11.7 21.6 14C21.6 15.2 21.2 16.2 20.5 17M16.6 18.6H7.2C4.4 18.6 2.4 16.7 2.4 14.2C2.4 11.9 4 10.2 6.2 9.8C6.4 9 6.7 8.3 7.2 7.6",
});
const CLOUD = "M7.2 18.8C4.4 18.8 2.4 16.8 2.4 14.3C2.4 11.9 4.1 10.1 6.4 9.8C7.1 7 9.3 5.1 12 5.1S16.9 7 17.6 9.8C19.9 10.1 21.6 11.9 21.6 14.3C21.6 16.8 19.6 18.8 16.8 18.8Z";
export const Cloud = icon("cloud", { tint: CLOUD, line: CLOUD, fine: "M9.4 11.2C9.7 9.6 10.7 8.6 12.2 8.5" });

/* ---------- playing, moving, time ---------- */

const PLAY = "M7 6.2C7 3.9 8.8 2.9 10.7 4.1L18.6 9.3C20.5 10.5 20.5 13.5 18.6 14.7L10.7 19.9C8.8 21.1 7 20.1 7 17.8Z";
export const Play = icon("play", { tint: PLAY, line: PLAY });
const BAR = (x: number) => box(x, 3.8, 5, 16.4, 1.7);
export const Pause = icon("pause", { tint: BAR(5) + BAR(14), line: BAR(5) + BAR(14) });
const CLOCK = "M12 6.8V11.4C12 12.2 12.2 12.6 12.9 13L15.8 14.8";
export const Clock = icon("clock", { tint: RING, line: RING + CLOCK });
export const Clock3 = icon("clock", { tint: RING, line: `${RING}M12 6.8V10.8C12 11.7 12.3 12 13.2 12H16.4` });
export const Timer = icon("timer", { tint: circle(12, 13.6, 7.8), line: `${circle(12, 13.6, 7.8)}M12 13.6 14.8 10.4`, quiet: "M9.6 2.6H14.4M12 2.8V5.6M18.6 5.8 19.8 7" });
export const History = icon("history", {
  line: "M3.8 4.4V9.2H8.6M4.2 9C5.5 5.8 8.5 3.6 12 3.6C16.7 3.6 20.4 7.3 20.4 12S16.7 20.4 12 20.4C7.8 20.4 4.3 17.3 3.7 13.2",
  quiet: "M12 7.6V11.6C12 12.3 12.2 12.7 12.8 13L15.4 14.6",
});
export const Download = icon("download", {
  quiet: "M3.4 15.4C3.4 19.2 5 20.6 8.8 20.6H15.2C19 20.6 20.6 19.2 20.6 15.4",
  line: "M12 3.4V15.4M6.8 10.6C8.9 11.9 10.4 13.4 11.5 15.2Q12 16 12.5 15.2C13.6 13.4 15.1 11.9 17.2 10.6",
});
export const Upload = icon("upload", {
  quiet: "M3.4 15.4C3.4 19.2 5 20.6 8.8 20.6H15.2C19 20.6 20.6 19.2 20.6 15.4",
  line: "M12 15.6V4M6.8 8.6C8.9 7.3 10.4 5.8 11.5 4Q12 3.2 12.5 4C13.6 5.8 15.1 7.3 17.2 8.6",
});
export const Locate = icon("locate", { tint: circle(12, 12, 6.4), line: circle(12, 12, 6.4), quiet: rays(12, 12, 6.6, 10, 4), dot: circle(12, 12, 1.8) });
const POINTER = "M9.6 10.9C9.2 9.8 9.9 9.1 11 9.5L19.9 12.7C21.1 13.1 21.1 14.3 19.9 14.8L16.9 16C16.4 16.2 16.2 16.4 16 16.9L14.8 19.9C14.3 21.1 13.1 21.1 12.7 19.9Z";
export const MousePointerClick = icon("pointer-click", { tint: POINTER, line: POINTER, quiet: "M8.6 2.8 9.2 5.4M2.8 8.6 5.4 9.2M4.6 4.6 6.4 6.4M14.2 4 13 5.8M4 14.2 5.8 13" });
export const SquareDashedMousePointer = icon("square-dashed-pointer", {
  tint: POINTER,
  line: POINTER,
  quiet: "M3 8C3 4.4 4.4 3 8 3M12.4 3H14.4M19.8 5C20.6 5.7 21 6.7 21 8V9M3 12.4V14.4M5 19.8C5.7 20.6 6.7 21 8 21H9",
});

/* ---------- lists and controls ---------- */

export const List = icon("list", { line: "M9 6H20.4M9 12H20.4M9 18H20.4", dot: circle(4.4, 6, 1.4) + circle(4.4, 12, 1.4) + circle(4.4, 18, 1.4) });
export const ListChecks = icon("list-checks", {
  line: "M2.8 6.4C3.7 7 4.3 7.7 4.8 8.6C5.8 6.6 7 5.2 8.6 4.2M2.8 16.4C3.7 17 4.3 17.7 4.8 18.6C5.8 16.6 7 15.2 8.6 14.2",
  quiet: "M12.4 7H21M12.4 17H21",
});
export const ListFilter = icon("list-filter", { line: "M3.4 6.4H20.6M6.8 12H17.2M10.2 17.6H13.8" });
const KNOB = (x: number, y: number) => circle(x, y, 2.6);
export const SlidersHorizontal = icon("sliders", {
  tint: KNOB(15.4, 7) + KNOB(8.6, 17),
  line: KNOB(15.4, 7) + KNOB(8.6, 17),
  quiet: "M3 7H12.8M18 7H21M3 17H6M11.2 17H21",
});
const GEAR = wave(12, 12, 8.4, 1.3, 8);
export const Settings = icon("settings", { tint: GEAR, line: GEAR + circle(12, 12, 3) });
export const Wrench = icon("wrench", {
  tint: "M15.6 3.5C16.6 3.2 17 4 16.3 4.7L14.7 6.3C14 7 14 7.7 14.4 8.4C14.8 9.2 15.2 9.6 16 9.8C16.6 10 17.2 9.9 17.8 9.3L19.4 7.7C20.1 7 20.8 7.4 20.7 8.4C20.4 12 17.3 14.4 13.8 13.7L8 19.5C6.9 20.6 5.5 20.6 4.4 19.6C3.4 18.5 3.4 17.1 4.5 16L10.3 10.2C9.5 6.8 12 3.9 15.6 3.5Z",
  line: "M15.6 3.5C16.6 3.2 17 4 16.3 4.7L14.7 6.3C14 7 14 7.7 14.4 8.4C14.8 9.2 15.2 9.6 16 9.8C16.6 10 17.2 9.9 17.8 9.3L19.4 7.7C20.1 7 20.8 7.4 20.7 8.4C20.4 12 17.3 14.4 13.8 13.7L8 19.5C6.9 20.6 5.5 20.6 4.4 19.6C3.4 18.5 3.4 17.1 4.5 16L10.3 10.2C9.5 6.8 12 3.9 15.6 3.5Z",
});
const DIAL = "M4.9 18.6C3.4 17 2.6 15 2.6 12.8C2.6 7.6 6.8 3.6 12 3.6S21.4 7.6 21.4 12.8C21.4 15 20.6 17 19.1 18.6";
export const Gauge = icon("gauge", { tint: `${DIAL}Z`, line: `${DIAL}M12 13.6 15.8 9`, dot: circle(12, 13.6, 1.7), fine: "M6.4 12.8H6.5M8.2 8.8 8.3 8.9M12 7.2V7.3" });
export const Contrast = icon("contrast", { line: RING, dot: "M12 5.6A6.4 6.4 0 0 1 12 18.4Z" });
export const Layers = icon("layers", {
  tint: "M10.6 3.5C11.6 3 12.4 3 13.4 3.5L20.2 6.9C21.2 7.4 21.2 8.4 20.2 8.9L13.4 12.3C12.4 12.8 11.6 12.8 10.6 12.3L3.8 8.9C2.8 8.4 2.8 7.4 3.8 6.9Z",
  line: "M10.6 3.5C11.6 3 12.4 3 13.4 3.5L20.2 6.9C21.2 7.4 21.2 8.4 20.2 8.9L13.4 12.3C12.4 12.8 11.6 12.8 10.6 12.3L3.8 8.9C2.8 8.4 2.8 7.4 3.8 6.9Z",
  quiet: "M3.2 12.6 10.6 16.4C11.6 16.9 12.4 16.9 13.4 16.4L20.8 12.6M3.2 16.8 10.6 20.6C11.6 21.1 12.4 21.1 13.4 20.6L20.8 16.8",
});
export const Blocks = icon("blocks", { tint: box(13.2, 2.8, 8, 8, 2.6), line: box(13.2, 2.8, 8, 8, 2.6), quiet: "M9.6 6.6H7C4 6.6 2.8 7.8 2.8 10.8V17C2.8 20 4 21.2 7 21.2H13.2C16.2 21.2 17.4 20 17.4 17V14.4M3 14H10V21" });

/* ---------- agents ---------- */

/** The Klein tile's own face: two tall eyes. */
const EYES = `${box(8.3, 11.4, 2.3, 4, 0.8)}${box(13.4, 11.4, 2.3, 4, 0.8)}`;
const HEAD = box(3.4, 6.8, 17.2, 13.6, 4.8);
export const Bot = icon("bot", { tint: HEAD, line: HEAD, dot: EYES, quiet: "M12 6.6V3.4" });
const SPARK = (x: number, y: number, r: number) => {
  const k = r * 0.16;
  return `M${x} ${y - r}C${x + k} ${y - r * 0.34} ${x + r * 0.34} ${y - k} ${x + r} ${y}C${x + r * 0.34} ${y + k} ${x + k} ${y + r * 0.34} ${x} ${y + r}C${x - k} ${y + r * 0.34} ${x - r * 0.34} ${y + k} ${x - r} ${y}C${x - r * 0.34} ${y - k} ${x - k} ${y - r * 0.34} ${x} ${y - r}Z`;
};
export const Sparkles = icon("sparkles", { tint: SPARK(10, 13, 8), line: SPARK(10, 13, 8), dot: SPARK(19, 5, 3.4) });
export const WandSparkles = icon("wand", {
  tint: "M3.6 17.6 12.9 8.3 15.7 11.1 6.4 20.4C5.6 21.2 4.4 21.2 3.6 20.4S2.8 18.4 3.6 17.6Z",
  line: "M3.6 17.6 14.4 6.8C15.2 6 16.4 6 17.2 6.8S18 8.8 17.2 9.6L6.4 20.4C5.6 21.2 4.4 21.2 3.6 20.4S2.8 18.4 3.6 17.6Z",
  quiet: "M12.6 8.6 15.4 11.4",
  dot: SPARK(8, 5.4, 3) + SPARK(19.6, 15.8, 2.6),
});
export const Brain = icon("brain", {
  tint: "M12 5.4C11.6 3.8 10.4 2.9 8.9 2.9C7 2.9 5.6 4.3 5.6 6.2C3.9 6.8 2.8 8.2 2.8 10C2.8 11 3.1 11.8 3.7 12.5C3.2 13.2 3 14 3 14.8C3 16.8 4.4 18.3 6.2 18.6C6.6 20.2 7.8 21.1 9.3 21.1C10.8 21.1 11.8 20.2 12 18.8Z",
  line: "M12 5.4C11.6 3.8 10.4 2.9 8.9 2.9C7 2.9 5.6 4.3 5.6 6.2C3.9 6.8 2.8 8.2 2.8 10C2.8 11 3.1 11.8 3.7 12.5C3.2 13.2 3 14 3 14.8C3 16.8 4.4 18.3 6.2 18.6C6.6 20.2 7.8 21.1 9.3 21.1C10.8 21.1 11.8 20.2 12 18.8M12 5.4C12.4 3.8 13.6 2.9 15.1 2.9C17 2.9 18.4 4.3 18.4 6.2C20.1 6.8 21.2 8.2 21.2 10C21.2 11 20.9 11.8 20.3 12.5C20.8 13.2 21 14 21 14.8C21 16.8 19.6 18.3 17.8 18.6C17.4 20.2 16.2 21.1 14.7 21.1C13.2 21.1 12.2 20.2 12 18.8M12 5.4V18.8",
  fine: "M8.4 8.2C8.6 9.6 7.8 10.6 6.4 10.8M8.2 15.6C8.2 14.2 7.2 13.4 5.8 13.6M15.6 8.2C15.4 9.6 16.2 10.6 17.6 10.8M15.8 15.6C15.8 14.2 16.8 13.4 18.2 13.6",
});
/** Three orbits: how hard a model thinks. */
export const Orbits = icon("orbits", {
  line: "M12 2.6C14.3 2.6 16 6.8 16 12S14.3 21.4 12 21.4S8 17.2 8 12S9.7 2.6 12 2.6Z",
  quiet:
    "M20.14 7.3C21.29 9.29 18.5 12.87 14 15.46S5.01 18.69 3.86 16.7S5.5 11.13 10 8.54S18.99 5.31 20.14 7.3ZM20.14 16.7C18.99 18.69 14.5 18.05 10 15.46S2.71 9.29 3.86 7.3S9.5 5.95 14 8.54S21.29 14.71 20.14 16.7Z",
});
export const Zap = icon("zap", {
  tint: "M12.4 3.2C13.4 2 14.6 2.6 14.4 4.1L13.8 8.4C13.7 9.2 14 9.6 14.8 9.6H18C19.6 9.6 20.1 10.7 19.1 11.9L11.6 20.8C10.6 22 9.4 21.4 9.6 19.9L10.2 15.6C10.3 14.8 10 14.4 9.2 14.4H6C4.4 14.4 3.9 13.3 4.9 12.1Z",
  line: "M12.4 3.2C13.4 2 14.6 2.6 14.4 4.1L13.8 8.4C13.7 9.2 14 9.6 14.8 9.6H18C19.6 9.6 20.1 10.7 19.1 11.9L11.6 20.8C10.6 22 9.4 21.4 9.6 19.9L10.2 15.6C10.3 14.8 10 14.4 9.2 14.4H6C4.4 14.4 3.9 13.3 4.9 12.1Z",
});
const PALM = "M7 12.6V6.4C7 5.4 7.7 4.7 8.6 4.7S10.2 5.4 10.2 6.4V4.6C10.2 3.6 10.9 2.9 11.8 2.9S13.4 3.6 13.4 4.6V6C13.4 5 14.1 4.3 15 4.3S16.6 5 16.6 6V9C16.6 8 17.3 7.3 18.2 7.3S19.8 8 19.8 9V13.8C19.8 18.4 17 21.2 12.8 21.2C9.6 21.2 7.8 19.8 6.2 17.2L3.8 13.4C3.2 12.4 3.4 11.4 4.2 10.9C5 10.4 6 10.6 6.6 11.6Z";
export const Hand = icon("hand", { tint: PALM, line: PALM, fine: "M10.2 6.4V11M13.4 6V11M16.6 9V11.6" });
export const Telescope = icon("telescope", {
  tint: "M9.4 8.8 15.2 4.6C16.2 3.9 17.1 4.1 17.7 5.1L20.1 9.3C20.7 10.3 20.4 11.2 19.3 11.6L11.8 14.4Z",
  line: "M15.2 4.6C16.2 3.9 17.1 4.1 17.7 5.1L20.1 9.3C20.7 10.3 20.4 11.2 19.3 11.6L6.6 16.4C5.7 16.7 5 16.5 4.5 15.7L3.7 14.3C3.2 13.5 3.4 12.8 4.1 12.2ZM11.6 14.6 8.4 21M12.4 14.4 15.6 21",
  quiet: "M9.4 8.8 11.8 14.2",
});
const GLASS = "M9.4 3.2V8.4C9.4 9.2 9.2 9.8 8.8 10.5L4.5 17.6C3.4 19.5 4.4 21 6.6 21H17.4C19.6 21 20.6 19.5 19.5 17.6L15.2 10.5C14.8 9.8 14.6 9.2 14.6 8.4V3.2";
export const FlaskConical = icon("flask", {
  tint: "M7 13.6C9 12.6 10.4 14.6 12.4 14.4C14 14.2 15 13 17 13.6L19.5 17.6C20.6 19.5 19.6 21 17.4 21H6.6C4.4 21 3.4 19.5 4.5 17.6Z",
  line: `${GLASS}M7.8 3.2H16.2`,
  quiet: "M7 13.8C9 12.7 10.4 14.6 12.4 14.4C14 14.2 15 13.1 17 13.7",
  rich: "M9.2 17.8H9.3M13.4 17.6H13.5",
});
export const Bug = icon("bug", {
  tint: "M12 8.2C15.6 8.2 17.6 10.6 17.6 14.4S15.4 21 12 21S6.4 18.2 6.4 14.4S8.4 8.2 12 8.2Z",
  line: "M12 8.2C15.6 8.2 17.6 10.6 17.6 14.4S15.4 21 12 21S6.4 18.2 6.4 14.4S8.4 8.2 12 8.2ZM8.4 8.8C8.4 6.4 9.8 4.8 12 4.8S15.6 6.4 15.6 8.8",
  quiet: "M6.4 14.2H2.8M21.2 14.2H17.6M6.8 10.8 3.8 8.4M17.2 10.8 20.2 8.4M7.2 18 4.4 20.4M16.8 18 19.6 20.4M9.4 5.4 8 3M14.6 5.4 16 3",
  rich: "M12 12V20.8",
});

/* ---------- the world ---------- */

export const Globe = icon("globe", {
  tint: RING,
  line: RING,
  quiet: "M3.2 12H20.8M12 3.2C14.6 5.6 15.9 8.6 15.9 12S14.6 18.4 12 20.8C9.4 18.4 8.1 15.4 8.1 12S9.4 5.6 12 3.2Z",
});
export const Globe2 = Globe;
export const Compass = icon("compass", { tint: "M16.4 7.6 13.7 13.7 7.6 16.4 10.3 10.3Z", line: `${RING}M15.4 7.4C16.3 7 17 7.7 16.6 8.6L14.4 13.3C14.2 13.8 13.8 14.2 13.3 14.4L8.6 16.6C7.7 17 7 16.3 7.4 15.4L9.6 10.7C9.8 10.2 10.2 9.8 10.7 9.6Z` });
export const Map = icon("map", {
  tint: "M9 4.2 15 7V19.8L9 17Z",
  line: "M9.8 4.4 14.2 6.6C14.8 6.9 15.2 6.9 15.8 6.6L18.6 5.2C20.1 4.5 21.2 5.2 21.2 6.8V15.4C21.2 16.4 20.8 17 20 17.4L15.8 19.5C15.2 19.8 14.8 19.8 14.2 19.5L9.8 17.4C9.2 17.1 8.8 17.1 8.2 17.4L5.4 18.8C3.9 19.5 2.8 18.8 2.8 17.2V8.6C2.8 7.6 3.2 7 4 6.6L8.2 4.4C8.8 4.1 9.2 4.1 9.8 4.4Z",
  quiet: "M9 4.4V17M15 7V19.6",
});
const HOUSE = "M10 3.9C11.4 2.8 12.6 2.8 14 3.9L18.7 7.7C19.9 8.7 20.4 9.6 20.4 11.1V15.6C20.4 19.4 19 20.8 15.2 20.8H8.8C5 20.8 3.6 19.4 3.6 15.6V11.1C3.6 9.6 4.1 8.7 5.3 7.7Z";
export const House = icon("house", { tint: HOUSE, line: HOUSE, quiet: "M9 20.6V17C9 15 10 14 12 14S15 15 15 17V20.6" });
export const Home = House;
export const Sun = icon("sun", { tint: circle(12, 12, 4.4), line: circle(12, 12, 4.4), quiet: rays(12, 12, 7.8, 10, 8) });
const MOON = "M20.6 14.4C19.4 18.2 16 20.8 12 20.8C7.1 20.8 3.2 16.9 3.2 12C3.2 8 5.8 4.6 9.6 3.4C10.6 3.1 11.1 3.9 10.5 4.8C9.7 6 9.3 7.3 9.3 8.7C9.3 12 12 14.7 15.3 14.7C16.7 14.7 18 14.3 19.2 13.5C20.1 12.9 20.9 13.4 20.6 14.4Z";
export const Moon = icon("moon", { tint: MOON, line: MOON, dot: SPARK(17, 6.4, 2.8) });
export const Leaf = icon("leaf", {
  tint: "M19.6 3.6C20.8 11.6 18.4 18.4 11.4 18.4C7.4 18.4 4.8 15.8 4.8 12.4C4.8 5.8 12.4 7.4 19.6 3.6Z",
  line: "M18.6 4.2C19.3 3.8 19.8 4 19.9 4.8C20.6 12.4 18 18.4 11.4 18.4C7.4 18.4 4.8 15.8 4.8 12.4C4.8 6.4 12 7.4 18.6 4.2Z",
  quiet: "M3.4 21C5 16.6 8.4 13.6 13.6 12",
});
const FLAME = "M11.4 3.2C11.9 2.7 12.6 2.8 13 3.4C14.8 6.2 19 8.8 19 14C19 18.2 16 21.2 12 21.2S5 18.2 5 14C5 12 5.8 10 7 8.8C7.6 8.2 8.4 8.5 8.6 9.3C8.8 10.1 9.2 10.7 9.8 11C11.2 9.2 11 6.4 10.9 4.4C10.9 3.9 11 3.6 11.4 3.2Z";
export const Flame = icon("flame", { tint: FLAME, line: FLAME, fine: "M9.4 17C9.4 15.2 10.8 14.6 12 13C13.2 14.6 14.6 15.2 14.6 17" });

/* ---------- things ---------- */

const CUBE = "M10.4 3.2C11.5 2.6 12.5 2.6 13.6 3.2L18.8 6.1C19.9 6.7 20.4 7.6 20.4 8.8V15.2C20.4 16.4 19.9 17.3 18.8 17.9L13.6 20.8C12.5 21.4 11.5 21.4 10.4 20.8L5.2 17.9C4.1 17.3 3.6 16.4 3.6 15.2V8.8C3.6 7.6 4.1 6.7 5.2 6.1Z";
const CUBE_TOP = "M10.4 3.2C11.5 2.6 12.5 2.6 13.6 3.2L19.8 6.9L12 11.6L4.2 6.9Z";
export const Box = icon("box", { tint: CUBE_TOP, line: CUBE, quiet: "M4.2 7.2 12 11.8 19.8 7.2M12 11.8V21" });
export const Package = icon("package", { tint: CUBE_TOP, line: CUBE, quiet: "M4.2 7.2 12 11.8 19.8 7.2M12 11.8V21M7.8 4.8 15.8 9.4V12.8" });
export const Briefcase = icon("briefcase", {
  tint: "M2.8 12.3C8.6 14.6 15.4 14.6 21.2 12.3C21.2 8.4 19.8 6.8 15.9 6.8H8.1C4.2 6.8 2.8 8.4 2.8 12.3Z",
  line: `${box(2.8, 6.8, 18.4, 13.4, 3.8)}M8.4 6.6V6.2C8.4 4.2 9.4 3.2 11.4 3.2H12.6C14.6 3.2 15.6 4.2 15.6 6.2V6.6`,
  quiet: "M3 12.4C8.6 14.6 15.4 14.6 21 12.4",
});
const CAMERA = "M8 6.1C8.7 4.6 9.4 4 11 4H13C14.6 4 15.3 4.6 16 6.1C16.4 6.8 16.8 7 17.6 7C20.2 7 21.2 8.2 21.2 11V15.2C21.2 18.8 19.9 20 16.2 20H7.8C4.1 20 2.8 18.8 2.8 15.2V11C2.8 8.2 3.8 7 6.4 7C7.2 7 7.6 6.8 8 6.1Z";
export const Camera = icon("camera", { tint: CAMERA, line: CAMERA + circle(12, 13, 3.6), rich: "M10.4 13C10.4 12.1 11.1 11.4 12 11.4" });
export const ChartLine = icon("chart-line", {
  quiet: "M3.4 3.6V14.8C3.4 19 5 20.6 9.2 20.6H20.4",
  line: "M7.6 14.6C9.2 9.4 10.6 9.4 12.2 11.8C13.8 14.2 16 13.4 19.8 5.6",
});
export const BookOpen = icon("book-open", {
  tint: "M12 6.8C10 4.9 7.4 4.2 4.4 4.4C3.2 4.5 2.6 5.1 2.6 6.3V16.3C2.6 17.5 3.2 18 4.4 18C7.4 17.9 10 18.4 12 20.2Z",
  line: "M12 6.8C10 4.9 7.4 4.2 4.4 4.4C3.2 4.5 2.6 5.1 2.6 6.3V16.3C2.6 17.5 3.2 18 4.4 18C7.4 17.9 10 18.4 12 20.2C14 18.4 16.6 17.9 19.6 18C20.8 18 21.4 17.5 21.4 16.3V6.3C21.4 5.1 20.8 4.5 19.6 4.4C16.6 4.2 14 4.9 12 6.8ZM12 6.8V20",
  rich: "M5.8 8.4C7.2 8.4 8.2 8.6 9.2 9.2M5.8 12.2C7.2 12.2 8.2 12.4 9.2 13M18.2 8.4C16.8 8.4 15.8 8.6 14.8 9.2M18.2 12.2C16.8 12.2 15.8 12.4 14.8 13",
});
export const GraduationCap = icon("graduation-cap", {
  tint: "M10.6 5C11.6 4.5 12.4 4.5 13.4 5L20.6 8.7C21.6 9.2 21.6 10 20.6 10.5L13.4 14.2C12.4 14.7 11.6 14.7 10.6 14.2L3.4 10.5C2.4 10 2.4 9.2 3.4 8.7Z",
  line: "M10.6 5C11.6 4.5 12.4 4.5 13.4 5L20.6 8.7C21.6 9.2 21.6 10 20.6 10.5L13.4 14.2C12.4 14.7 11.6 14.7 10.6 14.2L3.4 10.5C2.4 10 2.4 9.2 3.4 8.7Z",
  quiet: "M6.4 12.4V16C6.4 18 9 19.4 12 19.4S17.6 18 17.6 16V12.4M21.2 10V15.4",
});
const PALETTE =
  "M12 3C17.2 3 21.2 6.6 21.2 11.2C21.2 14 19.2 15.8 16.6 15.8H14.8C13.4 15.8 12.8 16.8 13.3 18C13.9 19.6 13.4 21 11.6 21C6.6 21 2.8 17 2.8 12S6.8 3 12 3Z";
export const Palette = icon("palette", { tint: PALETTE, line: PALETTE, dot: circle(7.4, 12.6, 1.3) + circle(9.6, 8.2, 1.3) + circle(14.6, 7.8, 1.3) + circle(17.4, 11.4, 1.2) });
export const PenTool = icon("pen-tool", {
  tint: "M14.4 5.4 6.8 7.9C5.9 8.2 5.4 8.7 5.2 9.6L3.4 20.6L14.4 18.8C15.3 18.6 15.8 18.1 16.1 17.2L18.6 9.6Z",
  line: `M14.4 5.4 6.8 7.9C5.9 8.2 5.4 8.7 5.2 9.6L3.4 20.6L14.4 18.8C15.3 18.6 15.8 18.1 16.1 17.2L18.6 9.6ZM14 5 16 3.4C16.7 2.8 17.4 2.9 18 3.5L20.5 6C21.1 6.6 21.2 7.3 20.6 8L19 10`,
  quiet: `M3.8 20.2 10 14${circle(11.4, 12.6, 1.8)}`,
});
export const Music = icon("music", {
  tint: circle(6.4, 17.6, 3) + circle(17.6, 15.6, 3),
  line: `${circle(6.4, 17.6, 3)}${circle(17.6, 15.6, 3)}M9.4 17.6V7.4C9.4 6.2 9.9 5.6 11 5.4L18.8 3.8C20 3.6 20.6 4.1 20.6 5.2V15.6`,
  quiet: "M9.6 10.6 20.4 8.4",
});
const PAD = "M7.6 6.6H16.4C19.2 6.6 20.6 8 21.2 11L21.8 15.2C22.2 17.8 21 19.2 19.2 19.2C18 19.2 17.2 18.6 16.4 17.4L15.8 16.6C15.2 15.8 14.6 15.4 13.6 15.4H10.4C9.4 15.4 8.8 15.8 8.2 16.6L7.6 17.4C6.8 18.6 6 19.2 4.8 19.2C3 19.2 1.8 17.8 2.2 15.2L2.8 11C3.4 8 4.8 6.6 7.6 6.6Z";
export const Gamepad2 = icon("gamepad", { tint: PAD, line: `${PAD}M8.2 8.8V12.8M6.2 10.8H10.2`, dot: circle(15, 12, 1.1) + circle(17.4, 9.8, 1.1) });
const ROCKET = "M20.4 4.6C20.5 3.9 20.1 3.5 19.4 3.6C15 4 11.8 6 9.4 9.6L7.8 12.2L11.8 16.2L14.4 14.6C18 12.2 20 9 20.4 4.6Z";
export const Rocket = icon("rocket", {
  tint: ROCKET,
  line: `${ROCKET}M9.2 9.8 6 10C5.2 10.1 4.7 10.4 4.3 11.1L3.4 12.8L7.6 12.4M14.2 14.8 14 18C13.9 18.8 13.6 19.3 12.9 19.7L11.2 20.6L11.6 16.4`,
  quiet: `M6.6 15.2C4.8 16 3.8 17.8 3.6 20.4C6.2 20.2 8 19.2 8.8 17.4${circle(14.8, 9.2, 1.6)}`,
});
const HEART = "M12 20.6C11.5 20.6 11.1 20.4 10.7 20.1C5.6 16.2 2.6 13 2.6 9.2C2.6 6 4.9 3.7 7.9 3.7C9.6 3.7 11.1 4.5 12 5.8C12.9 4.5 14.4 3.7 16.1 3.7C19.1 3.7 21.4 6 21.4 9.2C21.4 13 18.4 16.2 13.3 20.1C12.9 20.4 12.5 20.6 12 20.6Z";
export const Heart = icon("heart", { tint: HEART, line: HEART, fine: "M6 9.6C6 8.1 6.9 7.1 8.3 7" });
const STAR = "M10.5 3.8C11.2 2.4 12.8 2.4 13.5 3.8L15.2 7.2C15.4 7.7 15.8 8 16.4 8.1L20.1 8.6C21.7 8.9 22.2 10.3 21 11.5L18.4 14.1C18 14.5 17.8 15 17.9 15.5L18.5 19.2C18.8 20.8 17.6 21.7 16.1 20.9L12.8 19.2C12.3 18.9 11.7 18.9 11.2 19.2L7.9 20.9C6.4 21.7 5.2 20.8 5.5 19.2L6.1 15.5C6.2 15 6 14.5 5.6 14.1L3 11.5C1.8 10.3 2.3 8.9 3.9 8.6L7.6 8.1C8.2 8 8.6 7.7 8.8 7.2Z";
export const Star = icon("star", { tint: STAR, line: STAR });
const BELL = "M5.8 10.2C5.8 6.6 8.4 3.6 12 3.6S18.2 6.6 18.2 10.2C18.2 12.6 18.8 13.8 19.8 15C20.8 16.2 20.3 17.4 18.8 17.4H5.2C3.7 17.4 3.2 16.2 4.2 15C5.2 13.8 5.8 12.6 5.8 10.2Z";
export const Bell = icon("bell", { tint: BELL, line: BELL, quiet: "M9.6 20.6C11 21.6 13 21.6 14.4 20.6" });
export const Coffee = icon("coffee", {
  tint: "M4 9.4H16.8V14.6C16.8 18.2 14.6 20.4 10.4 20.4S4 18.2 4 14.6Z",
  line: "M4.8 9.4H16C16.6 9.4 16.8 9.6 16.8 10.2V14.6C16.8 18.2 14.6 20.4 10.4 20.4S4 18.2 4 14.6V10.2C4 9.6 4.2 9.4 4.8 9.4ZM16.8 10.8H18.2C20.2 10.8 21.4 12 21.4 13.6S20.2 16.4 18.2 16.4H16.6",
  quiet: "M8 6.6C7.2 5.6 8.8 4.4 8 3.2M12.8 6.6C12 5.6 13.6 4.4 12.8 3.2",
});
const BANNER = "M5.4 4.8C8.6 3 11 3.6 13.2 4.8C15 5.8 16.6 6 18.4 5.4C19.6 5 20.2 5.4 20.2 6.6V13C20.2 13.9 19.9 14.4 19 14.8C16.8 15.8 14.8 15.4 12.8 14.2C10.4 12.8 8 12.8 5.4 14.2Z";
export const Flag = icon("flag", { tint: BANNER, line: `${BANNER}M5.4 3.4V21` });
const BULB = "M8.8 16.2C8.6 15.2 8 14.4 7.2 13.6C5.9 12.4 5.2 10.9 5.2 9.2C5.2 5.6 8.2 2.8 12 2.8S18.8 5.6 18.8 9.2C18.8 10.9 18.1 12.4 16.8 13.6C16 14.4 15.4 15.2 15.2 16.2Z";
export const Lightbulb = icon("lightbulb", { tint: BULB, line: BULB, quiet: "M9 18.8H15M10.4 21.4H13.6", rich: "M10 9.8 12 11.4 14 9.8M12 11.4V16" });
export const Link = icon("link", {
  line: "M10 13.8C11.8 16 14.8 16.2 16.8 14.2L19.6 11.4C21.6 9.4 21.6 6.4 19.6 4.4S14.6 2.4 12.6 4.4L11.6 5.4",
  quiet: "M14 10.2C12.2 8 9.2 7.8 7.2 9.8L4.4 12.6C2.4 14.6 2.4 17.6 4.4 19.6S9.4 21.6 11.4 19.6L12.4 18.6",
});
const CONE = "M10 5.2C11.2 4.2 12.4 4.7 12.4 6.2V17.8C12.4 19.3 11.2 19.8 10 18.8L7.2 16.4C6.7 16 6.3 15.8 5.6 15.8H5C3.3 15.8 2.6 15.1 2.6 13.4V10.6C2.6 8.9 3.3 8.2 5 8.2H5.6C6.3 8.2 6.7 8 7.2 7.6Z";
export const Volume2 = icon("volume", { tint: CONE, line: `${CONE}M15.8 8.8C17.4 10.8 17.4 13.2 15.8 15.2`, quiet: "M18.8 5.8C22.2 9.4 22.2 14.6 18.8 18.2" });

/* ---------- for places drawn outside React ---------- */

export const WrapText = icon("wrap-text", {
  quiet: "M3.6 5.8H20.4M3.6 18.2H7.6",
  line: "M3.6 12H16.8C19 12 20.4 13.2 20.4 15.1S19 18.2 16.8 18.2H12M14.4 15.2C13.6 16.6 12.7 17.5 11.4 18.2C12.7 18.9 13.6 19.8 14.4 21.2",
});
