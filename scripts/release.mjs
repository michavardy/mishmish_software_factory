// Publishes the two .vsix files as a GitHub release, so people can install without building.
// Run after `npm run package` and after the commit is pushed. Needs the GitHub command line tool (gh), signed in.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const exe = process.platform === "win32" ? "gh.exe" : "gh";
const inPixi = join(os.homedir(), ".pixi", "bin", exe);
const gh = spawnSync(exe, ["--version"]).status === 0 ? exe : existsSync(inPixi) ? inPixi : undefined;
if (!gh) {
  console.error("gh was not found. Install it (https://cli.github.com, or `pixi global install gh`) and run `gh auth login`.");
  process.exit(1);
}

const files = [];
const versions = [];
for (const dir of ["session_ux", "dev-env"]) {
  const { name, version } = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8"));
  const vsix = join(root, dir, `${name}-${version}.vsix`);
  if (!existsSync(vsix)) {
    console.error(`${vsix} is missing. Run \`npm run package\` first.`);
    process.exit(1);
  }
  files.push(vsix);
  versions.push(`${name} ${version}`);
}
const tag = "v" + versions.map((v) => v.replace(" ", "-")).join("_");
const gh$ = (args) => spawnSync(gh, args, { cwd: root, stdio: "inherit" }).status === 0;

// The same versions published twice replace the files of the release that exists.
const exists = spawnSync(gh, ["release", "view", tag], { cwd: root }).status === 0;
const ok = exists
  ? gh$(["release", "upload", tag, ...files, "--clobber"])
  : gh$(["release", "create", tag, ...files, "--title", versions.join(", "), "--generate-notes", "--latest"]);
process.exit(ok ? 0 : 1);
