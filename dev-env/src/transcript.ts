// The transcript tab: the whole conversation of one session, thoughts and full tool results included.
// It follows the transcript file, so the tab of an agent that is working fills in while you watch.
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { Conversation, entryHtml } from "../../shared/conversation";
import { CLAUDE_DIR } from "../../shared/store";

const PROJECTS_DIR = path.join(CLAUDE_DIR, "projects");
const SESSION_ID = /^[0-9a-f-]{8,64}$/i;

/** Where Claude Code keeps the transcript of a session, or undefined when there is none. */
export function findTranscript(sessionId: string, projectsDir = PROJECTS_DIR): string | undefined {
  if (!SESSION_ID.test(sessionId)) return undefined;
  let dirs: string[];
  try {
    dirs = fs.readdirSync(projectsDir);
  } catch {
    return undefined;
  }
  for (const d of dirs) {
    const file = path.join(projectsDir, d, `${sessionId}.jsonl`);
    if (fs.existsSync(file)) return file;
  }
  return undefined;
}

interface Open {
  panel: vscode.WebviewPanel;
  file: string;
  offset: number;
  partial: string;
  talk: Conversation;
  count: number;
  ready: boolean;
}

const PAGE_CSS = `
body{font:13px var(--vscode-font-family);color:var(--vscode-foreground);margin:0;padding:0 16px 60px}
header{position:sticky;top:0;z-index:2;background:var(--vscode-editor-background);padding:10px 0 8px;border-bottom:1px solid var(--vscode-panel-border);display:flex;gap:10px;align-items:center;flex-wrap:wrap}
header h1{font-size:14px;font-weight:600;margin:0}
header .grow{flex:1}
header label{font-size:12px;opacity:.85;display:flex;gap:4px;align-items:center}
header button{font:inherit;font-size:12px;color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground);border:0;border-radius:3px;padding:3px 8px;cursor:pointer}
#count{font-size:12px;opacity:.7}
.e{margin:10px 0;border-left:3px solid transparent;padding-left:10px}
.e .head{font-size:11.5px;opacity:.75;display:flex;gap:8px;align-items:baseline;cursor:default}
details.e>summary{cursor:pointer;list-style-position:outside}
.e .at{font-family:var(--vscode-editor-font-family);opacity:.7}
.e .size,.e .tag{opacity:.6}
.e pre{margin:4px 0 0;white-space:pre-wrap;overflow-wrap:anywhere;font-family:var(--vscode-font-family);font-size:13px;line-height:1.45}
.e.tool pre,.e.result pre,.e.error pre{font-family:var(--vscode-editor-font-family);font-size:12px;background:var(--vscode-textCodeBlock-background);padding:8px;border-radius:4px;max-height:70vh;overflow:auto}
.e.prompt{border-color:var(--vscode-charts-blue)}
.e.prompt pre{font-weight:500}
.e.thought{border-color:var(--vscode-charts-purple)}
.e.thought pre{font-style:italic;opacity:.9}
.e.reply{border-color:var(--vscode-charts-green)}
.e.tool{border-color:var(--vscode-charts-yellow)}
.e.tool .what{font-family:var(--vscode-editor-font-family)}
.e.result{border-color:var(--vscode-panel-border)}
.e.error{border-color:var(--vscode-charts-red)}
.e.error .what{color:var(--vscode-errorForeground)}
.e.empty{opacity:.55}
.e.side{margin-left:22px}
body.no-thought .e.thought,body.no-tool .e.tool,body.no-tool .e.result,body.no-tool .e.error{display:none}
#none{opacity:.7;margin-top:20px}
`;

const PAGE_JS = `
const vscode = acquireVsCodeApi();
const log = document.getElementById("log"), count = document.getElementById("count"), none = document.getElementById("none");
const follow = document.getElementById("follow");
let total = 0;
function atBottom(){ return window.innerHeight + window.scrollY >= document.body.scrollHeight - 80; }
window.addEventListener("message", (ev) => {
  const m = ev.data;
  if (m.type !== "add") return;
  const stick = follow.checked && (total === 0 || atBottom());
  log.insertAdjacentHTML("beforeend", m.html);
  total = m.total;
  count.textContent = total + (total === 1 ? " entry" : " entries");
  none.hidden = total > 0;
  if (stick) window.scrollTo(0, document.body.scrollHeight);
});
for (const [id, cls] of [["thoughts", "no-thought"], ["tools", "no-tool"]])
  document.getElementById(id).addEventListener("change", (e) => document.body.classList.toggle(cls, !e.target.checked));
document.getElementById("open").addEventListener("click", () => { for (const d of log.querySelectorAll("details")) d.open = true; });
document.getElementById("close").addEventListener("click", () => { for (const d of log.querySelectorAll("details")) d.open = false; });
document.getElementById("session").addEventListener("click", () => vscode.postMessage({ type: "session" }));
document.getElementById("file").addEventListener("click", () => vscode.postMessage({ type: "file" }));
vscode.postMessage({ type: "ready" });
`;

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

