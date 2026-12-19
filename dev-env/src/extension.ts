// Dev Env: the side panel. It shows what Session UX wrote, saves what the user changes,
// marks the session in front, and jumps between sessions from the keyboard.
import * as fs from "fs";
import * as vscode from "vscode";
import { agentsOfWindow, matchesTab, pickCurrent, stepId } from "../../shared/current";
import * as path from "path";
import { applyOverrides, idleToClose } from "../../shared/overrides";
import { addProject, DATA_DIR, ORDER_FILE, readOrder, readOverrides, readState, setOverride, STATE_FILE, writeJson } from "../../shared/store";
import { AgentInfo, PanelOrder, State } from "../../shared/types";
import { isRemoteControlOn, REMOTE_COMMAND, setRemoteControl } from "./remote";
import { ServerManager, ServersView } from "./servers/manager";
import { Transcripts } from "./transcript";
import { extendOrder, visibleOrder } from "./webview/render";

/** Messages the panel sends. */
type FromPanel =
  | { type: "ready" }
  | { type: "collapsed"; projects: string[] }
  | { type: "select"; sessionId: string }
  | { type: "rename"; sessionId: string; name: string }
  | { type: "project"; sessionId: string; project: string; isNew?: boolean }
  | { type: "priority"; sessionId: string; priority: boolean }
  | { type: "archive"; sessionId: string }
  | { type: "closeIdle"; project?: string }
  | { type: "remote"; sessionId: string }
  | { type: "transcript"; sessionId: string }
  | { type: "openUrl"; url: string }
  | { type: "openFile"; path: string; external?: boolean };

function folders(): string[] {
  return (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath);
}

const LOG_FILE = path.join(DATA_DIR, "dev-env.log");

