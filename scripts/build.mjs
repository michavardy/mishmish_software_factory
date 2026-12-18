// Builds both extensions. With --package it also makes the .vsix files, with --install it installs them into VS Code.
// Pass extension folder names to limit the work: node scripts/build.mjs --package --install dev-env
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const all = ["session_ux", "dev-env"];
const picked = args.filter((a) => !a.startsWith("--"));
const targets = picked.length ? picked : all;

function run(cmd, cmdArgs, cwd) {
  // shell: true lets Windows find the .cmd wrappers of vsce and code.
  const r = spawnSync(cmd, cmdArgs, { cwd, stdio: "inherit", shell: true });
  if (r.status !== 0) {
    console.error(`failed: ${cmd} ${cmdArgs.join(" ")}`);
    process.exit(r.status ?? 1);
  }
}

for (const name of targets) {
  if (!all.includes(name)) {
    console.error(`unknown extension "${name}". Choose from: ${all.join(", ")}`);
    process.exit(1);
  }
  const dir = join(root, name);
  rmSync(join(dir, "dist"), { recursive: true, force: true });
  await esbuild.build({
    entryPoints: [join(dir, "src/extension.ts")],
    bundle: true,
    outfile: join(dir, "dist/extension.js"),
    platform: "node",
    format: "cjs",
    target: "node20",
    external: ["vscode"],
  });
  // Each section of a panel is its own small browser script.
  for (const [entry, out] of [["main.ts", "webview.js"], ["servers.ts", "servers.js"]]) {
    const file = join(dir, "src/webview", entry);
    if (existsSync(file)) await esbuild.build({ entryPoints: [file], bundle: true, outfile: join(dir, "dist", out), platform: "browser", format: "iife", target: "es2022" });
  }
  // Dev Env creates the user's config.yaml from this example.
  if (name === "dev-env") cpSync(join(root, "example.config.yaml"), join(dir, "example.config.yaml"));
  // Each .vsix carries the licence of the repository.
  cpSync(join(root, "LICENSE"), join(dir, "LICENSE"));
  console.log(`built ${name}`);

  if (flags.has("--package") || flags.has("--install")) {
    const { version, name: pkgName } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const vsix = join(dir, `${pkgName}-${version}.vsix`);
    run(`"${join(root, "node_modules", ".bin", "vsce")}"`, ["package", "--no-dependencies", "--out", `"${vsix}"`], dir);
    if (flags.has("--install")) {
      run("code", ["--install-extension", `"${vsix}"`, "--force"], dir);
      console.log(`installed ${pkgName} ${version}. Run "Developer: Reload Window" in VS Code to use it.`);
    }
  }
}
