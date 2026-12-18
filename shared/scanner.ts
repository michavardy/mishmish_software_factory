// Puts everything together: live sessions, transcripts, git, processes and the user's own choices -> State.
import * as fs from "fs";
import * as path from "path";
import { GitReader } from "./git";
import { pickProject, shortName } from "./naming";
import { writeOutputPage } from "./outputs";
import { isArchived } from "./overrides";
import { ProcessTree, takeSnapshot } from "./processes";
import { CLAUDE_DIR, PER_SESSION_DIR, readJson, readOverrides, writeJson } from "./store";
import { TranscriptState } from "./transcript";
import { AgentInfo, AgentStatus, ProcessInfo, State } from "./types";

const PROJECTS_DIR = path.join(CLAUDE_DIR, "projects");
const SESSIONS_DIR = path.join(CLAUDE_DIR, "sessions");
const ORCHESTRATOR_REQUESTS = path.join(CLAUDE_DIR, "agent-orchestrator", "requests");

/** How long a finished agent stays green before it turns idle. */
export const DONE_MS = 60_000;
/** How long an agent that stopped in the middle of a task stays red after its process is gone. */
const BROKEN_MS = 30 * 60_000;
const SNAPSHOT_EVERY_MS = 15_000;
const CHUNK = 8 * 1024 * 1024;

export interface ScannerOptions {
  projectsDir: string;
  /** Sessions that are closed still show while their transcript is younger than this. */
  recentHours: number;
  ghPath?: string;
}

interface LiveSession {
  pid: number;
  sessionId: string;
  cwd: string;
  name?: string;
  nameSource?: string;
  status?: string;
  updatedAt?: number;
  /** When the Claude process of the session started. */
  startedAt?: number;
}