/** A short log of tab changes and jumps, kept so a problem with the selection or the keys can be looked up afterwards. */
function log(text: string): void {
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 200_000) fs.rmSync(LOG_FILE);
    fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${text}\n`);
  } catch {
    /* the log is a convenience */
  }
}

/** The title of the tab in front when it is a Claude Code tab, else undefined. */
function claudeTabLabel(): string | undefined {
  const tab = vscode.window.tabGroups.activeTabGroup?.activeTab;
  if (!tab || !(tab.input instanceof vscode.TabInputWebview)) return undefined;
  return tab.input.viewType.includes("claudeVSCodePanel") ? tab.label : undefined;
}

class AgentsView implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private lastSent = "";
  private collapsed = new Set<string>();
  /** The session marked in the table. It stays marked while a tab that is not a session is in front. */
  private markedId: string | undefined;
  /** For a moment after a jump the tab in front is still the old one, so it must not decide the marked row. */
  private ignoreTabUntil = 0;

  readonly transcripts = new Transcripts((sessionId) => void this.open(sessionId));

  constructor(private context: vscode.ExtensionContext) {
    this.collapsed = new Set(context.workspaceState.get<string[]>("collapsed") ?? []);
  }

  /**
   * Opens the transcript tab of a session: thoughts, tool calls and results in full.
   * Without an id it is the marked row. The id may come from a link, so it need not be in the table.
   */
  showTranscript(sessionId?: string): void {
    const state = this.shownState() ?? readState();
    const id = sessionId ?? this.currentId(state);
    if (!id) {
      void vscode.window.showInformationMessage("Dev Env: no session is marked.");
      return;
    }
    const agent = state?.agents.find((a) => a.sessionId === id);
    log(`transcript ${id} "${agent?.name ?? ""}"`);
    this.transcripts.show(id, agent?.name ?? agent?.claudeName);
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.context.extensionUri, "media");
    const dist = vscode.Uri.joinPath(this.context.extensionUri, "dist");
    view.webview.options = { enableScripts: true, localResourceRoots: [media, dist] };
    const css = view.webview.asWebviewUri(vscode.Uri.joinPath(media, "panel.css"));
    const js = view.webview.asWebviewUri(vscode.Uri.joinPath(dist, "webview.js"));
    const csp = `default-src 'none'; style-src ${view.webview.cspSource}; script-src ${view.webview.cspSource};`;
    view.webview.html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${css}"></head>
<body><div id="root"></div><script src="${js}"></script></body></html>`;
    view.webview.onDidReceiveMessage((m: FromPanel) => this.onMessage(m));
    view.onDidChangeVisibility(() => view.visible && this.push(true));
    view.onDidDispose(() => (this.view = undefined));
  }

  private currentId(state: State | undefined): string | undefined {
    if (!state) return undefined;
    const label = Date.now() < this.ignoreTabUntil ? undefined : claudeTabLabel();
    this.markedId = pickCurrent(state.agents, folders(), label, this.markedId)?.sessionId;
    return this.markedId;
  }

  /** The kept order of the table, with anything new added at the end and saved. */
  private order(state: State | undefined): PanelOrder {
    const kept = readOrder();
    if (!state) return kept;
    const next = extendOrder(kept, state.agents);
    if (next !== kept) {
      // Sessions that are long gone would make the file grow for ever.
      if (next.agents.length > 2000) next.agents = next.agents.slice(-1500);
      try {
        writeJson(ORDER_FILE, next);
      } catch {
        /* the order still holds for this draw */
      }
    }
    return next;
  }

  /** Sends the state to the panel when it changed. */
  push(force = false): void {
    if (!this.view?.visible) return;
    // The user's choices are laid over the state, so a change shows at once and does not snap back until the next scan.
    const read = readState();
    const state: State | undefined = read && applyOverrides(read, readOverrides());
    const now = Date.now();
    // Session UX rewrites the file every few seconds. An old file means it is not running.
    const isStale = !state || now - state.updatedAt > 20_000;
    const currentId = this.currentId(state);
    const remoteAll = isRemoteControlOn();
    const order = this.order(state);
    const body = JSON.stringify([state?.agents, state?.projects, isStale, currentId, remoteAll, order]);
    if (!force && body === this.lastSent) return;
    this.lastSent = body;
    void this.view.webview.postMessage({ type: "state", state, isStale, currentId, remoteAll, order });
  }

  /** Another tab came to the front: mark its row at once. */
  tabChanged(): void {
    const tab = vscode.window.tabGroups.activeTabGroup?.activeTab;
    const viewType = tab?.input instanceof vscode.TabInputWebview ? tab.input.viewType : "";
    this.push();
    log(`tab "${tab?.label ?? ""}" ${viewType} -> marked ${this.markedId ?? "none"}`);
  }

  /** Brings the next or previous session of the table to the front and puts the cursor in its prompt. */
  async jump(step: 1 | -1): Promise<void> {
    const state = readState();
    if (!state) return;
    // Only sessions of this window: opening one that runs in another window would start it a second time here.
    const mine = agentsOfWindow(state.agents, folders());
    const order = visibleOrder(mine, this.collapsed, this.order(state));
    const target = stepId(order, this.currentId(state), step);
    if (!target) {
      void vscode.window.showInformationMessage("Dev Env: there is no other session to go to.");
      return;
    }
    log(`jump ${step > 0 ? "down" : "up"}: order ${order.length}, to ${target}`);
    await this.open(target);
  }

  /** Opens a new Claude Code session in a tab, with the cursor in its prompt. */
  async newSession(): Promise<void> {
    try {
      this.ignoreTabUntil = Date.now() + 1500;
      await vscode.commands.executeCommand("claude-vscode.sessionsView.newSession");
      await new Promise((r) => setTimeout(r, 300));
      await vscode.commands.executeCommand("claude-vscode.focus", "fromElsewhere");
      log("new session");
    } catch (e: any) {
      log(`new session failed: ${e?.message ?? e}`);
      void vscode.window.showWarningMessage(`Dev Env: could not open a new session. ${e?.message ?? e}`);
    }
  }

  /** Brings one session to the front and puts the cursor in its prompt. */
  async open(sessionId: string): Promise<void> {
    const state = readState();
    const agent = state?.agents.find((a) => a.sessionId === sessionId);
    if (!state || !agent) return;
    if (agent.live && !agentsOfWindow(state.agents, folders()).includes(agent)) {
      // Opening it here would start the same session a second time.
      void vscode.window.showInformationMessage(`Dev Env: "${agent.name}" runs in another VS Code window (${agent.cwd}).`);
      return;
    }
    this.markedId = sessionId;
    this.ignoreTabUntil = Date.now() + 1500;
    this.push();
    try {
      // Claude Code shows the tab of the session when it is open, and opens the session in a tab when it is not.
      await vscode.commands.executeCommand("claude-vscode.editor.open", sessionId);
      await new Promise((r) => setTimeout(r, 120));
      await vscode.commands.executeCommand("claude-vscode.focus", "fromElsewhere");
      log(`opened ${sessionId} "${agent.name}"`);
    } catch (e: any) {
      log(`open ${sessionId} failed: ${e?.message ?? e}`);
      void vscode.window.showWarningMessage(`Dev Env: could not open the session. ${e?.message ?? e}`);
    }
  }

  /**
   * Readies one session for the phone. Claude Code turns Remote Control on only from the session's own prompt,
   * so this opens the session and leaves the command on the clipboard for the user to paste.
   */
  async remote(sessionId: string): Promise<void> {
    await vscode.env.clipboard.writeText(REMOTE_COMMAND);
    await this.open(sessionId);
    log(`remote control offered for ${sessionId}`);
    void vscode.window.showInformationMessage(`Dev Env: ${REMOTE_COMMAND} is copied. Press Ctrl+V, then Enter, in the prompt to continue this session on your phone.`);
  }

  /** Turns Remote Control for every session on or off, in Claude Code's user settings. */
  async toggleRemoteAll(): Promise<void> {
    const on = !isRemoteControlOn();
    try {
      setRemoteControl(on);
    } catch (e: any) {
      void vscode.window.showErrorMessage(`Dev Env: could not change ~/.claude/settings.json. ${e?.message ?? e}`);
      return;
    }
    log(`remote control for all sessions ${on ? "on" : "off"}`);
    this.push();
    void vscode.window.showInformationMessage(
      on
        ? "Dev Env: Remote Control is on for all sessions. New sessions show up in the Claude phone app. For a session that is already open, use its phone icon if it does not show there."
        : "Dev Env: Remote Control at startup is off. Sessions that are connected now stay connected until they are closed.",
    );
  }

  /** The state as the panel shows it: with the user's choices, without archived sessions. */
  private shownState(): State | undefined {
    const read = readState();
    return read && applyOverrides(read, readOverrides());
  }

  /** The Claude tabs of a session in this window. Tabs carry only a title: when another session has the same title, one tab and not all of them. */
  private tabsOf(agent: AgentInfo, here: AgentInfo[]): vscode.Tab[] {
    const tabs = vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .filter((t) => t.input instanceof vscode.TabInputWebview && t.input.viewType.includes("claudeVSCodePanel") && matchesTab(agent, t.label));
    const isShared = tabs.length > 0 && here.some((a) => a !== agent && matchesTab(a, tabs[0].label));
    return isShared ? [tabs.find((t) => t.isActive) ?? tabs[0]] : tabs;
  }

  /**
   * Archives a session: closes its Claude tab in this window and takes it off the list.
   * Without an id it archives the marked row. The session comes back when it is used again.
   */
  async archive(sessionId?: string): Promise<void> {
    const state = this.shownState();
    const id = sessionId ?? this.currentId(state);
    const agent = state?.agents.find((a) => a.sessionId === id);
    if (!state || !agent) {
      if (!sessionId) void vscode.window.showInformationMessage("Dev Env: no session is marked.");
      return;
    }
    const here = agentsOfWindow(state.agents, folders());
    const isElsewhere = agent.live && !here.includes(agent);
    if (agent.status === "working" && !isElsewhere) {
      const ok = await vscode.window.showWarningMessage(`"${agent.name}" is still working. Archiving closes its tab and stops the work.`, { modal: true }, "Archive");
      if (ok !== "Archive") return;
    }

    const toClose = isElsewhere ? [] : this.tabsOf(agent, here);

    // The row below takes the mark, so the keys can go on from there.
    const order = visibleOrder(here, this.collapsed, this.order(state));
    const next = order.length > 1 ? stepId(order, agent.sessionId, 1) : undefined;
    setOverride(agent.sessionId, { archivedAt: Date.now() });
    if (this.markedId === agent.sessionId) this.markedId = next;
    this.push();
    try {
      if (toClose.length) await vscode.window.tabGroups.close(toClose);
    } catch (e: any) {
      log(`archive ${agent.sessionId}: closing the tab failed: ${e?.message ?? e}`);
    }
    log(`archived ${agent.sessionId} "${agent.name}", closed ${toClose.length} tab(s)`);

    const note = isElsewhere ? " It still runs in another VS Code window." : "";
    const choice = await vscode.window.showInformationMessage(`Archived "${agent.name}".${note}`, "Undo");
    if (choice !== "Undo") return;
    setOverride(agent.sessionId, { archivedAt: undefined });
    this.push();
    log(`unarchived ${agent.sessionId}`);
    if (!isElsewhere) await this.open(agent.sessionId);
  }

  /**
   * Closes every agent that does nothing and has no star: its tab in this window is closed and its row leaves the list.
   * With a project, only the agents of that project. Nothing is deleted, and Undo puts the rows back.
   */
  async closeIdle(project?: string): Promise<void> {
    const state = this.shownState();
    if (!state) return;
    const pool = project ? state.agents.filter((a) => a.project === project) : state.agents;
    const closing = idleToClose(pool);
    const where = project ? ` in ${project}` : "";
    if (!closing.length) {
      void vscode.window.showInformationMessage(`Dev Env: no idle agent without a star${where}.`);
      return;
    }
    const gone = new Set(closing.map((a) => a.sessionId));
    const here = agentsOfWindow(state.agents, folders());
    // A tab carries only a title. It is closed when it can belong to a closed agent of this window and to no agent that stays.
    const mine = closing.filter((a) => here.includes(a));
    const staying = here.filter((a) => !gone.has(a.sessionId));
    const tabs = vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .filter((t) => t.input instanceof vscode.TabInputWebview && t.input.viewType.includes("claudeVSCodePanel"))
      .filter((t) => mine.some((a) => matchesTab(a, t.label)) && !staying.some((a) => matchesTab(a, t.label)));

    const at = Date.now();
    for (const a of closing) setOverride(a.sessionId, { archivedAt: at });
    if (this.markedId && gone.has(this.markedId)) this.markedId = undefined;
    this.push();
    try {
      if (tabs.length) await vscode.window.tabGroups.close(tabs);
    } catch (e: any) {
      log(`close idle: closing the tabs failed: ${e?.message ?? e}`);
    }
    log(`closed ${closing.length} idle agent(s)${where}, ${tabs.length} tab(s): ${closing.map((a) => a.sessionId.slice(0, 8)).join(" ")}`);

    const n = closing.length;
    const choice = await vscode.window.showInformationMessage(`Dev Env: closed ${n} idle agent${n === 1 ? "" : "s"}${where}.`, "Undo");
    if (choice !== "Undo") return;
    for (const a of closing) setOverride(a.sessionId, { archivedAt: undefined });
    this.push();
    log(`close idle undone: ${n} agent(s) back on the list`);
  }

  private onMessage(m: FromPanel): void {
    switch (m.type) {
      case "ready":
        this.push(true);
        return;
      case "collapsed":
        this.collapsed = new Set(m.projects);
        void this.context.workspaceState.update("collapsed", m.projects);
        return;
      case "select":
        void this.open(m.sessionId);
        return;
      case "rename":
        setOverride(m.sessionId, { name: m.name.trim() || undefined });
        break;
      case "project":
        log(`project of ${m.sessionId} -> "${m.project}"${m.isNew ? " (new)" : ""}`);
        if (m.isNew) addProject(m.project);
        setOverride(m.sessionId, { project: m.project || undefined });
        break;
      case "remote":
        void this.remote(m.sessionId);
        return;
      case "archive":
        void this.archive(m.sessionId);
        return;
      case "closeIdle":
        void this.closeIdle(m.project);
        return;
      case "transcript":
        this.showTranscript(m.sessionId);
        return;
      case "priority":
        setOverride(m.sessionId, { priority: m.priority || undefined });
        break;
      case "openUrl":
        void vscode.env.openExternal(vscode.Uri.parse(m.url));
        return;
      case "openFile":
        if (m.external) void vscode.env.openExternal(vscode.Uri.file(m.path));
        else void vscode.window.showTextDocument(vscode.Uri.file(m.path), { preview: true });
        return;
    }
    this.push();
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const provider = new AgentsView(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("devEnv.agents", provider, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand("devEnv.open", () => vscode.commands.executeCommand("devEnv.agents.focus")),
    vscode.commands.registerCommand("devEnv.nextAgent", () => provider.jump(1)),
    vscode.commands.registerCommand("devEnv.previousAgent", () => provider.jump(-1)),
    vscode.commands.registerCommand("devEnv.archiveAgent", () => provider.archive()),
    vscode.commands.registerCommand("devEnv.closeIdleAgents", () => provider.closeIdle()),
    vscode.commands.registerCommand("devEnv.newAgent", () => provider.newSession()),
    vscode.commands.registerCommand("devEnv.remoteControlAll", () => provider.toggleRemoteAll()),
    vscode.commands.registerCommand("devEnv.showTranscript", () => provider.showTranscript()),
    provider.transcripts,
    // vscode://mishmish.dev-env/transcript?session=<id>: another program (the Story book page of a project) opens a transcript.
    vscode.window.registerUriHandler({
      handleUri(uri: vscode.Uri) {
        const session = new URLSearchParams(uri.query).get("session") ?? "";
        log(`link ${uri.path} ${session}`);
        if (uri.path === "/transcript" && /^[0-9a-f-]{8,64}$/i.test(session)) provider.showTranscript(session);
        // vscode://mishmish.dev-env/close-idle?project=<name>: the same as the button, for a script or another agent.
        if (uri.path === "/close-idle") void provider.closeIdle(new URLSearchParams(uri.query).get("project") || undefined);
      },
    }),
    vscode.window.tabGroups.onDidChangeTabs(() => provider.tabChanged()),
    vscode.window.tabGroups.onDidChangeTabGroups(() => provider.tabChanged()),
  );

  const servers = new ServerManager(context);
  context.subscriptions.push(
    servers,
    vscode.window.registerWebviewViewProvider("devEnv.servers", new ServersView(context, servers), { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand("devEnv.servers.startAll", () => servers.startAll()),
    vscode.commands.registerCommand("devEnv.servers.stopAll", () => servers.stopAll()),
    vscode.commands.registerCommand("devEnv.servers.openConfig", () => servers.openConfig()),
    vscode.commands.registerCommand("devEnv.servers.reload", () => servers.reload()),
  );
  if (vscode.workspace.getConfiguration("devEnv").get<boolean>("startServersOnStartup") ?? true) void servers.startup();

  fs.mkdirSync(DATA_DIR, { recursive: true });
  let watcher: fs.FSWatcher | undefined;
  try {
    watcher = fs.watch(DATA_DIR, (_event, file) => {
      if (!file || STATE_FILE.endsWith(String(file))) provider.push();
    });
  } catch {
    /* the timer below is enough */
  }
  // The timer also covers what the file watcher misses, and turns the panel to "not running" when the file gets old.
  const timer = setInterval(() => provider.push(), 2000);
  context.subscriptions.push({ dispose: () => (clearInterval(timer), watcher?.close()) });
}

export function deactivate(): void {}
