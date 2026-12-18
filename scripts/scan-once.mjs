// Runs the scanner once against this machine and prints what the extensions would show. For checking by hand.
import { build } from "esbuild";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import os from "node:os";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "node_modules", ".cache", "scan-once.cjs");
await build({ entryPoints: [join(root, "shared/scanner.ts")], bundle: true, outfile: out, platform: "node", format: "cjs", logLevel: "error" });
const { Scanner } = await import(pathToFileURL(out).href);
const scanner = new Scanner(() => ({ projectsDir: process.argv[2] ?? join(os.homedir(), "projects"), recentHours: 12 }));
scanner.scan(Date.now());
// Git and the process list are read in the background. Wait for them, then scan again.
await new Promise((r) => setTimeout(r, 9000));
const state = scanner.scan(Date.now());
for (const a of state.agents) {
  console.log(`${a.status.padEnd(10)} ${a.live ? "live  " : "closed"} "${a.name}" | ${a.project} | ${a.git?.branch ?? "-"}${a.git?.worktree ? " wt:" + a.git.worktree : ""} | ${a.git?.repoUrl ?? "-"} ${a.git?.prUrl ?? ""} | ${a.urls.join(",") || "-"} | outputs ${a.outputs.length}`);
  for (const p of a.processes) console.log(`             pid ${p.pid} ${p.summary} :: ${p.command.slice(0, 90)}${p.logPath ? " log:" + p.logPath : ""}`);
}
console.log(`${state.agents.length} agents, ${state.projects.length} projects`);
process.exit(0);
