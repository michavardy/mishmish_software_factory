// Branch, worktree, remote and pull request of a folder. Answers are cached, since they are asked for every few seconds.
import { execFile } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { GitInfo } from "./types";

function run(file: string, args: string[], cwd: string, timeout = 8000): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(file, args, { cwd, timeout, windowsHide: true }, (err, stdout) => resolve(err ? undefined : String(stdout).trim()));
  });
}

/** Turns a git remote into the web address of the repository. */
export function remoteToWeb(remote: string): { url: string; isGithub: boolean } | undefined {
  const r = remote.trim();
  let host = "";
  let repo = "";
  let m = /^(?:ssh:\/\/)?git@([^:/]+)[:/](.+?)(?:\.git)?\/?$/.exec(r);
  if (m) [, host, repo] = m;
  else if ((m = /^https?:\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(r))) [, host, repo] = m;
  if (!host || !repo) return undefined;
  return { url: `https://${host}/${repo}`, isGithub: /(^|\.)github\.com$/i.test(host) };
}

let ghPath: string | null | undefined;

/** Finds the GitHub command line tool: the given path, then PATH, then the usual install folders. */
export async function findGh(override?: string): Promise<string | undefined> {
  if (override) return override;
  if (ghPath !== undefined) return ghPath ?? undefined;
  const exe = process.platform === "win32" ? "gh.exe" : "gh";
  const candidates = [
    path.join(os.homedir(), ".pixi", "bin", exe),
    "C:\\Program Files\\GitHub CLI\\gh.exe",
    "/usr/local/bin/gh",
    "/opt/homebrew/bin/gh",
  ];
  if ((await run(exe, ["--version"], os.homedir())) !== undefined) ghPath = exe;
  else ghPath = candidates.find((c) => fs.existsSync(c)) ?? null;
  return ghPath ?? undefined;
}

interface Cached<T> {
  at: number;
  value: T;
}

export class GitReader {
  private info = new Map<string, Cached<GitInfo | undefined>>();
  private prs = new Map<string, Cached<{ url: string; number: number } | undefined>>();

  constructor(
    private ghOverride: () => string | undefined = () => undefined,
    private infoTtl = 15_000,
    private prTtl = 5 * 60_000,
  ) {}

  /** Returns what is known now and refreshes in the background, so the caller never waits. */
  peek(dir: string, now: number, onChange: () => void): GitInfo | undefined {
    const hit = this.info.get(dir);
    if (!hit || now - hit.at > this.infoTtl) {
      this.info.set(dir, { at: now, value: hit?.value });
      void this.read(dir).then((value) => {
        const before = JSON.stringify(this.info.get(dir)?.value);
        this.info.set(dir, { at: Date.now(), value });
        if (JSON.stringify(value) !== before) onChange();
      });
    }
    return hit?.value;
  }

  async read(dir: string): Promise<GitInfo | undefined> {
    if (!fs.existsSync(dir)) return undefined;
    const out = await run("git", ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD", "--git-dir", "--git-common-dir", "--show-toplevel"], dir);
    let lines = out?.split(/\r?\n/);
    if (!lines || lines.length < 4) {
      // A repository with no commit yet has no HEAD to resolve, but it has a branch name.
      const b = await run("git", ["-C", dir, "symbolic-ref", "--short", "HEAD"], dir);
      if (b === undefined) return undefined;
      const rest = (await run("git", ["-C", dir, "rev-parse", "--git-dir", "--git-common-dir", "--show-toplevel"], dir))?.split(/\r?\n/) ?? [];
      lines = [b, ...rest];
    }
    const [head, gitDir, commonDir, top] = lines;
    const info: GitInfo = {};
    if (head === "HEAD") {
      const sha = await run("git", ["-C", dir, "rev-parse", "--short", "HEAD"], dir);
      info.branch = sha ? `detached ${sha}` : undefined;
    } else info.branch = head;
    if (gitDir && commonDir && path.resolve(dir, gitDir) !== path.resolve(dir, commonDir) && top) info.worktree = path.basename(top);

    let remote = await run("git", ["-C", dir, "remote", "get-url", "origin"], dir);
    if (!remote) {
      const first = (await run("git", ["-C", dir, "remote"], dir))?.split(/\r?\n/)[0];
      if (first) remote = await run("git", ["-C", dir, "remote", "get-url", first], dir);
    }
    const web = remote ? remoteToWeb(remote) : undefined;
    if (web) {
      info.repoUrl = web.url;
      info.isGithub = web.isGithub;
      if (web.isGithub && info.branch && !info.branch.startsWith("detached")) {
        const pr = await this.pr(dir, info.branch);
        if (pr) {
          info.prUrl = pr.url;
          info.prNumber = pr.number;
        }
      }
    }
    return info;
  }

  private async pr(dir: string, branch: string): Promise<{ url: string; number: number } | undefined> {
    const key = `${dir}\n${branch}`;
    const hit = this.prs.get(key);
    if (hit && Date.now() - hit.at < this.prTtl) return hit.value;
    let value: { url: string; number: number } | undefined;
    const gh = await findGh(this.ghOverride());
    if (gh) {
      const out = await run(gh, ["pr", "view", branch, "--json", "url,number"], dir, 15_000);
      try {
        const j = out ? JSON.parse(out) : undefined;
        if (j?.url) value = { url: j.url, number: j.number };
      } catch {
        /* no pull request, or gh is not signed in */
      }
    }
    this.prs.set(key, { at: Date.now(), value });
    return value;
  }
}
