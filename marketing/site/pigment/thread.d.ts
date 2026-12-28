export interface Pose { x: number; y: number; dx: number; dy: number; air: number; k?: number }
/** `rest` is the tape position at which “Klein” is written and its i is dotted. */
export function createTape(): { segments: number[][]; rest: number; pose(at: number): Pose };
