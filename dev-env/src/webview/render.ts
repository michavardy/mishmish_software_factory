// State -> HTML of the Agents table. Pure, so tests and the preview page use it without VS Code.
import { idleToClose } from "../../../shared/overrides";
import type { AgentInfo, AgentStatus, State } from "../../../shared/types";

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const STATUS_LABEL: Record<AgentStatus, string> = {
  working: "Working",
  background: "Waiting for a job",
  broken: "Broken",
  "needs-user": "Needs you",
  done: "Done",
  idle: "Idle",
};
const STATUS_ORDER: Record<AgentStatus, number> = { "needs-user": 0, broken: 1, working: 2, background: 3, done: 4, idle: 5 };

const COLUMNS = ["", "", "Name", "Branch", "Web app", "GitHub", "Process", "Logs", "Output"];

/** The GitHub mark. */
const GITHUB_ICON = `<svg class="gh" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path fill="currentColor" d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.42 7.42 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg>`;

/** A luggage-tag outline: the button that opens the project menu. */
const TAG_ICON = `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" d="M1.7 8.6V2.9c0-.7.5-1.2 1.2-1.2h5.7c.3 0 .6.1.8.3l5 5c.5.5.5 1.2 0 1.7l-5.7 5.7c-.5.5-1.2.5-1.7 0l-5-5c-.2-.2-.3-.5-.3-.8z"/><circle cx="5" cy="5" r="1.1" fill="currentColor"/></svg>`;

/** A waste bin: the button that archives the session. */
const TRASH_ICON = `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" d="M2.5 4.2h11M6.2 4.2V2.6h3.6v1.6M3.9 4.2l.6 9c0 .5.4.9.9.9h5.2c.5 0 .9-.4.9-.9l.6-9M6.7 6.8v4.6M9.3 6.8v4.6"/></svg>`;

/** A phone: the button that puts the session under Remote Control. */
const PHONE_ICON = `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="4.2" y="1.6" width="7.6" height="12.8" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M7 12.2h2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>`;

function link(label: string, attrs: string, title = ""): string {
  return `<a href="#" ${attrs}${title ? ` title="${esc(title)}"` : ""}>${esc(label)}</a>`;
}

function row(a: AgentInfo, isCurrent: boolean, remoteAll: boolean): string {
  const status = `<span class="status ${a.status}" title="${esc(STATUS_LABEL[a.status] + (a.statusDetail ? ": " + a.statusDetail : ""))}"></span>`;
  const star = `<button class="star${a.priority ? " on" : ""}" data-act="star" title="${a.priority ? "High priority. Click to remove." : "Click to mark as high priority"}">${a.priority ? "★" : "☆"}</button>`;
  const name = `<span class="name${a.nameIsUser ? " user" : ""}" data-act="name" title="${esc(a.nameIsUser ? `Your name. Automatic name: ${a.autoName}` : "Double-click to rename")}">${esc(a.name)}</span>`;

  let branch = `<button class="tag-btn${a.projectIsUser ? " user" : ""}" data-act="project" title="${esc(`Project: ${a.project}${a.projectIsUser ? " (set by you)" : ""}. Click to change.`)}" aria-label="Change project">${TAG_ICON}</button>`;
  const phoneTitle = remoteAll
    ? "Remote Control is on for all sessions, so this one can be continued from your phone. Click to turn it on by hand if it does not show there."
    : "Continue on your phone: opens the session and copies /remote-control. Paste it in the prompt and press Enter.";
  branch += `<button class="tag-btn phone-btn${remoteAll ? " user" : ""}" data-act="remote" title="${esc(phoneTitle)}" aria-label="Remote Control">${PHONE_ICON}</button>`;
  branch += `<button class="tag-btn trash-btn" data-act="archive" title="Archive: close this session's tab and take it off this list. Ctrl+B then Delete does the same for the marked row." aria-label="Archive session">${TRASH_ICON}</button>`;
  if (a.git?.branch) {
    branch += ` <span class="branch" title="${esc(a.git.branch)}">${esc(a.git.branch)}</span>`;
    if (a.git.worktree) branch += ` <span class="tag" title="Linked worktree">worktree ${esc(a.git.worktree)}</span>`;
  }
  const web = a.urls.map((u) => link(u.replace("http://", ""), `data-url="${esc(u)}"`, u)).join(" ");
  const gh: string[] = [];
  if (a.git?.repoUrl) {
    const attrs = `data-url="${esc(a.git.repoUrl)}" title="${esc(a.git.repoUrl)}"`;
    gh.push(a.git.isGithub ? `<a href="#" class="icon-link" aria-label="Open the repository on GitHub" ${attrs}>${GITHUB_ICON}</a>` : link("remote", attrs));
  }
  if (a.git?.prUrl) gh.push(link(`PR #${a.git.prNumber ?? ""}`, `data-url="${esc(a.git.prUrl)}"`, a.git.prUrl));
  const procs = a.processes.map((p) => `<div class="proc" title="${esc(p.command)}"><span class="pid">${p.pid}</span> ${esc(p.summary)}</div>`).join("");
  const logs = a.processes
    .filter((p) => p.logPath)
    .map((p) => `<div>${link(a.processes.length > 1 ? `log ${p.pid}` : "log", `data-file="${esc(p.logPath)}"`, p.logPath)}</div>`)
    .join("");
  const transcript = `<div>${link("transcript", `data-act="transcript"`, "Open the whole conversation of this agent in a tab: its thoughts, every tool call and every result in full. Ctrl+B then T does the same for the marked row.")}</div>`;
  const files = a.outputSummaryPath ? link(`${a.outputs.length} file${a.outputs.length === 1 ? "" : "s"}`, `data-file="${esc(a.outputSummaryPath)}" data-external="1"`, "Open a page with the images and HTML this session produced") : "";
  const output = transcript + (files ? `<div>${files}</div>` : "");

  const cells = [status, star, name, branch, web, gh.join(" "), procs, logs, output];
  return `<tr class="agent${a.live ? "" : " closed"}${isCurrent ? " selected" : ""}"${isCurrent ? ' aria-selected="true"' : ""} draggable="true" data-id="${esc(a.sessionId)}">${cells.map((c, i) => `<td class="c${i}">${c}</td>`).join("")}</tr>`;
}

