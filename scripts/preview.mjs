// Writes docs/preview.html: the Agents table with sample data, for checking the look in a browser without VS Code.
import { build } from "esbuild";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "node_modules", ".cache", "render.cjs");
await build({ entryPoints: [join(root, "dev-env/src/webview/render.ts")], bundle: true, outfile: out, platform: "node", format: "cjs", logLevel: "error" });
const { renderPanel } = await import(pathToFileURL(out).href);

const base = { live: true, nameIsUser: false, projectIsUser: false, priority: false, cwd: "", urls: [], processes: [], outputs: [], lastEventAt: 0 };
const agent = (o) => ({ ...base, autoName: o.name, autoProject: o.project, ...o });
const gh = "https://github.com/example/shop";
const agents = [
  agent({ sessionId: "1", name: "Checkout page redesign", project: "shop", status: "working", lastEventAt: 9, priority: true,
    git: { branch: "feature/checkout", repoUrl: gh, isGithub: true, prUrl: gh + "/pull/42", prNumber: 42 },
    urls: ["http://localhost:5173"], processes: [{ pid: 18244, summary: "Vite dev server", command: "node vite", ports: [5173], startedAt: 0, logPath: "/tmp/a.output" }],
    outputs: ["a.png", "b.html"], outputSummaryPath: "/tmp/out.html" }),
  agent({ sessionId: "5", name: "Tune model settings", project: "vision_lab", status: "background", statusDetail: "a background job is running", lastEventAt: 7, git: { branch: "tuning" } }),
  agent({ sessionId: "2", name: "Fix flaky payment test", project: "shop", status: "needs-user", statusDetail: "Permission: Edit pay.ts", lastEventAt: 8, git: { branch: "fix/flaky-test", worktree: "flaky", repoUrl: gh, isGithub: true } }),
  agent({ sessionId: "3", name: "Train image classifier", nameIsUser: true, project: "vision_lab", status: "broken", statusDetail: "rate limit", lastEventAt: 7, git: { branch: "main" },
    processes: [{ pid: 9120, summary: "python train.py", command: "python train.py --epochs 30", ports: [], startedAt: 0 }] }),
  agent({ sessionId: "4", name: "Weekly report export", project: "reports", status: "done", lastEventAt: 6, git: { branch: "v2", repoUrl: gh, isGithub: true } }),
  agent({ sessionId: "5", name: "Explain cache design", project: "research notes", projectIsUser: true, status: "idle", live: false, lastEventAt: 5 }),
];
const state = { updatedAt: 0, projectsDir: "", projects: ["reports", "research notes", "vision_lab", "shop"], agents };
const css = readFileSync(join(root, "dev-env/media/panel.css"), "utf8");
const theme = `:root{--vscode-foreground:#ccc;--vscode-font-family:Segoe UI,sans-serif;--vscode-font-size:13px;--vscode-sideBar-background:#252526;
--vscode-descriptionForeground:#9d9d9d;--vscode-sideBarSectionHeader-background:#2d2d30;--vscode-list-hoverBackground:#2a2d2e;--vscode-badge-background:#4d4d4d;
--vscode-badge-foreground:#fff;--vscode-textLink-foreground:#3794ff;--vscode-disabledForeground:#777;--vscode-progressBar-background:#0e70c0;--vscode-list-inactiveSelectionBackground:#37373d;--vscode-focusBorder:#007fd4}
body{background:#252526}`;
writeFileSync(join(root, "docs/preview.html"), `<!doctype html><meta charset="utf-8"><title>Dev Env preview</title><style>${theme}${css}</style><div id="root">${renderPanel(state, false, new Set(["reports"]), "2")}</div>`);
console.log("wrote docs/preview.html");
