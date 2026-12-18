// Server manager: starts the servers of config.yaml in VS Code terminals, watches them, and feeds the Servers section.
import * as fs from "fs";
import * as net from "net";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { parseConfig, ServerDef, ServerRow, statusOf } from "./config";
import type { ServersModel } from "./render";

const HOME_DIR = path.join(os.homedir(), ".dev-env");
/** One file per running server, naming the VS Code window that runs it, so two windows do not start the same server. */
const RUN_DIR = path.join(HOME_DIR, "run");
const TERMINAL_PREFIX = "server: ";
const POLL_MS = 2500;

export function configPath(): string {
  const set = vscode.workspace.getConfiguration("devEnv").get<string>("serversConfig");
  if (!set) return path.join(HOME_DIR, "config.yaml");
  return set.startsWith("~") ? path.join(os.homedir(), set.slice(1)) : set;
}

interface Running {
  terminal: vscode.Terminal;
  /** True once the command has finished while its terminal is still open. */
  ended: boolean;
  exitCode?: number;
}

function portAnswers(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host });
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(500, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** Servers listen on IPv4, IPv6 or both, so both are tried. */
async function isPortOpen(port: number): Promise<boolean> {
  const [v4, v6] = await Promise.all([portAnswers(port, "127.0.0.1"), portAnswers(port, "::1")]);
  return v4 || v6;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e?.code === "EPERM";
  }
}

function lockFile(name: string): string {
  return path.join(RUN_DIR, name.replace(/[^\w.-]+/g, "_") + ".json");
}

/** The pid of another VS Code window that runs this server, if there is one. */
function otherOwner(name: string): number | undefined {
  try {
    const pid = JSON.parse(fs.readFileSync(lockFile(name), "utf8")).pid;
    return typeof pid === "number" && pid !== process.pid && pidAlive(pid) ? pid : undefined;
  } catch {
    return undefined;
  }
}

export class ServerManager implements vscode.Disposable {
  private defs: ServerDef[] = [];
  private errors: string[] = [];
  private hasConfig = false;
  private running = new Map<string, Running>();
  private portOpen = new Map<string, boolean>();
  private disposables: vscode.Disposable[] = [];
  private watcher: fs.FSWatcher | undefined;
  private timer: ReturnType<typeof setInterval>;
  private onChange: () => void = () => {};

  constructor(private context: vscode.ExtensionContext) {
    this.loadConfig();
    this.watchConfig();
    this.disposables.push(
      vscode.window.onDidCloseTerminal((t) => {
        for (const [name, r] of this.running) {
          if (r.terminal !== t) continue;
          // A terminal that closes takes its logs with it, so the entry goes too. A failure is kept as "crashed".
          const code = t.exitStatus?.code;
          if (code !== undefined && code !== 0 && !r.ended) this.running.set(name, { ...r, ended: true, exitCode: code });
          else this.running.delete(name);
          this.released(name);
        }
        this.changed();
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (!e.affectsConfiguration("devEnv.serversConfig")) return;
        this.loadConfig();
        this.watchConfig();
        this.changed();
      }),
    );
    // Shell integration tells when the command of a terminal ends, and with which exit code (VS Code 1.93 and later).
    const onEnd = (vscode.window as any).onDidEndTerminalShellExecution as vscode.Event<any> | undefined;
    if (onEnd) {
      this.disposables.push(
        onEnd((e: any) => {
          for (const [name, r] of this.running) {
            if (r.terminal !== e.terminal || r.ended) continue;
            r.ended = true;
            r.exitCode = typeof e.exitCode === "number" ? e.exitCode : undefined;
            this.released(name);
          }
          this.changed();
        }),
      );
    }
    this.timer = setInterval(() => void this.poll(), POLL_MS);
    void this.poll();
  }

  /** Calls `fn` whenever what the Servers section shows may have changed. */
  setListener(fn: () => void): void {
    this.onChange = fn;
  }

  private changed(): void {
    this.onChange();
  }

  private loadConfig(): void {
    const file = configPath();
    try {
      const parsed = parseConfig(fs.readFileSync(file, "utf8"));
      this.defs = parsed.servers;
      this.errors = parsed.errors;
      this.hasConfig = true;
    } catch {
      this.defs = [];
      this.errors = [];
      this.hasConfig = false;
    }
  }

