import { packager } from "@electron/packager";
import { flipFuses, FuseVersion, FuseV1Options as Fuse } from "@electron/fuses";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";

const mac = process.platform === "darwin";
const pkg = JSON.parse(await readFile("package.json", "utf8"));
const { name, version, productName, description, main, license } = pkg;
const staging = await mkdtemp(join(tmpdir(), "t3-browser-package-"));
try {
  // Only bundle the compiled entry points. No development tree, test fixture,
  // browser profile or installed dependency directory is copied.
  const dir = join(staging, "app");
  await mkdir(dir);
  await writeFile(
    join(dir, "package.json"),
    JSON.stringify({ name, version, productName, description, main, license }),
  );
  await cp("LICENSE", join(dir, "LICENSE"));
  await cp("dist", join(dir, "dist"), { recursive: true });
  const require = createRequire(import.meta.url);
  const reactDom = createRequire(require.resolve("react-dom"));
  const notices = await Promise.all(
    [...Object.keys(pkg.dependencies), "scheduler"].map(async (dep) => {
      // React DOM owns scheduler, so resolve it from there under pnpm.
      const root = dep === "scheduler" ? dirname(reactDom.resolve(dep)) : join("node_modules", dep);
      const license = await readFile(join(root, "LICENSE"), "utf8");
      return `## ${dep}\n\n${license}`;
    }),
  );
  await writeFile(
    join(dir, "THIRD_PARTY_NOTICES.md"),
    [await readFile("THIRD_PARTY_NOTICES.md", "utf8"), ...notices].join("\n\n"),
  );
  let icon;
  if (mac) {
    const set = join(staging, "icon.iconset");
    await mkdir(set);
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const suffix = scale === 2 ? "@2x" : "";
        await sharp("dist/icon.png")
          .resize(size * scale)
          .png()
          .toFile(join(set, `icon_${size}x${size}${suffix}.png`));
      }
    }
    icon = join(staging, "icon.icns");
    execFileSync("iconutil", ["--convert", "icns", "--output", icon, set]);
  }
  const [out] = await packager({
    dir,
    name: productName,
    appBundleId: "dev.t3browser.companion",
    appCategoryType: "public.app-category.developer-tools",
    icon,
    out: resolve("release"),
    overwrite: true,
    prune: false,
    asar: true,
    electronVersion: pkg.devDependencies.electron,
    platform: process.platform,
    arch: process.arch,
    darwinDarkModeSupport: true,
  });
  const binary = join(
    out,
    productName + (mac ? ".app" : process.platform === "win32" ? ".exe" : ""),
  );
  await flipFuses(binary, {
    version: FuseVersion.V1,
    [Fuse.RunAsNode]: false,
    [Fuse.EnableCookieEncryption]: true,
    [Fuse.EnableNodeOptionsEnvironmentVariable]: false,
    [Fuse.EnableNodeCliInspectArguments]: false,
    [Fuse.OnlyLoadAppFromAsar]: true,
    ...(mac ? { [Fuse.EnableEmbeddedAsarIntegrityValidation]: true } : {}),
  });
  if (mac) {
    execFileSync("/usr/bin/codesign", [
      "--force",
      "--deep",
      "--sign",
      "-",
      "--timestamp=none",
      binary,
    ]);
    execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", binary]);
  }
  console.log(`Built ${binary}`);
} finally {
  await rm(staging, { recursive: true, force: true });
}
