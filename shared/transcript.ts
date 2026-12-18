// Reads a Claude Code transcript line by line and keeps what the extensions need.
// It holds its own state, so a growing transcript is read only from where the last read stopped.
// No vscode or fs imports: unit tests feed it lines.

export interface PendingTool {
  id: string;
  name: string;
  input: any;
  since: number;
}

export interface BackgroundTask {
  taskId: string;
  outputPath: string;
  command: string;
  at: number;
}

export type TurnState =
  | { kind: "none" }
  | { kind: "working" }
  | { kind: "asks"; detail: string }
  | { kind: "maybe-permission"; detail: string; since: number }
  | { kind: "done"; at: number }
  | { kind: "error"; detail: string }
  | { kind: "interrupted" };

const ASKS_USER = new Set(["AskUserQuestion", "ExitPlanMode"]);
const OUTPUT_EXT = /\.(html?|png|jpe?g|gif|webp|svg|pdf)$/i;
const MAX_OUTPUTS = 60;

function norm(p: string): string {
  let s = p.replace(/\\/g, "/");
  // Git Bash spells C:\x as /c/x.
  const m = /^\/([a-zA-Z])\/(.*)$/.exec(s);
  if (m) s = `${m[1]}:/${m[2]}`;
  return s;
}

export function describeTool(name: string, input: any): string {
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  switch (name) {
    case "Bash":
    case "PowerShell":
      return `Run: ${s(input?.command).slice(0, 120)}`;
    case "Write":
    case "Edit":
    case "NotebookEdit":
      return `${name === "Write" ? "Write" : "Edit"} ${s(input?.file_path)}`;
    case "AskUserQuestion":
      return s(input?.questions?.[0]?.question) || "Asked you a question";
    case "ExitPlanMode":
      return "Plan ready for your approval";
    default:
      return name;
  }
}

export class TranscriptState {
  sessionId = "";
  title = "";
  cwd = "";
  gitBranch = "";
  firstPrompt = "";
  lastPromptAt = 0;
  lastEventAt = 0;
  lastAssistantAt = 0;
  private lastStop: string | undefined;
  private apiError: string | undefined;
  private interrupted = false;
  readonly pending = new Map<string, PendingTool>();
  /** Weight per place under the projects folder, keyed by at most two path segments ("university/note_sync"). */
  readonly projectHits = new Map<string, number>();
  readonly outputs: string[] = [];
  readonly background: BackgroundTask[] = [];
  /** Background jobs that were started and have not reported an end: task id -> when it started. */
  readonly jobs = new Map<string, number>();
  private bgCommands = new Map<string, { command: string; at: number }>();
  private readonly root: string;

  /** `projectsDir` is the folder that holds the user's projects. */
  constructor(projectsDir: string) {
    this.root = norm(projectsDir).replace(/\/+$/, "").toLowerCase() + "/";
  }

  private hit(rawPath: unknown, weight: number): void {
    if (typeof rawPath !== "string" || !rawPath) return;
    const p = norm(rawPath);
    if (!p.toLowerCase().startsWith(this.root)) return;
    const segs = p.slice(this.root.length).split("/").filter(Boolean);
    if (!segs.length) return;
    const key = segs.slice(0, 2).join("/");
    this.projectHits.set(key, (this.projectHits.get(key) ?? 0) + weight);
  }

