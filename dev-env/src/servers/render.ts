// Server list -> HTML of the Servers section. Pure.
import type { ServerRow, ServerStatus } from "./config";

function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const LABEL: Record<ServerStatus, string> = { stopped: "Stopped", starting: "Starting", running: "Running", crashed: "Crashed", external: "Running outside this window" };
/** The Agents table already has these dots; the same classes are reused. */
const DOT: Record<ServerStatus, string> = { stopped: "idle", starting: "working", running: "done", crashed: "broken", external: "external" };

export interface ServersModel {
  configPath: string;
  /** False when config.yaml does not exist yet. */
  hasConfig: boolean;
  errors: string[];
  rows: ServerRow[];
}

function button(act: string, label: string, title: string, disabled = false): string {
  return `<button class="act" data-act="${act}" title="${esc(title)}"${disabled ? " disabled" : ""}>${label}</button>`;
}

export function renderServers(m: ServersModel): string {
  let html = "";
  if (!m.hasConfig) {
    return `<div class="empty">No server list yet. It is read from <code>${esc(m.configPath)}</code>.<br><button class="primary" data-act="openConfig">Create config.yaml from the example</button></div>`;
  }
  for (const e of m.errors) html += `<div class="hint">${esc(e)}</div>`;
  if (!m.rows.length) return html + `<div class="empty">The server list is empty. <a href="#" data-act="openConfig">Edit config.yaml</a></div>`;

  html += `<table class="agents servers"><thead><tr><th></th><th>Server</th><th>Port</th><th>Link</th><th>Actions</th></tr></thead><tbody>`;
  for (const r of m.rows) {
    const live = r.status === "running" || r.status === "starting";
    const status = `<span class="status ${DOT[r.status]}" title="${esc(`${LABEL[r.status]}. ${r.detail ?? ""}`)}"></span>`;
    const name = `<span class="srv-name" title="${esc(`${r.command}${r.cwd ? `\nin ${r.cwd}` : ""}`)}">${esc(r.name)}</span>${r.autostart ? ` <span class="tag" title="Starts when VS Code starts">auto</span>` : ""}`;
    const port = r.port ? `<span class="pid">${r.port}</span>` : "";
    const up = r.status === "running" || r.status === "external";
    const link = r.url ? `<a href="#" data-url="${esc(r.url)}" class="${up ? "" : "off"}" title="${esc(r.url)}${up ? "" : " (not answering yet)"}">${esc(r.url.replace(/^https?:\/\//, ""))}</a>` : "";
    const actions = [
      live ? button("stop", "■", "Stop") : button("start", "▶", r.status === "external" ? "Already running outside this window" : "Start", r.status === "external"),
      button("restart", "↻", "Restart", r.status === "external"),
      button("logs", "logs", r.hasTerminal ? "Show the terminal of this server" : "No terminal in this window. Start the server here to see its logs.", !r.hasTerminal),
    ].join("");
    html += `<tr class="server ${r.status}" data-name="${esc(r.name)}"><td class="c0">${status}</td><td>${name}</td><td>${port}</td><td>${link}</td><td class="acts">${actions}</td></tr>`;
  }
  return html + `</tbody></table>`;
}
