// Session UX: works out the name, project, git state and processes of every Claude Code session,
// writes them to ~/.claude/session-ux for the Dev Env panel and the box above the Claude prompt,
// and shows the session of this window in the status bar.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { Scanner } from "../../shared/scanner";
import { addProject, DATA_DIR, LEADER_FILE, readJson, readState, setOverride, STATE_FILE, writeJson } from "../../shared/store";
import { AgentInfo, State } from "../../shared/types";
import { installPromptBox, removePromptBox } from "./promptBox";

const SCAN_MS = 2000;
const LEADER_STALE_MS = 10_000;

function config() {
  const c = vscode.workspace.getConfiguration("sessionUx");
  return {
    projectsDir: c.get<string>("projectsDir") || path.join(os.homedir(), "projects"),
    recentHours: c.get<number>("recentHours") ?? 12,
    ghPath: c.get<string>("ghPath") || undefined,
    promptBox: c.get<boolean>("promptBox") ?? true,
  };
}

let state: State | undefined;
let statusItem: vscode.StatusBarItem;

/** Several VS Code windows run this extension. Only one of them scans; the others read what it wrote. */
function isLeader(now: number): boolean {
  const l = readJson<{ pid: number; at: number }>(LEADER_FILE);
  if (l && l.pid !== process.pid && now - l.at < LEADER_STALE_MS) return false;
  if (!l || l.pid !== process.pid || now - l.at > 3000) writeJson(LEADER_FILE, { pid: process.pid, at: now });
  return true;
}

/** The session this window is about: the Claude tab in front, else the most recent session of the open folders. */
function currentAgent(): AgentInfo | undefined {
  if (!state) return undefined;
  const folders = (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath.toLowerCase());
  const here = state.agents.filter((a) => a.live && folders.some((f) => a.cwd.toLowerCase() === f || a.cwd.toLowerCase().startsWith(f + path.sep)));
  const pool = here.length ? here : state.agents.filter((a) => a.live);
  const label = vscode.window.tabGroups.activeTabGroup?.activeTab?.label;
  if (label) {
    const byTab = pool.find((a) => a.claudeName === label || a.name === label);
    if (byTab) return byTab;
  }
  return pool[0];
}

function branchText(a: AgentInfo): string {
  if (!a.git?.branch) return "";
  return a.git.worktree ? `${a.git.branch} (worktree ${a.git.worktree})` : a.git.branch;
}

function renderStatus(): void {
  const a = currentAgent();
  if (!a) {
    statusItem.hide();
    return;
  }
  const parts = [`$(comment-discussion) ${a.name}`, `$(folder) ${a.project}`];
  if (a.git?.branch) parts.push(`$(git-branch) ${branchText(a)}`);
  if (a.git?.prNumber) parts.push(`$(git-pull-request) #${a.git.prNumber}`);
  if (a.processes.length) parts.push(`$(server-process) ${a.processes[0].pid}${a.processes.length > 1 ? ` +${a.processes.length - 1}` : ""}`);
  statusItem.text = parts.join("  ");

  const md = new vscode.MarkdownString(undefined, true);
  md.appendMarkdown(`**${a.name}**${a.nameIsUser ? "" : " (automatic name)"}\n\n`);
  md.appendMarkdown(`Project: ${a.project}${a.projectIsUser ? "" : " (automatic)"}\n\n`);
  if (a.git?.branch) md.appendMarkdown(`Branch: \`${branchText(a)}\`\n\n`);
  const links: string[] = [];
  if (a.git?.repoUrl) links.push(`[${a.git.isGithub ? "GitHub" : "Remote"}](${a.git.repoUrl})`);
  if (a.git?.prUrl) links.push(`[PR #${a.git.prNumber}](${a.git.prUrl})`);
  for (const u of a.urls) links.push(`[${u.replace("http://", "")}](${u})`);
  if (links.length) md.appendMarkdown(links.join(" · ") + "\n\n");
  for (const p of a.processes) md.appendMarkdown(`pid ${p.pid}: ${p.summary}\n\n`);
  md.appendMarkdown("Click for actions");
  statusItem.tooltip = md;
  statusItem.show();
}

async function pickAgent(): Promise<AgentInfo | undefined> {
  const current = currentAgent();
  if (!state || state.agents.length <= 1) return current;
  const items = state.agents.map((a) => ({ label: a.name, description: `${a.project}${a === current ? " · this window" : ""}`, agent: a }));
  items.sort((x, y) => Number(y.agent === current) - Number(x.agent === current));
  return (await vscode.window.showQuickPick(items, { placeHolder: "Which session?" }))?.agent;
}

async function rename(a?: AgentInfo): Promise<void> {
  a ??= await pickAgent();
  if (!a) return;
  const value = await vscode.window.showInputBox({ prompt: "Session name. Leave empty to go back to the automatic name.", value: a.name });
  if (value === undefined) return;
  setOverride(a.sessionId, { name: value.trim() || undefined });
  refresh();
}

async function setProject(a?: AgentInfo): Promise<void> {
  a ??= await pickAgent();
  if (!a || !state) return;
  const NEW = "$(add) New project…";
  const AUTO = `$(sync) Automatic (${a.autoProject})`;
  const pick = await vscode.window.showQuickPick([AUTO, NEW, ...state.projects], { placeHolder: `Project of "${a.name}"` });
  if (!pick) return;
  if (pick === AUTO) setOverride(a.sessionId, { project: undefined });
  else if (pick === NEW) {
    const name = (await vscode.window.showInputBox({ prompt: "Name of the new project" }))?.trim();
    if (!name) return;
    addProject(name);
    setOverride(a.sessionId, { project: name });
  } else setOverride(a.sessionId, { project: pick });
  refresh();
}

