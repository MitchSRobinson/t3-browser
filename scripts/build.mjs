import { build } from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";
import sharp from "sharp";

await mkdir("dist", { recursive: true });
const defaults = {
  bundle: true,
  logLevel: "info",
  legalComments: "linked",
  define: { "process.env.NODE_ENV": '"production"' },
};
await Promise.all([
  sharp("assets/icon.svg").png().toFile("dist/icon.png"),
  build({
    ...defaults,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron", "bufferutil", "utf-8-validate"],
    entryPoints: {
      main: "src/main/index.ts",
      shell: "src/preload/shell.ts",
      picker: "src/preload/picker.ts",
    },
    outdir: "dist",
    outExtension: { ".js": ".cjs" },
  }),
  build({
    ...defaults,
    platform: "browser",
    target: "chrome144",
    jsx: "automatic",
    minify: true,
    entryPoints: ["src/ui/index.tsx"],
    outfile: "dist/ui.js",
  }),
  copyFile("src/ui/index.html", "dist/index.html"),
]);