  private watchConfig(): void {
    this.watcher?.close();
    this.watcher = undefined;
    const file = configPath();
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      // The folder is watched, not the file: editors replace the file when they save, which ends a watch on it.
      this.watcher = fs.watch(path.dirname(file), (_e, changed) => {
        if (changed && String(changed) !== path.basename(file)) return;
        this.loadConfig();
        this.changed();
      });
    } catch {
      /* the config is still read when the window starts and when a command runs */
    }
  }

  private async poll(): Promise<void> {
    let changed = false;
    await Promise.all(
      this.defs.map(async (d) => {
        if (!d.port) return;
        const open = await isPortOpen(d.port);
        if (this.portOpen.get(d.name) !== open) {
          this.portOpen.set(d.name, open);
          changed = true;
        }
      }),
    );
    if (changed) this.changed();
  }

  private def(name: string): ServerDef | undefined {
    return this.defs.find((d) => d.name === name);
  }

  private remember(): void {
    const names = [...this.running].filter(([, r]) => !r.ended).map(([n]) => n);
    void this.context.workspaceState.update("serversRunning", names);
  }

  private released(name: string): void {
    try {
      const file = lockFile(name);
      if (JSON.parse(fs.readFileSync(file, "utf8")).pid === process.pid) fs.rmSync(file, { force: true });
    } catch {
      /* no lock to release */
    }
    this.remember();
  }

  model(): ServersModel {
    const rows: ServerRow[] = this.defs.map((d) => {
      const r = this.running.get(d.name);
      const { status, detail } = statusOf(r ? (r.ended ? "ended" : "alive") : "none", r?.exitCode, !!d.port, this.portOpen.get(d.name) ?? false);
      return { ...d, status, detail, hasTerminal: !!r };
    });
    return { configPath: configPath(), hasConfig: this.hasConfig, errors: this.errors, rows };
  }

  /** Starts one server in its own terminal. `quiet` is for starting at startup, where a server that runs already is no news. */
  async start(name: string, quiet = false): Promise<void> {
    const d = this.def(name);
    if (!d) return;
    const now = this.running.get(name);
    if (now && !now.ended) return;
    const owner = otherOwner(name);
    const portBusy = d.port ? await isPortOpen(d.port) : false;
    if (owner || portBusy) {
      if (!quiet) {
        void vscode.window.showInformationMessage(
          owner ? `Dev Env: "${name}" already runs in another VS Code window.` : `Dev Env: port ${d.port} already answers, so "${name}" was not started a second time.`,
        );
      }
      return;
    }
    if (d.cwd && !fs.existsSync(d.cwd)) {
      void vscode.window.showWarningMessage(`Dev Env: the folder of "${name}" does not exist: ${d.cwd}`);
      return;
    }
    now?.terminal.dispose();
    // isTransient: VS Code does not bring the terminal back after a reload, so a server is never shown without its process.
    const terminal = vscode.window.createTerminal({
      name: TERMINAL_PREFIX + name,
      cwd: d.cwd,
      env: d.env,
      isTransient: true,
      iconPath: new vscode.ThemeIcon("server-process"),
    });
    this.running.set(name, { terminal, ended: false });
    try {
      fs.mkdirSync(RUN_DIR, { recursive: true });
      fs.writeFileSync(lockFile(name), JSON.stringify({ pid: process.pid, at: Date.now() }));
    } catch {
      /* without the lock another window may start the same server; the port check still guards servers with a port */
    }
    this.remember();
    this.changed();
    await this.run(terminal, d.command);
  }

  /** Types the command into the terminal. With shell integration VS Code reports when it ends; without, the text is sent as is. */
  private run(terminal: vscode.Terminal, command: string): Promise<void> {
    return new Promise((resolve) => {
      let sent = false;
      const send = () => {
        if (sent) return;
        sent = true;
        listener?.dispose();
        clearTimeout(fallback);
        const integration = (terminal as any).shellIntegration;
        if (integration?.executeCommand) integration.executeCommand(command);
        else terminal.sendText(command, true);
        resolve();
      };
      const onIntegration = (vscode.window as any).onDidChangeTerminalShellIntegration as vscode.Event<any> | undefined;
      const listener = onIntegration?.((e: any) => e.terminal === terminal && send());
      // Shell integration takes a moment to load, and some shells have none.
      const fallback = setTimeout(send, 3000);
      if ((terminal as any).shellIntegration) send();
    });
  }

  stop(name: string): void {
    const r = this.running.get(name);
    if (!r) return;
    this.running.delete(name);
    // Closing the terminal ends the shell and what it started.
    r.terminal.dispose();
    this.released(name);
    this.changed();
  }

  async restart(name: string): Promise<void> {
    const d = this.def(name);
    this.stop(name);
    // The old process needs a moment to let go of the port.
    for (let i = 0; d?.port && i < 20 && (await isPortOpen(d.port)); i++) await new Promise((r) => setTimeout(r, 250));
    await this.start(name);
  }

  showLogs(name: string): void {
    this.running.get(name)?.terminal.show(false);
  }

  async startAll(): Promise<void> {
    for (const d of this.defs) await this.start(d.name, true);
  }

  stopAll(): void {
    for (const name of [...this.running.keys()]) this.stop(name);
  }

  /** At startup: the servers marked autostart, and those that ran in this window before it was reloaded. */
  async startup(): Promise<void> {
    const before = new Set(this.context.workspaceState.get<string[]>("serversRunning") ?? []);
    for (const d of this.defs) if (d.autostart || before.has(d.name)) await this.start(d.name, true);
  }

  /** Opens config.yaml, creating it from the example that ships with the extension when it does not exist. */
  async openConfig(): Promise<void> {
    const file = configPath();
    if (!fs.existsSync(file)) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.copyFileSync(path.join(this.context.extensionPath, "example.config.yaml"), file);
      this.loadConfig();
      this.changed();
    }
    await vscode.window.showTextDocument(vscode.Uri.file(file));
  }

  reload(): void {
    this.loadConfig();
    this.changed();
    void this.poll();
  }

  dispose(): void {
    clearInterval(this.timer);
    this.watcher?.close();
    for (const name of [...this.running.keys()]) this.released(name);
    for (const d of this.disposables) d.dispose();
  }
}

