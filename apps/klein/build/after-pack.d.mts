export const MAC_FUSES: {
  runAsNode: boolean;
  enableNodeOptionsEnvironmentVariable: boolean;
  enableNodeCliInspectArguments: boolean;
  enableEmbeddedAsarIntegrityValidation: boolean;
  onlyLoadAppFromAsar: boolean;
  resetAdHocDarwinSignature: boolean;
};
export default function afterPack(context: {
  appOutDir: string;
  electronPlatformName: string;
  packager: {
    appInfo: { productFilename: string };
    generateFuseConfig(fuses: typeof MAC_FUSES): Promise<unknown>;
    addElectronFuses(context: unknown, fuses: unknown): Promise<unknown>;
  };
}): Promise<void>;
