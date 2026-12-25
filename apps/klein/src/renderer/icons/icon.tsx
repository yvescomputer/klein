import { createElement, forwardRef, type ForwardRefExoticComponent, type RefAttributes, type SVGProps } from "react";

/*
 * How Klein's icons are drawn. See README.md for the rules a new one follows.
 *
 * An icon is up to six paths on a 24 grid, back to front: a soft tint, a quiet
 * line behind, the line itself, and dots. `fine` and `rich` hold detail that
 * only appears once an icon is large enough to show it.
 */
export interface Drawing {
  /** Filled at low strength: the body of the thing. */
  tint?: string;
  /** A line further back, at half strength. */
  quiet?: string;
  /** Quiet detail from 14px up. */
  fine?: string;
  /** Quiet detail from 18px up. */
  rich?: string;
  /** The line. */
  line?: string;
  /** Solid: eyes, lights, points. */
  dot?: string;
  /** Degrees to turn it about its centre. */
  turn?: number;
  /** Mirrored left to right. */
  flip?: boolean;
}

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "ref"> {
  size?: number | string;
}

export type KleinIcon = ForwardRefExoticComponent<IconProps & RefAttributes<SVGSVGElement>> & { drawing: Drawing };

/** Small icons take a slightly finer line, so it doesn't fill them in. */
export function lineWidth(size: number): number {
  if (size <= 12) return 1.25;
  if (size <= 15) return 1.35;
  return size <= 24 ? 1.5 : 1.5 + (size - 24) * 0.02;
}

const LAYERS = ["tint", "quiet", "fine", "rich", "line", "dot"] as const;

function layersAt(drawing: Drawing, size: number) {
  return LAYERS.flatMap((layer) => {
    const d = drawing[layer];
    if (d === undefined || (layer === "fine" && size < 14) || (layer === "rich" && size < 18)) return [];
    return [{ layer: layer === "fine" || layer === "rich" ? "quiet" : layer, d, key: layer }];
  });
}

function placement({ turn, flip }: Drawing): string | undefined {
  if (turn === undefined && !flip) return undefined;
  return [turn !== undefined && `rotate(${turn} 12 12)`, flip && "matrix(-1 0 0 1 24 0)"].filter(Boolean).join(" ");
}

export function icon(name: string, drawing: Drawing): KleinIcon {
  const Icon = forwardRef<SVGSVGElement, IconProps>(({ size = 24, className, children, ...props }, ref) => {
    const pixels = typeof size === "number" ? size : Number.parseFloat(size) || 24;
    const named = props["aria-label"] !== undefined || props["aria-labelledby"] !== undefined || props.role !== undefined;
    return (
      <svg
        aria-hidden={named ? undefined : true}
        fill="none"
        height={size}
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth={lineWidth(pixels)}
        viewBox="0 0 24 24"
        width={size}
        xmlns="http://www.w3.org/2000/svg"
        {...props}
        className={["ki", `ki-${name}`, className].filter(Boolean).join(" ")}
        ref={ref}
      >
        <g transform={placement(drawing)}>
          {layersAt(drawing, pixels).map(({ layer, d, key }) => createElement("path", { className: `ki-${layer}`, d, key }))}
        </g>
        {children}
      </svg>
    );
  });
  Icon.displayName = name;
  return Object.assign(Icon, { drawing });
}

/** An icon as markup, for the few places drawn outside React. */
export function iconMarkup({ drawing }: KleinIcon, size: number, className = ""): string {
  const place = placement(drawing);
  const paths = layersAt(drawing, size).map(({ layer, d }) => `<path class="ki-${layer}" d="${d}"/>`).join("");
  return (
    `<svg class="${`ki ${className}`.trim()}" aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" ` +
    `stroke-width="${lineWidth(size)}" stroke-linecap="round" stroke-linejoin="round"><g${place === undefined ? "" : ` transform="${place}"`}>${paths}</g></svg>`
  );
}

/* ---------- shapes ---------- */

const n = (value: number) => Number(value.toFixed(2));

export function circle(cx: number, cy: number, r: number): string {
  return `M${n(cx - r)} ${cy}a${r} ${r} 0 1 0 ${n(2 * r)} 0a${r} ${r} 0 1 0 ${n(-2 * r)} 0z`;
}

/** A box whose corners ease into its sides, like Klein's tile, rather than starting as an arc. */
export function box(x: number, y: number, w: number, h: number, r: number): string {
  const p = Math.min(r * 1.4, w / 2, h / 2);
  const k = p * 0.3;
  const [R, B] = [x + w, y + h];
  return (
    `M${n(x + p)} ${n(y)}H${n(R - p)}C${n(R - k)} ${n(y)} ${n(R)} ${n(y + k)} ${n(R)} ${n(y + p)}` +
    `V${n(B - p)}C${n(R)} ${n(B - k)} ${n(R - k)} ${n(B)} ${n(R - p)} ${n(B)}` +
    `H${n(x + p)}C${n(x + k)} ${n(B)} ${n(x)} ${n(B - k)} ${n(x)} ${n(B - p)}` +
    `V${n(y + p)}C${n(x)} ${n(y + k)} ${n(x + k)} ${n(y)} ${n(x + p)} ${n(y)}z`
  );
}

/** Evenly spaced strokes pointing at the centre: rays, teeth, ticks. */
export function rays(cx: number, cy: number, from: number, to: number, count: number, start = 0): string {
  return Array.from({ length: count }, (_, i) => {
    const a = ((start + (360 / count) * i) * Math.PI) / 180;
    const [sin, cos] = [Math.sin(a), Math.cos(a)];
    return `M${n(cx + from * sin)} ${n(cy - from * cos)}L${n(cx + to * sin)} ${n(cy - to * cos)}`;
  }).join("");
}

/** A closed wave around a circle: gears, flowers, seals. */
export function wave(cx: number, cy: number, r: number, depth: number, count: number, start = 0): string {
  const steps = count * 2;
  const at = (i: number) => {
    const a = ((start + (360 / steps) * i) * Math.PI) / 180;
    const radius = i % 2 === 0 ? r + depth : r - depth;
    return { x: cx + radius * Math.sin(a), y: cy - radius * Math.cos(a), a, radius };
  };
  const reach = ((Math.PI * 2) / steps) * 0.46;
  let d = `M${n(at(0).x)} ${n(at(0).y)}`;
  for (let i = 0; i < steps; i++) {
    const [p, q] = [at(i), at(i + 1)];
    d +=
      `C${n(p.x + p.radius * reach * Math.cos(p.a))} ${n(p.y + p.radius * reach * Math.sin(p.a))} ` +
      `${n(q.x - q.radius * reach * Math.cos(q.a))} ${n(q.y - q.radius * reach * Math.sin(q.a))} ${n(q.x)} ${n(q.y)}`;
  }
  return `${d}z`;
}
