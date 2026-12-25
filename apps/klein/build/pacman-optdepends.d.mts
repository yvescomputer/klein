export function optionalDepends(fpmArgs?: readonly string[]): string[];
export function withOptDepends(pkginfo: string, optdepends: readonly string[]): string;
export function withPkginfoDigest(mtree: string, pkginfo: string): string;
export function addOptDepends(file: string, optdepends: readonly string[]): Promise<boolean>;
export default function artifactBuildCompleted(event: {
  file?: string;
  packager?: { config?: { pacman?: { fpm?: string[] } } };
  updateInfo?: { sha512: string; size: number };
}): Promise<void>;
