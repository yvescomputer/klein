export const REPOSITORY_URL = "https://github.com/yvescomputer/klein";
export const RELEASES_URL = `${REPOSITORY_URL}/releases`;

/** A build stays on its own feed. Switching tracks requires an explicit install. */
export function releaseChannel(version: string): "latest" | "next" | null {
  if (/^\d+\.\d+\.\d+$/.test(version)) return "latest";
  if (/^\d+\.\d+\.\d+-next\.\d+$/.test(version)) return "next";
  return null;
}
