import { useId } from "react";

/*
 * Klein's mark: a Klein-blue tile with two eyes. The proportions match the
 * app icon (build/make-icons.mjs) and the iOS mark (klein-ios Logo.swift);
 * change them together. Drawn on a 36 grid: eyes 4.5 × 7.5, 5 apart.
 */
const EYES = [
  { x: 11.75, y: 14.25 },
  { x: 19.75, y: 14.25 },
];

export function KleinMark({ size = 24, className }: { size?: number; className?: string }) {
  const id = useId();
  return (
    <svg
      aria-hidden="true"
      className={["klein-mark", className].filter(Boolean).join(" ")}
      height={size}
      viewBox="0 0 36 36"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <radialGradient cx="0.3" cy="0.18" gradientUnits="objectBoundingBox" id={`${id}-fill`} r="1.2">
          <stop offset="0" stopColor="#4a76ff" />
          <stop offset="0.5" stopColor="#0a3ad0" />
          <stop offset="1" stopColor="#001c78" />
        </radialGradient>
        <linearGradient id={`${id}-rim`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.35" />
          <stop offset="0.5" stopColor="#ffffff" stopOpacity="0" />
          <stop offset="1" stopColor="#000000" stopOpacity="0.25" />
        </linearGradient>
      </defs>
      <rect fill={`url(#${id}-fill)`} height="36" rx="11" width="36" />
      <rect fill="none" height="35" rx="10.5" stroke={`url(#${id}-rim)`} width="35" x="0.5" y="0.5" />
      <g className="klein-mark-eyes" fill="#ffffff">
        {EYES.map(({ x, y }) => (
          <rect height="7.5" key={x} rx="2.25" width="4.5" x={x} y={y} />
        ))}
      </g>
    </svg>
  );
}

/** A rounded rectangle as a path, so one shape can be cut out of another. */
function roundedRect(x: number, y: number, width: number, height: number, r: number): string {
  const arc = (dx: number, dy: number) => `a${r} ${r} 0 0 1 ${dx} ${dy}`;
  return `M${x + r} ${y}h${width - 2 * r}${arc(r, r)}v${height - 2 * r}${arc(-r, r)}h${2 * r - width}${arc(-r, -r)}v${2 * r - height}${arc(r, -r)}z`;
}

const MONO_PATH = [roundedRect(0, 0, 36, 36, 11), ...EYES.map(({ x, y }) => roundedRect(x, y, 4.5, 7.5, 2.25))].join("");

/** The mark in one colour, the text's, its eyes cut out: for rows. A margin keeps the solid tile the size of the line glyphs beside it. */
export function MonoKleinMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={["klein-mark-mono", className].filter(Boolean).join(" ")}
      height={size}
      viewBox="-3 -3 42 42"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d={MONO_PATH} fill="currentColor" fillRule="evenodd" />
    </svg>
  );
}

/** The mark looking glum, for an image that's gone: drawn in the text colour, eyes low, a frown. */
export function SadKleinMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      height={size}
      viewBox="0 0 36 36"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect height="33" rx="10" stroke="currentColor" strokeWidth="2" width="33" x="1.5" y="1.5" />
      <g fill="currentColor">
        <rect height="5" rx="2.25" width="4.5" x="11.75" y="16" />
        <rect height="5" rx="2.25" width="4.5" x="19.75" y="16" />
      </g>
      <path d="M 14.5 27 Q 18 24.5 21.5 27" stroke="currentColor" strokeLinecap="round" strokeWidth="2" />
    </svg>
  );
}