export class Transcripts implements vscode.Disposable {
  private open = new Map<string, Open>();
  private timer: ReturnType<typeof setInterval> | undefined;

  /** `openSession` brings the Claude Code tab of a session to the front. */
  constructor(private openSession: (sessionId: string) => void) {}

  /** Shows the transcript tab of a session, or brings it to the front when it is open. */
  show(sessionId: string, name?: string): void {
    const existing = this.open.get(sessionId);
    if (existing) {
      existing.panel.reveal();
      return;
    }
    const file = findTranscript(sessionId);
    if (!file) {
      void vscode.window.showInformationMessage("Dev Env: this session has no transcript yet. It is written when the agent starts its first turn.");
      return;
    }
    const title = name || sessionId.slice(0, 8);
    const panel = vscode.window.createWebviewPanel("devEnv.transcript", `Transcript: ${title}`, vscode.ViewColumn.Active, { enableScripts: true, retainContextWhenHidden: true });
    const nonce = crypto.randomBytes(16).toString("hex");
    panel.webview.html = `<!doctype html><html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
<style nonce="${nonce}">${PAGE_CSS}</style></head><body>
<header><h1>${esc(title)}</h1><span id="count"></span><span class="grow"></span>
<label><input type="checkbox" id="thoughts" checked>Thoughts</label>
<label><input type="checkbox" id="tools" checked>Tools and results</label>
<label title="Keep the newest entry in view while the agent works"><input type="checkbox" id="follow" checked>Follow</label>
<button id="open">Unfold all</button><button id="close">Fold all</button>
<button id="session" title="Open this session in a Claude Code tab, to carry it on by hand">Open session</button>
<button id="file" title="Open the raw transcript file">Raw file</button></header>
<div id="none">Nothing in this transcript yet.</div><div id="log"></div>
<script nonce="${nonce}">${PAGE_JS}</script></body></html>`;
    const o: Open = { panel, file, offset: 0, partial: "", talk: new Conversation(), count: 0, ready: false };
    this.open.set(sessionId, o);
    panel.webview.onDidReceiveMessage((m: { type: string }) => {
      if (m.type === "ready") {
        o.ready = true;
        this.read(o);
      } else if (m.type === "session") this.openSession(sessionId);
      else if (m.type === "file") void vscode.window.showTextDocument(vscode.Uri.file(o.file), { preview: true });
    });
    panel.onDidDispose(() => {
      this.open.delete(sessionId);
      if (!this.open.size && this.timer) {
        clearInterval(this.timer);
        this.timer = undefined;
      }
    });
    this.timer ??= setInterval(() => {
      for (const each of this.open.values()) this.read(each);
    }, 1000);
  }

  /** Reads what was added to the file since the last read and sends it to the tab. */
  private read(o: Open): void {
    if (!o.ready) return;
    let size: number;
    try {
      size = fs.statSync(o.file).size;
    } catch {
      return;
    }
    if (size < o.offset) [o.offset, o.partial] = [0, ""]; // the file was written anew
    let html = "";
    // In pieces, so a transcript of many megabytes is never held in memory as one string.
    while (o.offset < size) {
      const length = Math.min(size - o.offset, 4 * 1024 * 1024);
      const buffer = Buffer.alloc(length);
      const fd = fs.openSync(o.file, "r");
      try {
        fs.readSync(fd, buffer, 0, length, o.offset);
      } finally {
        fs.closeSync(fd);
      }
      o.offset += length;
      // A piece can end in the middle of a line, or of a character: only whole lines are read, the rest waits.
      const end = buffer.lastIndexOf(10);
      if (end < 0) {
        o.partial += buffer.toString("latin1");
        continue;
      }
      const lines = Buffer.concat([Buffer.from(o.partial, "latin1"), buffer.subarray(0, end)]).toString("utf8").split("\n");
      o.partial = buffer.subarray(end + 1).toString("latin1");
      for (const line of lines) {
        for (const entry of o.talk.feed(line)) {
          html += entryHtml(entry);
          o.count++;
        }
      }
      if (html.length > 2_000_000) {
        void o.panel.webview.postMessage({ type: "add", html, total: o.count });
        html = "";
      }
    }
    if (html) void o.panel.webview.postMessage({ type: "add", html, total: o.count });
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    for (const o of [...this.open.values()]) o.panel.dispose();
  }
}
