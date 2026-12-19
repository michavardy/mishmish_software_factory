// The Agents table inside the side panel: draws the state and sends the user's changes to the extension.
import type { AgentInfo, PanelOrder, State } from "../../../shared/types";
import { renderMenu, renderPanel } from "./render";

interface VsCodeApi {
  postMessage(m: unknown): void;
  getState(): { collapsed?: string[] } | undefined;
  setState(s: { collapsed: string[] }): void;
}
declare function acquireVsCodeApi(): VsCodeApi;

const vscode = acquireVsCodeApi();
const root = document.getElementById("root")!;
const collapsed = new Set<string>(vscode.getState()?.collapsed ?? []);

let state: State | undefined;
let isStale = false;
let currentId: string | undefined;
let remoteAll = false;
let order: PanelOrder | undefined;
let lastHtml = "";
/** While the user edits a name, picks a project or drags a row, the table is not redrawn under their hands. */
let busy = false;
let dragId: string | undefined;
let menu: HTMLElement | undefined;

/** The element an event happened on. During a drag the target can be a text node, which has no closest(). */
function elementOf(e: Event): Element | null {
  const t = e.target as Node | null;
  return t instanceof Element ? t : (t?.parentElement ?? null);
}

function draw(): void {
  if (busy) return;
  const html = renderPanel(state, isStale, collapsed, currentId, remoteAll, order);
  // Drawing only on change keeps the spinner and the flashing dot from restarting every two seconds.
  if (html === lastHtml) return;
  lastHtml = html;
  root.innerHTML = html;
  root.querySelector("tr.agent.selected")?.scrollIntoView({ block: "nearest" });
}

let pendingSelect: ReturnType<typeof setTimeout> | undefined;

/** Marks the row at once and asks the extension to bring the session to the front. */
function select(sessionId: string, wait: boolean): void {
  clearTimeout(pendingSelect);
  currentId = sessionId;
  draw();
  const send = () => vscode.postMessage({ type: "select", sessionId });
  // A click on the name may be the first half of a double click, which renames. Opening the session then would take the focus away.
  if (wait) pendingSelect = setTimeout(send, 280);
  else send();
}

function agentOf(el: Element): AgentInfo | undefined {
  const id = el.closest<HTMLElement>("tr.agent")?.dataset.id;
  return state?.agents.find((a) => a.sessionId === id);
}

function release(): void {
  busy = false;
  draw();
}

function editName(span: HTMLElement, a: AgentInfo): void {
  busy = true;
  const input = document.createElement("input");
  input.className = "name-input";
  input.value = a.name;
  span.replaceWith(input);
  input.focus();
  input.select();
  let finished = false;
  const finish = (save: boolean) => {
    if (finished) return;
    finished = true;
    const value = input.value.trim();
    if (save && value !== a.name) {
      // An empty name goes back to the automatic one.
      vscode.postMessage({ type: "rename", sessionId: a.sessionId, name: value });
      a.name = value || a.autoName;
      a.nameIsUser = !!value;
    }
    lastHtml = "";
    release();
  };
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") finish(true);
    else if (e.key === "Escape") finish(false);
  });
  input.addEventListener("blur", () => finish(true));
}

function closeMenu(): void {
  menu?.remove();
  menu = undefined;
  release();
}

function setProject(a: AgentInfo, project: string, isNew = false): void {
  if (project === a.project) return;
  vscode.postMessage({ type: "project", sessionId: a.sessionId, project, isNew });
  // Show the change at once; the next state from the extension confirms it.
  a.project = project || a.autoProject;
  a.projectIsUser = !!project;
  if (isNew && state && !state.projects.includes(project)) state.projects.push(project);
  lastHtml = "";
}

