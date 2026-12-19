// Data shared by both extensions. session_ux writes it, dev-env reads it.

export type AgentStatus = "working" | "background" | "broken" | "needs-user" | "done" | "idle";

export interface GitInfo {
  branch?: string;
  /** Name of the linked worktree, when the session works inside one. */
  worktree?: string;
  /** Web address of the remote repository. */
  repoUrl?: string;
  /** True when the remote is on GitHub. */
  isGithub?: boolean;
  prUrl?: string;
  prNumber?: number;
}

export interface ProcessInfo {
  pid: number;
  /** Command line, shortened. */
  command: string;
  /** A few words saying what the process is. */
  summary: string;
  ports: number[];
  startedAt: number;
  /** File that receives the output of the process, when known. */
  logPath?: string;
}

export interface AgentInfo {
  sessionId: string;
  pid?: number;
  /** True while the Claude process of the session is running. */
  live: boolean;
  status: AgentStatus;
  /** What the agent waits for, or what went wrong. */
  statusDetail?: string;
  name: string;
  autoName: string;
  /** The name Claude Code shows on the tab of the session. */
  claudeName?: string;
  nameIsUser: boolean;
  project: string;
  autoProject: string;
  projectIsUser: boolean;
  /** Folder of the project, when it exists on disk. */
  projectPath?: string;
  priority: boolean;
  cwd: string;
  git?: GitInfo;
  /** Addresses of web apps served by the processes of the session. */
  urls: string[];
  processes: ProcessInfo[];
  /** Images and HTML pages the session produced. */
  outputs: string[];
  /** A page that shows all the outputs. */
  outputSummaryPath?: string;
  lastEventAt: number;
}

export interface State {
  updatedAt: number;
  projectsDir: string;
  /** Every project name the user can pick: folders, projects in use, and names the user added. */
  projects: string[];
  agents: AgentInfo[];
}

export interface SessionOverride {
  name?: string;
  project?: string;
  priority?: boolean;
  /** When the user archived the session. It stays hidden until it is used again. */
  archivedAt?: number;
}

/** The order the panel shows projects and agents in. New ones are added at the end, so nothing moves by itself. */
export interface PanelOrder {
  projects: string[];
  agents: string[];
}

export interface Overrides {
  sessions: Record<string, SessionOverride>;
  /** Project names the user typed that match no folder. */
  extraProjects: string[];
}
