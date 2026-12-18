// Which running processes and servers belong to a Claude session.
import { execFile } from "child_process";

export interface Proc {
  pid: number;
  ppid: number;
  name: string;
  command: string;
  startedAt: number;
}

export interface Snapshot {
  procs: Proc[];
  /** Listening TCP port -> owning pid. */
  ports: { port: number; pid: number }[];
}

export interface FoundProcess {
  pid: number;
  command: string;
  summary: string;
  ports: number[];
  startedAt: number;
}

const WINDOWS_SCRIPT = `
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$ErrorActionPreference = 'SilentlyContinue'
$p = Get-CimInstance Win32_Process | ForEach-Object {
  $t = 0
  if ($_.CreationDate) { $t = [DateTimeOffset]::new($_.CreationDate).ToUnixTimeMilliseconds() }
  [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId; name = $_.Name; command = $_.CommandLine; startedAt = $t }
}
$l = Get-NetTCPConnection -State Listen | ForEach-Object { [pscustomobject]@{ port = $_.LocalPort; pid = $_.OwningProcess } }
@{ procs = @($p); ports = @($l) } | ConvertTo-Json -Compress -Depth 3
`;

function exec(file: string, args: string[], timeout = 20_000): Promise<string> {
  return new Promise((resolve) => {
    execFile(file, args, { timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (_err, stdout) => resolve(String(stdout ?? "")));
  });
}

export function parsePs(out: string, now: number): Proc[] {
  const procs: Proc[] = [];
  for (const line of out.split("\n")) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const command = m[4].trim();
    procs.push({ pid: +m[1], ppid: +m[2], startedAt: now - +m[3] * 1000, command, name: command.split(/\s+/)[0].split("/").pop() ?? "" });
  }
  return procs;
}

export async function takeSnapshot(): Promise<Snapshot> {
  if (process.platform === "win32") {
    const encoded = Buffer.from(WINDOWS_SCRIPT, "utf16le").toString("base64");
    const out = await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded]);
    try {
      const j = JSON.parse(out.slice(out.indexOf("{")));
      const procs: Proc[] = (j.procs ?? []).map((p: any) => ({ pid: p.pid, ppid: p.ppid, name: p.name ?? "", command: p.command ?? p.name ?? "", startedAt: p.startedAt ?? 0 }));
      return { procs, ports: j.ports ?? [] };
    } catch {
      return { procs: [], ports: [] };
    }
  }
  const now = Date.now();
  const procs = parsePs(await exec("ps", ["-eo", "pid=,ppid=,etimes=,args="]), now);
  const ports: Snapshot["ports"] = [];
  const lsof = await exec("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pn"]);
  let pid = 0;
  for (const line of lsof.split("\n")) {
    if (line.startsWith("p")) pid = +line.slice(1);
    else if (line.startsWith("n")) {
      const port = +(line.split(":").pop() ?? 0);
      if (pid && port && !ports.some((x) => x.pid === pid && x.port === port)) ports.push({ port, pid });
    }
  }
  return { procs, ports };
}

const SHELLS = /^(cmd|powershell|pwsh|bash|sh|zsh|dash|fish|wsl|winpty)(\.exe)?$/i;
const NOISE = /^(conhost|OpenConsole)(\.exe)?$/i;
/** Helpers that Claude Code starts for itself. */
const INTERNAL = /--ant-search-server|[\\/]native-binary[\\/]/i;

function baseName(token: string): string {
  return token.replace(/^["']|["']$/g, "").split(/[\\/]/).pop() ?? token;
}

function tokens(command: string): string[] {
  return (command.match(/"[^"]*"|'[^']*'|\S+/g) ?? []).map((t) => t.replace(/^["']|["']$/g, ""));
}

