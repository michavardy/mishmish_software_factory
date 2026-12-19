// Files under ~/.claude/session-ux that the two extensions and the prompt box share.
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Overrides, PanelOrder, SessionOverride, State } from "./types";

export const CLAUDE_DIR = path.join(os.homedir(), ".claude");
export const DATA_DIR = path.join(CLAUDE_DIR, "session-ux");
export const STATE_FILE = path.join(DATA_DIR, "state.json");
export const OVERRIDES_FILE = path.join(DATA_DIR, "overrides.json");
export const ORDER_FILE = path.join(DATA_DIR, "order.json");
export const LEADER_FILE = path.join(DATA_DIR, "leader.json");
/** One small file per session, read by the box above the Claude prompt. */
export const PER_SESSION_DIR = path.join(DATA_DIR, "sessions");
export const OUTPUTS_DIR = path.join(DATA_DIR, "outputs");

export function readJson<T>(file: string): T | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

/** Writes through a temporary file so a reader never sees half a file. */
export function writeJson(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value));
  try {
    fs.renameSync(tmp, file);
  } catch {
    // On Windows the rename fails while another program holds the file open. Write in place instead.
    fs.writeFileSync(file, JSON.stringify(value));
    fs.rmSync(tmp, { force: true });
  }
}

export function readState(): State | undefined {
  return readJson<State>(STATE_FILE);
}

export function readOverrides(): Overrides {
  const o = readJson<Partial<Overrides>>(OVERRIDES_FILE);
  return { sessions: o?.sessions ?? {}, extraProjects: o?.extraProjects ?? [] };
}

/** Changes what the user set for one session. A field set to undefined goes back to automatic. */
export function setOverride(sessionId: string, change: SessionOverride): void {
  const o = readOverrides();
  const next: SessionOverride = { ...o.sessions[sessionId], ...change };
  for (const k of Object.keys(next) as (keyof SessionOverride)[]) {
    if (next[k] === undefined || next[k] === "") delete next[k];
  }
  if (Object.keys(next).length) o.sessions[sessionId] = next;
  else delete o.sessions[sessionId];
  writeJson(OVERRIDES_FILE, o);
}

export function readOrder(): PanelOrder {
  const o = readJson<Partial<PanelOrder>>(ORDER_FILE);
  return { projects: Array.isArray(o?.projects) ? o!.projects : [], agents: Array.isArray(o?.agents) ? o!.agents : [] };
}

export function addProject(name: string): void {
  const o = readOverrides();
  if (!o.extraProjects.includes(name)) {
    o.extraProjects.push(name);
    writeJson(OVERRIDES_FILE, o);
  }
}
