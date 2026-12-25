# Desktop third-party notices

The desktop build generates an index and notice text for each installed production dependency, including transitive dependencies and installed peers. The inventory also covers the Electron runtime, Geist Mono's box-drawing symbols and PDF.js assets copied by the desktop build. Development tools and first-party workspace packages are excluded. Optional dependencies may differ by operating system.

Run from the repository root with a frozen install.

```sh
pnpm install --frozen-lockfile
node --test scripts/licenses.test.mjs
pnpm --filter klein run build:sdk
pnpm --filter klein run build:app
```

Inspect `apps/klein/dist/THIRD-PARTY-NOTICES.txt`. Each packaged copy should contain the same text in `resources/app.asar.unpacked/dist/THIRD-PARTY-NOTICES.txt` on Linux and Windows or `Contents/Resources/app.asar.unpacked/dist/THIRD-PARTY-NOTICES.txt` on macOS. Keep Electron and Chromium notices that ship with the runtime.

The generator stops on an unfamiliar license expression, an absent required package or missing notice text without a version-specific supplement. Check the upstream package, copied assets and release implications before updating the expression list or a supplement. Include new assets copied from development dependencies in `scripts/licenses.mjs`.

## Findings from the December 2026 Linux build

The frozen installation yielded 129 third-party package versions. All declared a license. Five MIT packages lacked a top-level notice in their installed tarball. The build labels supplemental text explicitly.

| Package | Attribution source |
| --- | --- |
| onnxruntime-node and onnxruntime-common 1.31.1 | Microsoft copyright in each package’s TypeScript source under `lib/` |
| yoga-layout 3.2.1 | Meta copyright in `src/index.ts` |
| lazy-val 1.0.5 | Author listed in the package manifest |
| @alcalzone/ansi-tokenize 0.1.3 | Author listed in the package manifest |

Before distribution, verify the supplemental notices against upstream releases, especially the two author-only entries. Check bundled native and embedded components separately, including ONNX Runtime’s DirectML and DXCompiler DLLs, KaTeX fonts, and any models distributed outside npm. The scan reads package declarations and notice files. It does not inspect binary internals or establish redistribution rights. Repeat the packaged-file check on each target platform.