/** A few words saying what a command is. */
export function summarize(command: string): string {
  const c = command.toLowerCase();
  const rules: [RegExp, string][] = [
    [/\bmcp\b|mcp[-_]server|server[-_]mcp/, "MCP server"],
    [/\bvite(\.js)?\b/, "Vite dev server"],
    [/\bnext(\.js)?\b.*\bdev\b/, "Next.js dev server"],
    [/\bwebpack\b.*\bserve\b|webpack-dev-server/, "Webpack dev server"],
    [/\buvicorn\b/, "Uvicorn web server"],
    [/\bgunicorn\b/, "Gunicorn web server"],
    [/\bflask\b.*\brun\b/, "Flask web server"],
    [/manage\.py\s+runserver/, "Django dev server"],
    [/\bhttp\.server\b|\bhttp-server\b|\bserve\b\s/, "Static file server"],
    [/\bstreamlit\b/, "Streamlit app"],
    [/\bjupyter\b/, "Jupyter server"],
    [/\btensorboard\b/, "TensorBoard"],
    [/\bpytest\b/, "Pytest run"],
    [/\bvitest\b/, "Vitest run"],
    [/\bjest\b/, "Jest run"],
    [/\btsc\b.*(--watch|-w\b)/, "TypeScript watch"],
    [/\besbuild\b.*--watch/, "esbuild watch"],
    [/\bdocker\b.*\b(compose|run)\b/, "Docker container"],
    [/\bssh\b.*\s-[a-z]*[lrd]\b/, "SSH tunnel"],
    [/\bcaddy\b/, "Caddy server"],
    [/\bnginx\b/, "nginx server"],
  ];
  for (const [re, label] of rules) if (re.test(c)) return label;
  const t = tokens(command);
  if (!t.length) return "Process";
  const exe = baseName(t[0]).replace(/\.exe$/i, "");
  const run = /^(npm|pnpm|yarn|pixi|bun)$/i.test(exe) ? t.slice(1).filter((x) => !x.startsWith("-")).slice(0, 2).join(" ") : "";
  if (run) return `${exe} ${run}`;
  if (/^python[\d.]*$/i.test(exe) && t[1] === "-m" && t[2]) return `Python ${t[2]}`;
  const arg = t.slice(1).find((x) => !x.startsWith("-") && !x.startsWith("/"));
  return arg ? `${exe} ${baseName(arg)}`.slice(0, 40) : exe;
}

function shorten(command: string, max = 160): string {
  const c = command.replace(/\s+/g, " ").trim();
  return c.length > max ? c.slice(0, max - 1) + "…" : c;
}

export class ProcessTree {
  private children = new Map<number, Proc[]>();
  private portsByPid = new Map<number, number[]>();
  private byPid = new Map<number, Proc>();

  constructor(private snap: Snapshot) {
    for (const p of snap.procs) {
      this.byPid.set(p.pid, p);
      if (!this.children.has(p.ppid)) this.children.set(p.ppid, []);
      this.children.get(p.ppid)!.push(p);
    }
    for (const l of snap.ports) {
      if (!this.portsByPid.has(l.pid)) this.portsByPid.set(l.pid, []);
      const list = this.portsByPid.get(l.pid)!;
      if (!list.includes(l.port)) list.push(l.port);
    }
  }

  has(pid: number): boolean {
    return this.byPid.has(pid);
  }

  private subtreePids(pid: number, out: number[] = []): number[] {
    out.push(pid);
    for (const c of this.children.get(pid) ?? []) if (c.pid !== pid) this.subtreePids(c.pid, out);
    return out;
  }

  private toFound(p: Proc): FoundProcess {
    const ports = this.subtreePids(p.pid).flatMap((id) => this.portsByPid.get(id) ?? []);
    return { pid: p.pid, command: shorten(p.command), summary: summarize(p.command), ports: [...new Set(ports)].sort((a, b) => a - b), startedAt: p.startedAt };
  }

  /**
   * The lasting processes a session started. Shells that only wrap another program are skipped,
   * and a process younger than `minAgeMs` is taken to be a tool call that is about to finish.
   */
  ofSession(sessionPid: number, now: number, minAgeMs = 20_000): FoundProcess[] {
    const walk = (pid: number): FoundProcess[] => {
      const found: FoundProcess[] = [];
      for (const c of this.children.get(pid) ?? []) {
        if (c.pid === pid || NOISE.test(c.name) || INTERNAL.test(c.command)) continue;
        const old = now - c.startedAt >= minAgeMs;
        if (SHELLS.test(c.name)) {
          const below = walk(c.pid);
          if (below.length) found.push(...below);
          else if (old && !(this.children.get(c.pid) ?? []).some((g) => !NOISE.test(g.name))) found.push(this.toFound(c));
        } else if (old) found.push(this.toFound(c));
      }
      return found;
    };
    return walk(sessionPid);
  }

  /** Servers started outside any session whose command line names the project folder. */
  serversOfProject(projectPath: string, exclude: ReadonlySet<number>): FoundProcess[] {
    const needle = projectPath.replace(/\\/g, "/").toLowerCase();
    const out: FoundProcess[] = [];
    for (const [pid] of this.portsByPid) {
      const p = this.byPid.get(pid);
      if (!p || exclude.has(pid)) continue;
      const cmd = p.command.replace(/\\/g, "/").toLowerCase();
      const i = cmd.indexOf(needle);
      // The match must end the folder name, or "proj" would claim the servers of "proj2".
      if (i < 0 || /[\w-]/.test(cmd[i + needle.length] ?? "")) continue;
      out.push(this.toFound(p));
    }
    return out;
  }

  allDescendants(pid: number): number[] {
    return this.subtreePids(pid);
  }
}