interface Tracked {
  file: string;
  offset: number;
  partial: string;
  state: TranscriptState;
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e: any) {
    return e?.code === "EPERM";
  }
}

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export class Scanner {
  private tracked = new Map<string, Tracked>();
  private git: GitReader;
  private tree: ProcessTree | undefined;
  private snapshotAt = 0;
  private snapshotBusy = false;
  private repoCache = new Map<string, { at: number; value: boolean }>();
  private folders: { at: number; names: string[] } = { at: 0, names: [] };
  private perSession = new Map<string, string>();

  constructor(
    private options: () => ScannerOptions,
    /** Called when something that is read in the background (git, processes) changed. */
    private onChange: () => void = () => {},
  ) {
    this.git = new GitReader(() => this.options().ghPath || undefined);
  }

  private isRepo(rel: string, now: number): boolean {
    const hit = this.repoCache.get(rel);
    if (hit && now - hit.at < 60_000) return hit.value;
    const value = fs.existsSync(path.join(this.options().projectsDir, rel, ".git"));
    this.repoCache.set(rel, { at: now, value });
    return value;
  }

  private projectFolders(now: number): string[] {
    if (now - this.folders.at > 30_000) {
      let names: string[] = [];
      try {
        names = fs
          .readdirSync(this.options().projectsDir, { withFileTypes: true })
          .filter((d) => d.isDirectory() && !d.name.startsWith(".") && !d.name.startsWith("_"))
          .map((d) => d.name);
      } catch {
        /* no projects folder */
      }
      this.folders = { at: now, names };
    }
    return this.folders.names;
  }

  private liveSessions(): Map<string, LiveSession> {
    const out = new Map<string, LiveSession>();
    let files: string[] = [];
    try {
      files = fs.readdirSync(SESSIONS_DIR).filter((f) => f.endsWith(".json"));
    } catch {
      return out;
    }
    for (const f of files) {
      const s = readJson<LiveSession>(path.join(SESSIONS_DIR, f));
      if (!s?.sessionId || !s.pid || !pidAlive(s.pid)) continue;
      const prev = out.get(s.sessionId);
      if (!prev || (s.updatedAt ?? 0) > (prev.updatedAt ?? 0)) out.set(s.sessionId, s);
    }
    return out;
  }

  /** Session ids that wait for a permission answer, as recorded by the Agent Orchestrator hook when it is installed. */
  private permissionRequests(now: number): Map<string, string> {
    const out = new Map<string, string>();
    try {
      for (const f of fs.readdirSync(ORCHESTRATOR_REQUESTS)) {
        const file = path.join(ORCHESTRATOR_REQUESTS, f);
        if (now - fs.statSync(file).mtimeMs > 10 * 60_000) continue;
        const r = readJson<any>(file);
        if (r?.session_id) out.set(r.session_id, `Permission: ${r.tool_name ?? "tool"}`);
      }
    } catch {
      /* hook not installed */
    }
    return out;
  }

  private readNew(t: Tracked): void {
    let size: number;
    try {
      size = fs.statSync(t.file).size;
    } catch {
      return;
    }
    if (size < t.offset) {
      t.offset = 0;
      t.partial = "";
      t.state = new TranscriptState(this.options().projectsDir);
    }
    if (size === t.offset) return;
    const fd = fs.openSync(t.file, "r");
    try {
      const buf = Buffer.alloc(Math.min(CHUNK, size - t.offset));
      // Bytes that end in the middle of a character are carried to the next read.
      let carry = Buffer.alloc(0);
      while (t.offset < size) {
        const n = fs.readSync(fd, buf, 0, Math.min(buf.length, size - t.offset), t.offset);
        if (n <= 0) break;
        t.offset += n;
        const data = Buffer.concat([carry, buf.subarray(0, n)]);
        const lastNewline = data.lastIndexOf(10);
        if (lastNewline < 0) {
          carry = data;
          continue;
        }
        const lines = (t.partial + data.subarray(0, lastNewline).toString("utf8")).split("\n");
        t.partial = "";
        carry = Buffer.from(data.subarray(lastNewline + 1));
        for (const line of lines) t.state.feed(line);
      }
      // What is left is an unfinished line. Read it again next time, from its first byte.
      t.offset -= carry.length;
    } finally {
      fs.closeSync(fd);
    }
  }

  private refreshSnapshot(now: number, wanted: boolean): void {
    if (!wanted || this.snapshotBusy || now - this.snapshotAt < SNAPSHOT_EVERY_MS) return;
    this.snapshotBusy = true;
    this.snapshotAt = now;
    void takeSnapshot()
      .then((snap) => {
        if (snap.procs.length) this.tree = new ProcessTree(snap);
        this.onChange();
      })
      .finally(() => (this.snapshotBusy = false));
  }

  scan(now: number): State {
    const opts = this.options();
    const overrides = readOverrides();
    const live = this.liveSessions();
    const requests = this.permissionRequests(now);
    const recentMs = opts.recentHours * 3600_000;

    // Find the transcripts worth reading.
    const wanted = new Map<string, string>();
    let dirs: string[] = [];
    try {
      dirs = fs.readdirSync(PROJECTS_DIR);
    } catch {
      /* Claude Code never ran here */
    }
    for (const dir of dirs) {
      let files: string[];
      try {
        files = fs.readdirSync(path.join(PROJECTS_DIR, dir));
      } catch {
        continue;
      }
      for (const f of files) {
        if (!f.endsWith(".jsonl")) continue;
        const id = f.slice(0, -6);
        const file = path.join(PROJECTS_DIR, dir, f);
        if (live.has(id)) wanted.set(id, file);
        else {
          try {
            if (now - fs.statSync(file).mtimeMs <= recentMs) wanted.set(id, file);
          } catch {
            /* removed meanwhile */
          }
        }
      }
    }
    for (const id of [...this.tracked.keys()]) if (!wanted.has(id)) this.tracked.delete(id);

    this.refreshSnapshot(now, live.size > 0);
    const sessionPids = new Set<number>();
    if (this.tree) for (const s of live.values()) for (const p of this.tree.allDescendants(s.pid)) sessionPids.add(p);

    const agents: AgentInfo[] = [];
    for (const [id, file] of wanted) {
      let t = this.tracked.get(id);
      if (!t || t.file !== file) {
        t = { file, offset: 0, partial: "", state: new TranscriptState(opts.projectsDir) };
        this.tracked.set(id, t);
      }
      this.readNew(t);
      const ts = t.state;
      if (!ts.firstPrompt) continue; // an empty tab is not an agent

      const session = live.get(id);
      const override = overrides.sessions[id] ?? {};
      if (isArchived(override, ts.lastEventAt)) continue; // the user removed it from the list
      const cwd = session?.cwd || ts.cwd;

      // Name
      const userNamedInClaude = session?.name && session.nameSource && session.nameSource !== "auto";
      const autoName = userNamedInClaude ? session!.name! : shortName(ts.title || session?.name || "", ts.firstPrompt);
      const name = override.name || autoName;

      // Project
      const autoProject = pickProject(ts.projectHits, (rel) => this.isRepo(rel, now)) || (cwd ? path.basename(cwd) : "No project");
      const project = override.project || autoProject;
      const candidate = path.join(opts.projectsDir, project);
      const projectPath = fs.existsSync(candidate) ? candidate : undefined;

      // Git: the session's own folder when it lies in the project (it may be a worktree), else the project folder.
      const gitDir = projectPath ? (cwd && isInside(cwd, projectPath) ? cwd : projectPath) : override.project ? undefined : cwd;
      const git = gitDir ? this.git.peek(gitDir, now, this.onChange) : undefined;

      // Status
      const turn = ts.turn(now);
      let status: AgentStatus = "idle";
      let statusDetail: string | undefined;
      const request = requests.get(id);
      if (session) {
        const s = (session.status ?? "").toLowerCase();
        if (request) [status, statusDetail] = ["needs-user", request];
        else if (turn.kind === "asks") [status, statusDetail] = ["needs-user", turn.detail];
        else if (/wait|permission|input|ask|block/.test(s)) [status, statusDetail] = ["needs-user", "Waiting for you"];
        else if (turn.kind === "maybe-permission" && s !== "idle") [status, statusDetail] = ["needs-user", `Permission: ${turn.detail}`];
        else if (s === "busy") status = "working";
        else if (turn.kind === "error") [status, statusDetail] = ["broken", turn.detail];
        else if (turn.kind === "done" && now - turn.at < DONE_MS) status = "done";
        else if (!s && turn.kind === "working") status = "working";
        // The turn is over, but a job it started still runs and will wake the session when it ends.
        const jobs = ts.runningJobs(session.startedAt);
        if (jobs && (status === "idle" || status === "done")) [status, statusDetail] = ["background", jobs === 1 ? "a background job is running" : `${jobs} background jobs are running`];
      } else if (turn.kind === "error") [status, statusDetail] = ["broken", turn.detail];
      else if (turn.kind === "done" && now - turn.at < DONE_MS) status = "done";
      else if ((turn.kind === "working" || turn.kind === "asks" || turn.kind === "maybe-permission") && now - ts.lastEventAt < BROKEN_MS) {
        [status, statusDetail] = ["broken", "Stopped in the middle of a task"];
      }

      // Processes
      const processes: ProcessInfo[] = [];
      if (this.tree) {
        if (session) processes.push(...this.tree.ofSession(session.pid, now));
        if (projectPath) {
          for (const p of this.tree.serversOfProject(projectPath, sessionPids)) if (!processes.some((x) => x.pid === p.pid)) processes.push(p);
        }
        for (const p of processes) {
          let best: { path: string; gap: number } | undefined;
          for (const b of ts.background) {
            const gap = p.startedAt - b.at;
            if (gap > -3000 && gap < 30_000 && (!best || Math.abs(gap) < best.gap) && fs.existsSync(b.outputPath)) best = { path: b.outputPath, gap: Math.abs(gap) };
          }
          if (best) p.logPath = best.path;
        }
      }
      const urls = [...new Set(processes.flatMap((p) => p.ports))].map((port) => `http://localhost:${port}`);

      agents.push({
        sessionId: id,
        pid: session?.pid,
        live: !!session,
        status,
        statusDetail,
        name,
        autoName,
        claudeName: session?.name || ts.title || undefined,
        nameIsUser: !!override.name,
        project,
        autoProject,
        projectIsUser: !!override.project,
        projectPath,
        priority: !!override.priority,
        cwd,
        git,
        urls,
        processes,
        outputs: ts.outputs.slice(),
        outputSummaryPath: writeOutputPage(id, name, ts.outputs),
        lastEventAt: ts.lastEventAt,
      });
    }

    agents.sort((a, b) => b.lastEventAt - a.lastEventAt);
    const projects = [...new Set([...this.projectFolders(now), ...overrides.extraProjects, ...agents.map((a) => a.project)])].sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" }),
    );
    this.writePerSession(agents);
    return { updatedAt: now, projectsDir: opts.projectsDir, projects, agents };
  }

  /** One small file per session for the box above the Claude prompt. */
  private writePerSession(agents: AgentInfo[]): void {
    const seen = new Set<string>();
    for (const a of agents) {
      seen.add(a.sessionId);
      const text = JSON.stringify(a);
      if (this.perSession.get(a.sessionId) === text) continue;
      try {
        writeJson(path.join(PER_SESSION_DIR, `${a.sessionId}.json`), a);
        this.perSession.set(a.sessionId, text);
      } catch {
        /* try again on the next scan */
      }
    }
    for (const id of [...this.perSession.keys()]) {
      if (seen.has(id)) continue;
      this.perSession.delete(id);
      fs.rmSync(path.join(PER_SESSION_DIR, `${id}.json`), { force: true });
    }
  }
}
