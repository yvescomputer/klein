import { useEffect, useState } from "react";
import {
  BookOpen,
  Bot,
  Box,
  Brain,
  Briefcase,
  Camera,
  ChartLine,
  Cloud,
  CodeXml,
  Cpu,
  Database,
  FlaskConical,
  Flame,
  Folder,
  FolderOpen,
  Gamepad2,
  Globe,
  GraduationCap,
  Heart,
  House,
  Layers,
  Leaf,
  Music,
  Package,
  Palette,
  PenTool,
  Rocket,
  Server,
  Shield,
  Smartphone,
  Sparkles,
  Star,
  Terminal,
  Wrench,
  Zap,
  type KleinIcon,
} from "./icons/index.js";
import type { ProjectIcon as ProjectIconChoice, ProjectSymbol } from "../shared/ipc.js";

/** Each symbol a project can take, as the icon it names. */
export const SYMBOL_ICONS: Record<ProjectSymbol, KleinIcon> = {
  folder: Folder,
  "code-xml": CodeXml,
  terminal: Terminal,
  globe: Globe,
  smartphone: Smartphone,
  server: Server,
  database: Database,
  cloud: Cloud,
  box: Box,
  package: Package,
  layers: Layers,
  rocket: Rocket,
  "flask-conical": FlaskConical,
  bot: Bot,
  brain: Brain,
  cpu: Cpu,
  zap: Zap,
  sparkles: Sparkles,
  wrench: Wrench,
  shield: Shield,
  "book-open": BookOpen,
  "pen-tool": PenTool,
  palette: Palette,
  camera: Camera,
  music: Music,
  "gamepad-2": Gamepad2,
  "chart-line": ChartLine,
  briefcase: Briefcase,
  "graduation-cap": GraduationCap,
  house: House,
  heart: Heart,
  star: Star,
  leaf: Leaf,
  flame: Flame,
};

const AVATAR_RETRY_MS = 5 * 60_000;

/** One lookup per project (and per image it's given) per launch; main keeps the images on disk between launches. */
const avatarRequests = new Map<string, Promise<string | null>>();
/** Lookups that have answered, so a remounted icon paints its image on the first frame. */
const avatarResolved = new Map<string, string | null>();

/** The cache key: a new image is a new picture, not the old one's cached answer. */
function avatarKey(projectId: string, icon: ProjectIconChoice | undefined): string {
  return icon?.kind === "image" ? `${projectId}:${icon.file}` : projectId;
}

function projectAvatar(key: string, projectId: string, file: string | undefined): Promise<string | null> {
  let request = avatarRequests.get(key);
  if (!request) {
    request = window.klein
      .projectAvatar(projectId, file)
      .catch(() => null)
      .then((url) => {
        avatarResolved.set(key, url);
        if (url === null) setTimeout(() => avatarRequests.delete(key), AVATAR_RETRY_MS);
        return url;
      });
    avatarRequests.set(key, request);
  }
  return request;
}

/**
 * A project's icon: the symbol or image it was given, else its repository
 * owner's GitHub avatar, else a folder in its group color (open while its
 * chats show). `preview` paints an image not saved yet, as a data URL.
 */
export function ProjectIcon({
  projectId,
  color,
  icon,
  open = false,
  unread = false,
  preview,
  size = 15,
}: {
  projectId: string;
  color: string;
  icon?: ProjectIconChoice | undefined;
  open?: boolean;
  unread?: boolean;
  preview?: string | undefined;
  /** The symbol's size; the box around it scales along. */
  size?: number;
}) {
  const key = avatarKey(projectId, icon);
  const symbol = icon?.kind === "symbol" ? SYMBOL_ICONS[icon.name] : undefined;
  const [src, setSrc] = useState<string | null>(() => avatarResolved.get(key) ?? null);
  useEffect(() => {
    if (symbol !== undefined || preview !== undefined) return;
    let live = true;
    setSrc(avatarResolved.get(key) ?? null);
    void projectAvatar(key, projectId, icon?.kind === "image" ? icon.file : undefined).then((url) => {
      if (live) setSrc(url);
    });
    return () => {
      live = false;
    };
  }, [key, projectId, symbol, preview]);

  const image = preview ?? (symbol === undefined ? src : null);
  const Glyph = symbol;
  const Fallback = open ? FolderOpen : Folder;
  return (
    <span
      className="project-icon"
      style={{ ["--project" as string]: `var(--p-${color})`, ["--icon-size" as string]: `${size}px` }}
    >
      {image !== null ? (
        <img alt="" draggable={false} src={image} onError={() => setSrc(null)} />
      ) : Glyph !== undefined ? (
        <Glyph className="project-icon-symbol" size={size} />
      ) : (
        <Fallback className="project-icon-folder" size={size} />
      )}
      {unread && <span className="project-icon-unread" />}
    </span>
  );
}