export function groupAgents(agents: AgentInfo[]): [string, AgentInfo[]][] {
  const groups = new Map<string, AgentInfo[]>();
  for (const a of agents) {
    if (!groups.has(a.project)) groups.set(a.project, []);
    groups.get(a.project)!.push(a);
  }
  for (const list of groups.values()) {
    list.sort((a, b) => Number(b.priority) - Number(a.priority) || STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || b.lastEventAt - a.lastEventAt);
  }
  // A project with a high-priority agent comes first, then the project that was active last.
  const rank = (l: AgentInfo[]) => [l.some((a) => a.priority) ? 1 : 0, Math.max(...l.map((a) => a.lastEventAt))];
  return [...groups.entries()].sort((x, y) => {
    const [px, tx] = rank(x[1]);
    const [py, ty] = rank(y[1]);
    return py - px || ty - tx;
  });
}

/** The button on a project heading that closes the idle agents of that project only. */
function groupClose(project: string, list: AgentInfo[]): string {
  const n = idleToClose(list).length;
  if (!n) return "";
  return `<button class="group-btn" data-act="close-idle" data-project="${esc(project)}" title="${esc(`Close the ${n} idle agent${n === 1 ? "" : "s"} of ${project} that ${n === 1 ? "has" : "have"} no star`)}">close ${n} idle</button>`;
}

export function renderPanel(state: State | undefined, isStale: boolean, collapsed: ReadonlySet<string>, currentId?: string, remoteAll = false): string {
  let html = "";
  if (isStale) {
    html += `<div class="hint">Session UX is not running, so this list is not being updated. Install or enable the <b>Session UX</b> extension, then reload the window.</div>`;
  }
  const agents = state?.agents ?? [];
  if (!agents.length) return html + (isStale ? "" : `<div class="empty">No Claude Code sessions yet. Start one and it shows up here.</div>`);

  const idle = idleToClose(agents).length;
  html += `<div class="toolbar"><button class="bar-btn" data-act="close-idle"${idle ? "" : " disabled"} title="Close every agent that is doing nothing (idle or just finished) and has no star: its tab is closed and its row leaves this list. Starred, working, waiting and broken agents stay.">Close idle agents${idle ? ` <span class="count">${idle}</span>` : ""}</button></div>`;
  html += `<table class="agents"><thead><tr>${COLUMNS.map((c) => `<th>${c}</th>`).join("")}</tr></thead>`;
  for (const [project, list] of groupAgents(agents)) {
    const isClosed = collapsed.has(project);
    html += `<tbody class="group${isClosed ? " collapsed" : ""}" data-project="${esc(project)}">`;
    html += `<tr class="group-row" data-act="fold"><td colspan="${COLUMNS.length}"><span class="twisty">${isClosed ? "▸" : "▾"}</span> ${esc(project)} <span class="count">${list.length}</span>${groupClose(project, list)}</td></tr>`;
    if (!isClosed) html += list.map((a) => row(a, a.sessionId === currentId, remoteAll)).join("");
    html += `</tbody>`;
  }
  return html + `</table>`;
}

/** Session ids in the order the table shows them, without the rows of folded projects. */
export function visibleOrder(agents: AgentInfo[], collapsed: ReadonlySet<string>): string[] {
  return groupAgents(agents.slice())
    .filter(([project]) => !collapsed.has(project))
    .flatMap(([, list]) => list.map((a) => a.sessionId));
}

/** The project menu: a box to find or add a project, then the list. */
export function renderMenu(a: AgentInfo, projects: string[], filter: string): string {
  const f = filter.trim().toLowerCase();
  const shown = projects.filter((p) => !f || p.toLowerCase().includes(f));
  const exact = projects.some((p) => p.toLowerCase() === f);
  let items = "";
  if (a.projectIsUser && !f) items += `<li data-project="" class="auto">Automatic: ${esc(a.autoProject)}</li>`;
  if (f && !exact) items += `<li data-project="${esc(filter.trim())}" data-new="1" class="new">+ New project “${esc(filter.trim())}”</li>`;
  items += shown.map((p) => `<li data-project="${esc(p)}"${p === a.project ? ' class="current"' : ""}>${esc(p)}</li>`).join("");
  return items;
}