function openMenu(button: HTMLElement, a: AgentInfo): void {
  closeMenu();
  busy = true;
  const el = document.createElement("div");
  menu = el;
  el.className = "menu";
  el.innerHTML = `<div class="menu-top"><input placeholder="Find or add a project"><button class="add" title="Add this as a new project">+</button></div><ul></ul>`;
  document.body.appendChild(el);
  const r = button.getBoundingClientRect();
  el.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - el.offsetWidth - 4))}px`;
  const below = window.innerHeight - r.bottom;
  if (below < 180 && r.top > below) el.style.bottom = `${window.innerHeight - r.top + 2}px`;
  else el.style.top = `${r.bottom + 2}px`;

  const input = el.querySelector("input")!;
  const list = el.querySelector("ul")!;
  const fill = () => (list.innerHTML = renderMenu(a, state?.projects ?? [], input.value));
  fill();
  input.focus();

  const choose = (project: string, isNew: boolean) => {
    setProject(a, project, isNew);
    closeMenu();
  };
  const addTyped = () => {
    const typed = input.value.trim();
    if (!typed) return;
    const existing = state?.projects.find((p) => p.toLowerCase() === typed.toLowerCase());
    choose(existing ?? typed, !existing);
  };
  input.addEventListener("input", fill);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMenu();
    else if (e.key === "Enter") {
      // Enter takes the only match, else adds what was typed.
      const items = list.querySelectorAll<HTMLElement>("li:not(.auto)");
      if (items.length === 1) choose(items[0].dataset.project ?? "", !!items[0].dataset.new);
      else addTyped();
    }
  });
  el.querySelector(".add")!.addEventListener("click", addTyped);
  list.addEventListener("click", (e) => {
    const li = (e.target as HTMLElement).closest<HTMLElement>("li");
    if (li) choose(li.dataset.project ?? "", !!li.dataset.new);
  });
}

root.addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  const transcript = target.closest<HTMLElement>('a[data-act="transcript"]');
  if (transcript) {
    e.preventDefault();
    const agent = agentOf(transcript);
    if (agent) vscode.postMessage({ type: "transcript", sessionId: agent.sessionId });
    return;
  }
  const a = target.closest<HTMLElement>("a[data-url], a[data-file]");
  if (a) {
    e.preventDefault();
    if (a.dataset.url) vscode.postMessage({ type: "openUrl", url: a.dataset.url });
    else vscode.postMessage({ type: "openFile", path: a.dataset.file, external: !!a.dataset.external });
    return;
  }
  const act = target.closest<HTMLElement>("[data-act]");
  if (!act || act.dataset.act === "name") {
    const rowAgent = target.closest("input") ? undefined : agentOf(target);
    if (rowAgent) select(rowAgent.sessionId, !!act);
    return;
  }
  if (act.dataset.act === "close-idle") {
    e.stopPropagation();
    vscode.postMessage({ type: "closeIdle", project: act.dataset.project });
    return;
  }
  if (act.dataset.act === "fold") {
    const project = act.closest<HTMLElement>("tbody")!.dataset.project!;
    if (collapsed.has(project)) collapsed.delete(project);
    else collapsed.add(project);
    vscode.setState({ collapsed: [...collapsed] });
    vscode.postMessage({ type: "collapsed", projects: [...collapsed] });
    draw();
    return;
  }
  const agent = agentOf(act);
  if (!agent) return;
  if (act.dataset.act === "project") {
    e.stopPropagation();
    openMenu(act, agent);
  } else if (act.dataset.act === "remote") {
    e.stopPropagation();
    currentId = agent.sessionId;
    draw();
    vscode.postMessage({ type: "remote", sessionId: agent.sessionId });
  } else if (act.dataset.act === "archive") {
    e.stopPropagation();
    vscode.postMessage({ type: "archive", sessionId: agent.sessionId });
  } else if (act.dataset.act === "star") {
    agent.priority = !agent.priority;
    vscode.postMessage({ type: "priority", sessionId: agent.sessionId, priority: agent.priority });
    draw();
  }
});

root.addEventListener("dblclick", (e) => {
  const span = (e.target as HTMLElement).closest<HTMLElement>('[data-act="name"]');
  const agent = span && agentOf(span);
  if (span && agent) {
    clearTimeout(pendingSelect);
    editName(span, agent);
  }
});

document.addEventListener("mousedown", (e) => {
  if (menu && !menu.contains(e.target as Node)) closeMenu();
});
window.addEventListener("blur", () => menu && closeMenu());

// Dragging a row onto another project moves the agent there.
root.addEventListener("dragstart", (e) => {
  const tr = elementOf(e)?.closest<HTMLElement>("tr.agent");
  if (!tr || !e.dataTransfer) return;
  dragId = tr.dataset.id;
  busy = true;
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", dragId ?? "");
  tr.classList.add("dragging");
});
function clearDrop(): void {
  root.querySelectorAll(".drop").forEach((el) => el.classList.remove("drop"));
}
function allowDrop(e: DragEvent): void {
  const group = elementOf(e)?.closest<HTMLElement>("tbody.group");
  if (!group || !dragId) return;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
  if (!group.classList.contains("drop")) {
    clearDrop();
    group.classList.add("drop");
  }
}
root.addEventListener("dragenter", allowDrop);
root.addEventListener("dragover", allowDrop);
root.addEventListener("drop", (e) => {
  const group = elementOf(e)?.closest<HTMLElement>("tbody.group");
  const agent = state?.agents.find((a) => a.sessionId === dragId);
  if (group && agent) {
    e.preventDefault();
    setProject(agent, group.dataset.project ?? "");
  }
});
root.addEventListener("dragend", () => {
  dragId = undefined;
  clearDrop();
  lastHtml = "";
  release();
});

window.addEventListener("message", (e: MessageEvent) => {
  if (e.data?.type !== "state") return;
  state = e.data.state;
  isStale = !!e.data.isStale;
  currentId = e.data.currentId;
  remoteAll = !!e.data.remoteAll;
  order = e.data.order;
  draw();
});

// The extension needs the folded projects to know which rows the jump keys step over.
vscode.postMessage({ type: "collapsed", projects: [...collapsed] });
vscode.postMessage({ type: "ready" });