  private hitCommand(command: unknown): void {
    if (typeof command !== "string") return;
    const text = norm(command).toLowerCase();
    const seen = new Set<string>();
    let from = 0;
    for (;;) {
      const i = text.indexOf(this.root, from);
      if (i < 0) break;
      const rest = /^[^\s"'`;|&<>()]*/.exec(norm(command).slice(i + this.root.length))?.[0] ?? "";
      const key = rest.split("/").filter(Boolean).slice(0, 2).join("/");
      if (key && !seen.has(key)) {
        seen.add(key);
        this.projectHits.set(key, (this.projectHits.get(key) ?? 0) + 2);
      }
      from = i + this.root.length;
    }
  }

  feed(raw: string): void {
    if (!raw) return;
    let e: any;
    try {
      e = JSON.parse(raw);
    } catch {
      return; // the last line of a live transcript can be half written
    }
    if (e.sessionId && !this.sessionId) this.sessionId = e.sessionId;
    if (e.type === "ai-title" && e.aiTitle) this.title = e.aiTitle;
    if (e.type === "custom-title" && e.customTitle) this.title = e.customTitle;
    if (e.isSidechain) return;
    if (e.cwd) {
      if (!this.cwd) this.hit(e.cwd + "/", 3);
      this.cwd = e.cwd;
    }
    if (e.gitBranch) this.gitBranch = e.gitBranch;
    const ts = e.timestamp ? Date.parse(e.timestamp) : 0;
    if (ts) this.lastEventAt = Math.max(this.lastEventAt, ts);

    if (e.type === "user") this.feedUser(e, ts);
    else if (e.type === "assistant") this.feedAssistant(e, ts);
  }

  private feedUser(e: any, ts: number): void {
    const content = e.message?.content;
    let text = "";
    if (typeof content === "string") text = content;
    else if (Array.isArray(content)) {
      for (const b of content) {
        if (b?.type === "tool_result") {
          this.pending.delete(b.tool_use_id);
          this.noteBackground(b.tool_use_id, e.toolUseResult, b.content, ts);
        } else if (b?.type === "text" && typeof b.text === "string") text += b.text + "\n";
      }
    }
    text = text.trim();
    if (text.startsWith("<task-notification>")) {
      // Claude Code tells the session that a background job ended. Events of a job that goes on carry no final status.
      const id = /<task-id>([^<]+)<\/task-id>/.exec(text)?.[1];
      const status = /<status>([^<]+)<\/status>/.exec(text)?.[1]?.toLowerCase() ?? "";
      if (id && /complet|fail|kill|stop|cancel|error|timed|timeout/.test(status)) this.jobs.delete(id.trim());
    }
    if (!text || e.isMeta) return;
    if (text.startsWith("[Request interrupted")) {
      this.interrupted = true;
      this.pending.clear();
      return;
    }
    if (!this.firstPrompt) {
      const clean = text.replace(/<([a-z_-]+)>[\s\S]*?<\/\1>/g, " ").trim();
      if (clean) this.firstPrompt = clean;
    }
    this.lastPromptAt = ts || this.lastPromptAt;
    this.lastStop = undefined;
    this.apiError = undefined;
    this.interrupted = false;
  }

  private noteBackground(toolUseId: string, result: any, content: unknown, ts: number): void {
    const started = this.bgCommands.get(toolUseId);
    let taskId: string | undefined = result?.backgroundTaskId;
    let outputPath: string | undefined = result?.backgroundOutputPath;
    const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((c: any) => c?.text ?? "").join("\n") : "";
    // A command, a monitor or an agent that goes on after the tool call returned.
    const jobId = taskId ?? (result?.status === "async_launched" ? result?.agentId : undefined) ?? /(?:in (?:the )?background with ID: |moved to the background \(ID: )([\w-]+)/.exec(text)?.[1];
    if (typeof jobId === "string" && jobId) this.jobs.set(jobId, ts);
    if (!outputPath) {
      const m = /running in background with ID: (\S+?)\. Output is being written to: (.+?\.output)/.exec(text);
      if (m) {
        taskId = m[1];
        outputPath = m[2];
      }
    }
    this.bgCommands.delete(toolUseId);
    if (!taskId || !outputPath) return;
    this.background.push({ taskId, outputPath, command: started?.command ?? "", at: started?.at ?? ts });
    if (this.background.length > 20) this.background.shift();
  }

  private feedAssistant(e: any, ts: number): void {
    this.lastAssistantAt = ts || this.lastAssistantAt;
    this.lastStop = e.message?.stop_reason ?? undefined;
    this.interrupted = false;
    const blocks: any[] = Array.isArray(e.message?.content) ? e.message.content : [];
    if (e.isApiErrorMessage) {
      const text = blocks.map((b) => (b?.type === "text" ? b.text : "")).join(" ").trim();
      this.apiError = (typeof e.error === "string" ? e.error.replace(/_/g, " ") : "") || text.slice(0, 120) || "API error";
      return;
    }
    this.apiError = undefined;
    for (const b of blocks) {
      if (b?.type !== "tool_use") continue;
      const input = b.input ?? {};
      this.pending.set(b.id, { id: b.id, name: b.name, input, since: ts });
      if (b.name === "TaskStop" && typeof input.task_id === "string") this.jobs.delete(input.task_id);
      if (b.name === "Write" || b.name === "Edit" || b.name === "NotebookEdit") {
        this.hit(input.file_path ?? input.notebook_path, 5);
        const p = input.file_path;
        if (typeof p === "string" && OUTPUT_EXT.test(p) && !this.outputs.includes(p)) {
          this.outputs.push(p);
          if (this.outputs.length > MAX_OUTPUTS) this.outputs.shift();
        }
      } else if (b.name === "Read") this.hit(input.file_path, 1);
      else if (b.name === "Grep" || b.name === "Glob") this.hit(input.path ? input.path + "/" : undefined, 1);
      else if (b.name === "Bash" || b.name === "PowerShell") {
        this.hitCommand(input.command);
        if (input.run_in_background) this.bgCommands.set(b.id, { command: String(input.command ?? ""), at: ts });
      }
    }
  }

  /** How many background jobs still run. Jobs from before `since` (the start of the Claude process) died with the old process. */
  runningJobs(since = 0): number {
    let n = 0;
    for (const at of this.jobs.values()) if (at >= since) n++;
    return n;
  }

  /** Where the latest turn stands, judged from the transcript alone. */
  turn(now: number, permissionGraceMs = 8000): TurnState {
    const oldest = [...this.pending.values()].sort((a, b) => a.since - b.since)[0];
    if (oldest) {
      const detail = describeTool(oldest.name, oldest.input);
      if (ASKS_USER.has(oldest.name)) return { kind: "asks", detail };
      // Edits finish in a moment unless Claude waits for permission. Commands can take any time, so they prove nothing.
      const quick = oldest.name === "Write" || oldest.name === "Edit" || oldest.name === "NotebookEdit" || oldest.name === "Read";
      if (quick && now - oldest.since > permissionGraceMs) return { kind: "maybe-permission", detail, since: oldest.since };
      return { kind: "working" };
    }
    if (this.apiError) return { kind: "error", detail: this.apiError };
    if (this.interrupted) return { kind: "interrupted" };
    if (this.lastStop === "end_turn" || this.lastStop === "stop_sequence") return { kind: "done", at: this.lastAssistantAt || this.lastEventAt };
    if (this.lastPromptAt) return { kind: "working" };
    return { kind: "none" };
  }
}