/** Messages the Servers section sends. */
type FromPanel = { type: "ready" | "openConfig" | "startAll" | "stopAll" } | { type: "start" | "stop" | "restart" | "logs"; name: string } | { type: "openUrl"; url: string };

export class ServersView implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined;

  constructor(
    private context: vscode.ExtensionContext,
    private manager: ServerManager,
  ) {
    manager.setListener(() => this.push());
  }

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view;
    const media = vscode.Uri.joinPath(this.context.extensionUri, "media");
    const dist = vscode.Uri.joinPath(this.context.extensionUri, "dist");
    view.webview.options = { enableScripts: true, localResourceRoots: [media, dist] };
    const css = view.webview.asWebviewUri(vscode.Uri.joinPath(media, "panel.css"));
    const js = view.webview.asWebviewUri(vscode.Uri.joinPath(dist, "servers.js"));
    const csp = `default-src 'none'; style-src ${view.webview.cspSource}; script-src ${view.webview.cspSource};`;
    view.webview.html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${css}"></head>
<body><div id="root"></div><script src="${js}"></script></body></html>`;
    view.webview.onDidReceiveMessage((m: FromPanel) => this.onMessage(m));
    view.onDidChangeVisibility(() => view.visible && this.push());
    view.onDidDispose(() => (this.view = undefined));
  }

  push(): void {
    if (this.view?.visible) void this.view.webview.postMessage({ type: "servers", model: this.manager.model() });
  }

  private onMessage(m: FromPanel): void {
    switch (m.type) {
      case "ready":
        return this.push();
      case "openConfig":
        return void this.manager.openConfig();
      case "startAll":
        return void this.manager.startAll();
      case "stopAll":
        return this.manager.stopAll();
      case "start":
        return void this.manager.start(m.name);
      case "stop":
        return this.manager.stop(m.name);
      case "restart":
        return void this.manager.restart(m.name);
      case "logs":
        return this.manager.showLogs(m.name);
      case "openUrl":
        return void vscode.env.openExternal(vscode.Uri.parse(m.url));
    }
  }
}