async function actions(): Promise<void> {
  const a = currentAgent();
  if (!a) {
    void vscode.window.showInformationMessage("Session UX: no Claude Code session is open in this window.");
    return;
  }
  type Item = vscode.QuickPickItem & { run: () => unknown };
  const open = (url: string) => () => vscode.env.openExternal(vscode.Uri.parse(url));
  const items: Item[] = [
    { label: "$(edit) Rename session", description: a.name, run: () => rename(a) },
    { label: "$(folder) Change project", description: a.project, run: () => setProject(a) },
    { label: a.priority ? "$(star-full) Remove high priority" : "$(star-empty) Mark as high priority", run: () => (setOverride(a.sessionId, { priority: !a.priority }), refresh()) },
  ];
  if (a.git?.repoUrl) items.push({ label: `$(github) Open ${a.git.isGithub ? "GitHub" : "remote"}`, description: a.git.repoUrl, run: open(a.git.repoUrl) });
  if (a.git?.prUrl) items.push({ label: `$(git-pull-request) Open PR #${a.git.prNumber}`, description: a.git.prUrl, run: open(a.git.prUrl) });
  for (const u of a.urls) items.push({ label: `$(globe) Open ${u}`, run: open(u) });
  for (const p of a.processes) {
    items.push({
      label: `$(server-process) pid ${p.pid}: ${p.summary}`,
      description: p.logPath ? "open log" : "copy pid",
      detail: p.command,
      run: () => (p.logPath ? vscode.window.showTextDocument(vscode.Uri.file(p.logPath)) : vscode.env.clipboard.writeText(String(p.pid))),
    });
  }
  if (a.outputSummaryPath) items.push({ label: `$(file-media) Open outputs (${a.outputs.length})`, run: () => vscode.env.openExternal(vscode.Uri.file(a.outputSummaryPath!)) });
  const pick = await vscode.window.showQuickPick(items, { placeHolder: `${a.name} · ${a.project}${a.git?.branch ? " · " + branchText(a) : ""}` });
  await pick?.run();
}

let scanner: Scanner;
let lastWritten = "";
let lastWriteAt = 0;

function refresh(): void {
  const now = Date.now();
  try {
    if (isLeader(now)) {
      const next = scanner.scan(now);
      const body = JSON.stringify(next.agents) + JSON.stringify(next.projects);
      // Readers use updatedAt to see that the scanner is alive, so the file is written every few seconds even when nothing changed.
      if (body !== lastWritten || now - lastWriteAt > 5000) {
        writeJson(STATE_FILE, next);
        lastWritten = body;
        lastWriteAt = now;
      }
      state = next;
    } else state = readState() ?? state;
  } catch (e) {
    console.error("session-ux scan failed", e);
  }
  renderStatus();
}

function syncPromptBox(context: vscode.ExtensionContext, announce: boolean): void {
  try {
    if (config().promptBox) {
      const changed = installPromptBox(context.extensionPath);
      if (changed || announce) {
        void vscode.window.showInformationMessage(
          "Session UX: the box above the Claude prompt is installed. It shows in Claude Code sessions you start from now on. Turn it off with the setting sessionUx.promptBox.",
        );
      }
    } else if (removePromptBox() || announce) {
      void vscode.window.showInformationMessage("Session UX: the box above the Claude prompt is removed. Sessions that are open keep it until they restart.");
    }
  } catch (e: any) {
    void vscode.window.showWarningMessage(`Session UX: could not set up the box above the Claude prompt. ${e?.message ?? e}`);
  }
}

export function activate(context: vscode.ExtensionContext): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  scanner = new Scanner(config, () => setTimeout(refresh, 50));

  statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000);
  statusItem.command = "sessionUx.actions";
  statusItem.name = "Session UX";

  context.subscriptions.push(
    statusItem,
    vscode.commands.registerCommand("sessionUx.actions", actions),
    vscode.commands.registerCommand("sessionUx.rename", () => rename()),
    vscode.commands.registerCommand("sessionUx.setProject", () => setProject()),
    vscode.commands.registerCommand("sessionUx.installPromptBox", async () => {
      await vscode.workspace.getConfiguration("sessionUx").update("promptBox", true, vscode.ConfigurationTarget.Global);
      syncPromptBox(context, true);
    }),
    vscode.commands.registerCommand("sessionUx.removePromptBox", async () => {
      await vscode.workspace.getConfiguration("sessionUx").update("promptBox", false, vscode.ConfigurationTarget.Global);
      syncPromptBox(context, true);
    }),
    vscode.window.tabGroups.onDidChangeTabs(renderStatus),
    vscode.window.tabGroups.onDidChangeTabGroups(renderStatus),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("sessionUx.promptBox")) syncPromptBox(context, false);
    }),
  );

  syncPromptBox(context, false);
  refresh();
  const timer = setInterval(refresh, SCAN_MS);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });
}

export function deactivate(): void {
  // Give the scanning role up at once, so another window takes over without waiting.
  const l = readJson<{ pid: number }>(LEADER_FILE);
  if (l?.pid === process.pid) fs.rmSync(LEADER_FILE, { force: true });
}
