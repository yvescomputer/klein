export interface Mark { d: string; fill: string; rule?: CanvasFillRule; paint?: (context: CanvasRenderingContext2D) => void }
export const MARKS: Record<string, Mark>;
