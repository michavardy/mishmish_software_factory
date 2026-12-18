// Dev Env: the side panel. It shows what Session UX wrote and saves what the user changes.
import * as fs from "fs";
import * as vscode from "vscode";
import { addProject, DATA_DIR, readState, setOverride, STATE_FILE } from "../../shared/store";
import { State } from "../../shared/types";

/** Messages the panel sends. */
type FromPanel =
  | { type: "ready" }
  | { type: "rename"; sessionId: string; name: string }
  | { type: "project"; sessionId: string; project: string; isNew?: boolean }
  | { type: "priority"; sessionId: string; priority: boolean }
  | { type: "openUrl"; url: string }
  | { type: "openFile"; path: string; external?: boolean };

class AgentsView implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;
  private lastSent = "";

  constructor(private context: vscode.ExtensionContext) {}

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

  /** Sends the state to the panel when it changed. */
  push(force = false): void {
    if (!this.view?.visible) return;
    const state: State | undefined = readState();
    const now = Date.now();
    // Session UX rewrites the file every few seconds. An old file means it is not running.
    const isStale = !state || now - state.updatedAt > 20_000;
    const body = JSON.stringify([state?.agents, state?.projects, isStale]);
    if (!force && body === this.lastSent) return;
    this.lastSent = body;
    void this.view.webview.postMessage({ type: "state", state, isStale });
  }

  private onMessage(m: FromPanel): void {
    switch (m.type) {
      case "ready":
        this.push(true);
        return;
      case "rename":
        setOverride(m.sessionId, { name: m.name.trim() || undefined });
        break;
      case "project":
        if (m.isNew) addProject(m.project);
        setOverride(m.sessionId, { project: m.project || undefined });
        break;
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
    // Session UX picks the change up on its next scan, at most two seconds away.
    setTimeout(() => this.push(), 400);
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const provider = new AgentsView(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider("devEnv.agents", provider, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand("devEnv.open", () => vscode.commands.executeCommand("devEnv.agents.focus")),
  );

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
