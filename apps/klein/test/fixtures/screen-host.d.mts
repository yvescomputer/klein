import type { ScreenHost, ScreenOpenOptions, ScreenSession, ScreenSink, ScreenStatus } from "@klein-kit/computer";
import type { RemoteClientMessage } from "../../src/shared/remote.js";

export interface FakeScreenSession extends ScreenSession {
  got: RemoteClientMessage[];
  closed: string | undefined;
  sink: ScreenSink;
}
export function createScreenHost(options?: { video?: string; platform?: string; status?: Partial<ScreenStatus> }): ScreenHost & {
  sessions: FakeScreenSession[];
  opened: ScreenOpenOptions[];
  current: ScreenStatus;
};
export function accessUnits(bytes: Uint8Array): Uint8Array[];
