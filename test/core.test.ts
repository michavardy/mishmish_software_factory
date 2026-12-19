import { describe, expect, it } from "vitest";
import { withRemoteControl } from "../dev-env/src/remote";
import { parseConfig, statusOf } from "../dev-env/src/servers/config";
import { renderServers } from "../dev-env/src/servers/render";
import { extendOrder, groupAgents, renderMenu, renderPanel, visibleOrder } from "../dev-env/src/webview/render";
import { withBand, withoutBand } from "../session_ux/src/promptBox";
import { agentsOfWindow, matchesTab, pickCurrent, stepId, tabTitle } from "../shared/current";
import { remoteToWeb } from "../shared/git";
import { pickProject, shortName } from "../shared/naming";
import { Conversation, entryHtml, MAX_BLOCK } from "../shared/conversation";
import { applyOverrides, idleToClose, isArchived } from "../shared/overrides";
import { parsePs, ProcessTree, summarize } from "../shared/processes";
import { TranscriptState } from "../shared/transcript";
import { AgentInfo } from "../shared/types";

const T0 = Date.parse("2026-01-01T10:00:00Z");
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const user = (s: number, text: string) => JSON.stringify({ type: "user", timestamp: at(s), cwd: "C:\\Users\\me\\projects\\uni\\notes", message: { content: text } });
const assistant = (s: number, content: any[], stop: string | null = null, extra = {}) =>
  JSON.stringify({ type: "assistant", timestamp: at(s), message: { content, stop_reason: stop }, ...extra });
const toolUse = (id: string, name: string, input: any) => ({ type: "tool_use", id, name, input });
const toolResult = (s: number, id: string, extra = {}) =>
  JSON.stringify({ type: "user", timestamp: at(s), message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] }, ...extra });

function feed(lines: string[]): TranscriptState {
  const t = new TranscriptState("C:\\Users\\me\\projects");
  for (const l of lines) t.feed(l);
  return t;
}

describe("transcript", () => {
  it("follows a turn from working to done", () => {
    const t = feed([user(0, "build it")]);
    expect(t.turn(T0 + 1000).kind).toBe("working");
    t.feed(assistant(2, [toolUse("a", "Bash", { command: "npm test" })], "tool_use"));
    expect(t.turn(T0 + 60_000).kind).toBe("working"); // a command may run for any time
    t.feed(toolResult(5, "a"));
    t.feed(assistant(6, [{ type: "text", text: "done" }], "end_turn"));
    expect(t.turn(T0 + 7000)).toEqual({ kind: "done", at: T0 + 6000 });
  });

  it("sees a question, a stuck edit, an API error and an interrupt", () => {
    const ask = feed([user(0, "x"), assistant(1, [toolUse("q", "AskUserQuestion", { questions: [{ question: "Which one?" }] })])]);
    expect(ask.turn(T0 + 2000)).toEqual({ kind: "asks", detail: "Which one?" });

    const edit = feed([user(0, "x"), assistant(1, [toolUse("e", "Edit", { file_path: "a.ts" })])]);
    expect(edit.turn(T0 + 3000).kind).toBe("working");
    expect(edit.turn(T0 + 30_000).kind).toBe("maybe-permission");

    const err = feed([user(0, "x"), assistant(1, [{ type: "text", text: "limit" }], "stop_sequence", { isApiErrorMessage: true, error: "rate_limit" })]);
    expect(err.turn(T0 + 2000)).toEqual({ kind: "error", detail: "rate limit" });

    const stop = feed([user(0, "x"), assistant(1, [toolUse("b", "Bash", { command: "sleep 99" })]), user(2, "[Request interrupted by user]")]);
    expect(stop.turn(T0 + 3000).kind).toBe("interrupted");
  });

  it("counts which project the work touches, and records outputs and background tasks", () => {
    const t = feed([
      user(0, "make the factory"),
      assistant(1, [
        toolUse("w1", "Write", { file_path: "C:\\Users\\me\\projects\\factory\\src\\a.ts" }),
        toolUse("w2", "Write", { file_path: "c:/Users/me/projects/factory/out/chart.png" }),
        toolUse("b1", "Bash", { command: "cd /c/Users/me/projects/factory && npm run dev", run_in_background: true }),
      ]),
      toolResult(2, "b1", { toolUseResult: { backgroundTaskId: "bx1", backgroundOutputPath: "C:\\tmp\\bx1.output" } }),
    ]);
    expect(t.projectHits.get("factory/src")).toBe(5);
    expect(t.projectHits.get("uni/notes")).toBe(3);
    expect(pickProject(t.projectHits, (rel) => rel === "uni/notes")).toBe("factory");
    expect(t.outputs).toEqual(["c:/Users/me/projects/factory/out/chart.png"]);
    expect(t.background).toEqual([{ taskId: "bx1", outputPath: "C:\\tmp\\bx1.output", command: "cd /c/Users/me/projects/factory && npm run dev", at: T0 + 1000 }]);
  });
});

describe("background jobs", () => {
  const line = (o: object) => JSON.stringify({ sessionId: "s", timestamp: "2026-01-01T00:00:10Z", ...o });
  it("counts a job from its start until Claude Code reports its end", () => {
    const t = new TranscriptState("C:/p");
    t.feed(line({ type: "user", message: { content: "tune it" } }));
    t.feed(line({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "tune", run_in_background: true } }] } }));
    t.feed(line({ type: "user", toolUseResult: { backgroundTaskId: "b1" }, message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "Command running in background with ID: b1." }] } }));
    t.feed(line({ type: "assistant", message: { stop_reason: "end_turn", content: [{ type: "text", text: "Running." }] } }));
    expect(t.runningJobs()).toBe(1);
    expect(t.turn(Date.now()).kind).toBe("done");
    expect(t.runningJobs(Date.parse("2026-01-02T00:00:00Z"))).toBe(0); // the Claude process was restarted since
    t.feed(line({ type: "user", message: { content: "<task-notification> <task-id>b1</task-id> <event>step 3</event> </task-notification>" } }));
    expect(t.runningJobs()).toBe(1); // an event of a job that goes on
    t.feed(line({ type: "user", message: { content: "<task-notification> <task-id>b1</task-id> <status>completed</status> </task-notification>" } }));
    expect(t.runningJobs()).toBe(0);
  });
});

describe("remote control", () => {
  it("flips the setting and keeps the others", () => {
    const on = withRemoteControl('{"env":{"A":"1"},"model":"x"}', true);
    expect(JSON.parse(on)).toEqual({ env: { A: "1" }, model: "x", remoteControlAtStartup: true });
    expect(JSON.parse(withRemoteControl(on, false))).toEqual({ env: { A: "1" }, model: "x" });
    expect(JSON.parse(withRemoteControl("", true))).toEqual({ remoteControlAtStartup: true });
    expect(() => withRemoteControl("{ broken", true)).toThrow();
    expect(() => withRemoteControl("[1]", true)).toThrow();
  });
  it("draws a phone button per row, blue when it is on for all sessions", () => {
    const state = { updatedAt: 0, projectsDir: "", projects: [], agents: [{ sessionId: "1", live: true, status: "idle", name: "A", autoName: "A", nameIsUser: false, project: "p", autoProject: "p", projectIsUser: false, priority: false, cwd: "", urls: [], processes: [], outputs: [], lastEventAt: 1 } as AgentInfo] };
    expect(renderPanel(state, false, new Set())).toContain('class="tag-btn phone-btn" data-act="remote"');
    expect(renderPanel(state, false, new Set(), undefined, true)).toContain('class="tag-btn phone-btn user" data-act="remote"');
  });
});

describe("kept order", () => {
  const mk = (sessionId: string, project: string, extra: Partial<AgentInfo> = {}) =>
    ({ sessionId, live: true, status: "idle", name: sessionId, autoName: sessionId, nameIsUser: false, project, autoProject: project, projectIsUser: false, priority: false, cwd: "", urls: [], processes: [], outputs: [], lastEventAt: 1, ...extra }) as AgentInfo;
  it("keeps projects and agents in place whatever their status, and adds new ones at the end", () => {
    const order = { projects: ["b", "a"], agents: ["2", "1", "3"] };
    const agents = [mk("1", "a", { priority: true, status: "needs-user", lastEventAt: 99 }), mk("2", "b"), mk("3", "a"), mk("4", "b", { status: "working", lastEventAt: 50 }), mk("5", "c", { priority: true })];
    expect(visibleOrder(agents, new Set(), order)).toEqual(["2", "4", "1", "3", "5"]);
    expect(groupAgents(agents, order).map(([p]) => p)).toEqual(["b", "a", "c"]);
    const next = extendOrder(order, agents);
    expect(next).toEqual({ projects: ["b", "a", "c"], agents: ["2", "1", "3", "5", "4"] });
    expect(extendOrder(next, agents)).toBe(next); // nothing new: nothing to save
  });
});

describe("naming", () => {
  it("keeps at most five words", () => {
    expect(shortName("Session_ux and dev-env extensions for VS Code", "")).toBe("Session_ux and dev-env extensions for");
    expect(shortName("", "fix the login bug, please now ok")).toBe("fix the login bug, please");
    expect(shortName("", "")).toBe("New session");
  });
  it("treats a repository inside a plain folder as its own project", () => {
    const hits = new Map([["uni/notes", 4], ["uni/vpn", 3], ["solo/src", 5]]);
    expect(pickProject(hits, (rel) => rel === "uni/notes" || rel === "uni/vpn" || rel === "solo")).toBe("solo");
    expect(pickProject(new Map([["uni/notes", 4]]), (rel) => rel === "uni/notes")).toBe("uni/notes");
    expect(pickProject(new Map([["uni/notes", 4]]), () => false)).toBe("uni");
  });
});

describe("git", () => {
  it("turns remotes into web addresses", () => {
    expect(remoteToWeb("git@github.com:me/repo.git")).toEqual({ url: "https://github.com/me/repo", isGithub: true });
    expect(remoteToWeb("https://github.com/me/repo")).toEqual({ url: "https://github.com/me/repo", isGithub: true });
    expect(remoteToWeb("https://token@gitlab.example.com/a/b/c.git")).toEqual({ url: "https://gitlab.example.com/a/b/c", isGithub: false });
    expect(remoteToWeb("../local/path")).toBeUndefined();
  });
});

describe("processes", () => {
  const now = 1_000_000;
  const old = now - 60_000;
  const p = (pid: number, ppid: number, name: string, command: string, startedAt = old) => ({ pid, ppid, name, command, startedAt });
  const tree = new ProcessTree({
    procs: [
      p(1, 0, "claude.exe", "claude"),
      p(2, 1, "conhost.exe", "conhost"),
      p(3, 1, "cmd.exe", "cmd /c npm run dev"),
      p(4, 3, "node.exe", "node node_modules/vite/bin/vite.js"),
      p(5, 4, "esbuild.exe", "esbuild --service"),
      p(6, 1, "bash.exe", "bash -c 'git status'", now - 1000),
      p(7, 1, "bash.exe", "bash -c 'while true; do sleep 5; done'"),
      p(20, 0, "python.exe", "python -m http.server --directory C:\\Users\\me\\projects\\factory"),
      p(21, 0, "python.exe", "python -m http.server --directory C:\\Users\\me\\projects\\factory2"),
    ],
    ports: [{ port: 5173, pid: 5 }, { port: 8000, pid: 20 }, { port: 8001, pid: 21 }],
  });

  it("lists lasting processes of a session and the ports below them", () => {
    const found = tree.ofSession(1, now);
    expect(found.map((f) => f.pid)).toEqual([4, 7]);
    expect(found[0]).toMatchObject({ summary: "Vite dev server", ports: [5173] });
  });
  it("finds servers that name the project folder, and only that folder", () => {
    expect(tree.serversOfProject("C:\\Users\\me\\projects\\factory", new Set()).map((f) => f.pid)).toEqual([20]);
  });
  it("summarizes commands", () => {
    expect(summarize("npm run dev")).toBe("npm run dev");
    expect(summarize('"C:\\py\\python.exe" -m uvicorn app:app')).toBe("Uvicorn web server");
    expect(summarize("python train.py --epochs 3")).toBe("python train.py");
  });
  it("parses ps output", () => {
    expect(parsePs("  10   1   30 /usr/bin/node server.js\n", now)).toEqual([{ pid: 10, ppid: 1, startedAt: now - 30_000, command: "/usr/bin/node server.js", name: "node" }]);
  });
});

describe("prompt box settings", () => {
  it("adds and removes its folder without touching the rest", () => {
    const s = { model: "x", env: { CLAUDE_CODE_PLUGIN_DIRS: "/a" } };
    const added = withBand(s, "/band", ":");
    expect(added.env.CLAUDE_CODE_PLUGIN_DIRS).toBe("/a:/band");
    expect(withBand(added, "/band", ":")).toBe(added);
    expect(withoutBand(added, "/band", ":")).toEqual(s);
    expect(withoutBand(withBand({ model: "x" }, "/band", ":"), "/band", ":")).toEqual({ model: "x" });
  });
});

describe("panel", () => {
  const agent = (o: Partial<AgentInfo>): AgentInfo => ({
    sessionId: "s", live: true, status: "idle", name: "n", autoName: "n", nameIsUser: false, project: "p", autoProject: "p", projectIsUser: false,
    priority: false, cwd: "", urls: [], processes: [], outputs: [], lastEventAt: 0, ...o,
  });
  const agents = [
    agent({ sessionId: "1", name: "<b>one</b>", project: "alpha", status: "working", lastEventAt: 5 }),
    agent({ sessionId: "2", name: "two", project: "beta", priority: true, status: "needs-user", lastEventAt: 1, git: { branch: "main", repoUrl: "https://github.com/a/b", isGithub: true, prUrl: "https://github.com/a/b/pull/3", prNumber: 3 } }),
    agent({ sessionId: "3", name: "three", project: "alpha", status: "broken", lastEventAt: 9 }),
  ];
  it("groups by project, priority first", () => {
    const g = groupAgents(agents);
    expect(g.map(([p]) => p)).toEqual(["beta", "alpha"]);
    expect(g[1][1].map((a) => a.sessionId)).toEqual(["3", "1"]);
  });
  it("draws rows, escapes names and folds groups", () => {
    const state = { updatedAt: 0, projectsDir: "", projects: ["alpha", "beta"], agents };
    const html = renderPanel(state, false, new Set(["alpha"]));
    expect(html).toContain('class="status needs-user"');
    expect(html).toContain("PR #3");
    expect(html).toContain('class="icon-link"'); // the GitHub mark, not the word "repo"
    expect(html).not.toContain(">Project<"); // the group heading already names the project
    expect(html).not.toContain("<b>one</b>");
    expect(html).not.toContain('data-id="1"');
    expect(renderPanel(state, false, new Set())).toContain("&lt;b&gt;one&lt;/b&gt;");
    expect(renderPanel(undefined, true, new Set())).toContain("Session UX is not running");
  });
  it("has a tag button per row that opens the project menu, and offers a new project", () => {
    const state = { updatedAt: 0, projectsDir: "", projects: ["alpha", "beta"], agents };
    expect(renderPanel(state, false, new Set()).match(/data-act="project"/g)).toHaveLength(3);
    expect(renderMenu(agents[0], ["alpha", "beta"], "gam")).toContain('data-new="1"');
    expect(renderMenu(agents[0], ["alpha", "beta"], "ALPHA")).not.toContain("data-new");
  });
  it("lays the user's choices over a state", () => {
    const state = { updatedAt: 0, projectsDir: "", projects: ["alpha", "beta"], agents: [agents[0], { ...agents[1], project: "old", autoProject: "beta", projectIsUser: true }] };
    const next = applyOverrides(state, { sessions: { "1": { project: "gamma", name: "Mine", priority: true } }, extraProjects: ["delta"] });
    expect(next.agents[0]).toMatchObject({ project: "gamma", projectIsUser: true, name: "Mine", nameIsUser: true, priority: true });
    expect(next.agents[1]).toMatchObject({ project: "beta", projectIsUser: false }); // a choice that was removed falls back to automatic
    expect(next.projects).toEqual(["alpha", "beta", "delta", "gamma"]);
  });
  it("has an archive button per row, and hides an archived session until it is used again", () => {
    const state = { updatedAt: 0, projectsDir: "", projects: [], agents: agents.map((a) => ({ ...a, lastEventAt: 1_000_000 })) };
    expect(renderPanel(state, false, new Set()).match(/data-act="archive"/g)).toHaveLength(3);
    const hidden = applyOverrides(state, { sessions: { "2": { archivedAt: 1_000_500 } }, extraProjects: [] });
    expect(hidden.agents.map((a) => a.sessionId).sort()).toEqual(["1", "3"]);
    expect(isArchived({ archivedAt: 1_000_500 }, 1_000_000)).toBe(true);
    expect(isArchived({ archivedAt: 1_000_500 }, 1_005_000)).toBe(true); // what closing the tab wrote does not bring it back
    expect(isArchived({ archivedAt: 1_000_500 }, 1_060_000)).toBe(false); // a new prompt does
    expect(isArchived({ name: "x" }, 0)).toBe(false);
  });
  it("closes only idle agents without a star", () => {
    const list = [
      agent({ sessionId: "a", status: "idle" }),
      agent({ sessionId: "b", status: "idle", priority: true }),
      agent({ sessionId: "c", status: "done", project: "q" }),
      agent({ sessionId: "d", status: "working" }),
      agent({ sessionId: "e", status: "background" }),
      agent({ sessionId: "f", status: "needs-user" }),
      agent({ sessionId: "g", status: "broken" }),
    ];
    expect(idleToClose(list).map((a) => a.sessionId)).toEqual(["a", "c"]);
    const html = renderPanel({ updatedAt: 0, projectsDir: "", projects: [], agents: list }, false, new Set());
    expect(html).toContain('Prune <span class="count">2</span>');
    expect(html).toContain('data-act="close-idle" data-project="p"');
    expect(html).toContain("close 1 idle");
    const none = renderPanel({ updatedAt: 0, projectsDir: "", projects: [], agents: [list[1], list[3]] }, false, new Set());
    expect(none).toContain('data-act="close-idle" disabled');
    expect(none).not.toContain("group-btn");
  });
  it("marks the session in front and lists rows in the order shown", () => {
    const state = { updatedAt: 0, projectsDir: "", projects: [], agents };
    const html = renderPanel(state, false, new Set(), "3");
    expect(html.match(/class="agent selected"/g)).toHaveLength(1);
    expect(html).toContain('class="agent selected" aria-selected="true" draggable="true" data-id="3"');
    expect(visibleOrder(agents, new Set())).toEqual(["2", "3", "1"]);
    expect(visibleOrder(agents, new Set(["beta"]))).toEqual(["3", "1"]);
  });

  it("offers the transcript on every row, also when the session wrote no files", () => {
    const html = renderPanel({ updatedAt: 0, projectsDir: "", projects: [], agents: [agent({ sessionId: "s1" })] }, false, new Set());
    expect(html).toContain('data-act="transcript"');
  });
});

describe("current session", () => {
  const a = (id: string, cwd: string, o: Partial<AgentInfo> = {}): AgentInfo => ({
    sessionId: id, live: true, status: "idle", name: id, autoName: id, claudeName: "Tab " + id, nameIsUser: false, project: "p", autoProject: "p",
    projectIsUser: false, priority: false, cwd, urls: [], processes: [], outputs: [], lastEventAt: 0, ...o,
  });
  const agents = [a("a", "C:\\work\\app", { lastEventAt: 1 }), a("b", "c:/work/app/sub", { lastEventAt: 5 }), a("c", "C:\\work\\application"), a("d", "C:\\work\\app", { live: false, lastEventAt: 9 })];
  const folders = ["c:\\work\\app"];
  it("keeps to the sessions of the window", () => {
    expect(agentsOfWindow(agents, folders).map((x) => x.sessionId)).toEqual(["a", "b", "d"]);
    expect(agentsOfWindow(agents, [])).toHaveLength(4);
  });
  it("prefers the active tab, then the last jump, then the live session used last", () => {
    expect(pickCurrent(agents, folders, "Tab a", "d")?.sessionId).toBe("a");
    expect(pickCurrent(agents, folders, "README.md", "d")?.sessionId).toBe("d");
    expect(pickCurrent(agents, folders, "README.md")?.sessionId).toBe("b");
    expect(pickCurrent(agents, folders, "Tab c")?.sessionId).toBe("b"); // a tab of another window's session does not count
  });
  it("matches the tab title that Claude Code cuts short", () => {
    const long = a("L", "C:\\work\\app", { claudeName: "Session_ux and dev-env extensions" });
    expect(tabTitle("Session_ux and dev-env extensions")).toBe("Session_ux and dev-env e\u2026");
    expect(tabTitle("Exactly twenty-five chars")).toBe("Exactly twenty-five chars");
    expect(matchesTab(long, "Session_ux and dev-env e\u2026")).toBe(true);
    expect(matchesTab(long, "Session_ux and dev-env e\u2026  ")).toBe(true); // padded to tell two tabs apart
    expect(matchesTab(long, "Session_ux")).toBe(false);
    expect(pickCurrent([...agents, long], folders, "Session_ux and dev-env e\u2026")?.sessionId).toBe("L");
  });
  it("steps through the rows and wraps around", () => {
    const order = ["x", "y", "z"];
    expect(stepId(order, "x", 1)).toBe("y");
    expect(stepId(order, "z", 1)).toBe("x");
    expect(stepId(order, "x", -1)).toBe("z");
    expect(stepId(order, undefined, 1)).toBe("x");
    expect(stepId(order, "gone", -1)).toBe("z");
    expect(stepId([], "x", 1)).toBeUndefined();
  });
});

describe("server manager", () => {
  it("reads servers from YAML and fills in the link", () => {
    const { servers, errors } = parseConfig(`
servers:
  - name: web
    cwd: C:\\apps\\web
    command: npm run dev
    port: 3000
    autostart: true
  - name: api
    command: uvicorn app:app
    port: "8000"
    url: http://localhost:8000/docs
    env: { APP_ENV: dev, WORKERS: 2 }
  - name: worker
    command: python worker.py
`);
    expect(errors).toEqual([]);
    expect(servers).toEqual([
      { name: "web", cwd: "C:\\apps\\web", command: "npm run dev", port: 3000, url: "http://localhost:3000", autostart: true, env: undefined },
      { name: "api", cwd: undefined, command: "uvicorn app:app", port: 8000, url: "http://localhost:8000/docs", autostart: false, env: { APP_ENV: "dev", WORKERS: "2" } },
      { name: "worker", cwd: undefined, command: "python worker.py", port: undefined, url: undefined, autostart: false, env: undefined },
    ]);
  });
  it("names what is wrong with a config and keeps the good servers", () => {
    const { servers, errors } = parseConfig("servers:\n  - name: a\n    command: x\n  - name: a\n    command: y\n  - command: z\n  - name: p\n    command: q\n    port: 99999\n");
    expect(servers.map((s) => s.name)).toEqual(["a", "p"]);
    expect(servers[1].port).toBeUndefined();
    expect(errors).toHaveLength(3);
    expect(parseConfig("servers: [").errors[0]).toContain("not valid YAML");
    expect(parseConfig("other: 1").errors).toEqual(['The file has no "servers" list.']);
  });
  it("works out the status from the terminal and the port", () => {
    expect(statusOf("alive", undefined, true, false).status).toBe("starting");
    expect(statusOf("alive", undefined, true, true).status).toBe("running");
    expect(statusOf("alive", undefined, false, false).status).toBe("running");
    expect(statusOf("ended", 1, true, false).status).toBe("crashed");
    expect(statusOf("ended", 0, true, false).status).toBe("stopped");
    expect(statusOf("none", undefined, true, true).status).toBe("external");
    expect(statusOf("none", undefined, true, false).status).toBe("stopped");
  });
  it("draws the list with the right buttons", () => {
    const row = (o: any) => ({ name: "web", command: "npm run dev", port: 3000, url: "http://localhost:3000", autostart: true, status: "running", hasTerminal: true, ...o });
    const html = renderServers({ configPath: "c.yaml", hasConfig: true, errors: ["bad <thing>"], rows: [row({}), row({ name: "api", status: "stopped", hasTerminal: false, autostart: false })] });
    expect(html).toContain('data-act="stop"');
    expect(html).toContain('data-act="start"');
    expect(html).toContain("bad &lt;thing&gt;");
    expect(html.match(/data-act="logs"[^>]* disabled/g)).toHaveLength(1);
    expect(renderServers({ configPath: "c.yaml", hasConfig: false, errors: [], rows: [] })).toContain("Create config.yaml");
  });
});

describe("conversation", () => {
  it("gives the whole conversation in order: prompt, thoughts, replies, tool calls and full results", () => {
    const talk = new Conversation();
    const long = "line\n".repeat(400);
    const entries = [
      JSON.stringify({ type: "api-request", params: { model: "x" } }),
      user(0, "build it"),
      assistant(1, [{ type: "thinking", thinking: "", signature: "s" }], null, { thinkingDurationMs: 3200 }),
      assistant(2, [{ type: "thinking", thinking: "The card needs a time.", signature: "s" }, { type: "text", text: "I will add it." }, toolUse("r1", "Read", { file_path: "a.ts" })]),
      JSON.stringify({ type: "user", timestamp: at(3), message: { content: [{ type: "tool_result", tool_use_id: "r1", content: [{ type: "text", text: long }] }] } }),
      assistant(4, [toolUse("b1", "Bash", { command: "npm test" })]),
      JSON.stringify({ type: "user", timestamp: at(5), message: { content: [{ type: "tool_result", tool_use_id: "b1", content: "denied", is_error: true }] } }),
      '{"type":"assistant","message":{"content":[{"type":"te',
    ].flatMap((l) => talk.feed(l));
    expect(entries.map((e) => [e.kind, e.title])).toEqual([
      ["prompt", "Prompt"],
      ["thought", "Thought for 3.2 s (not recorded)"],
      ["thought", "Thought"],
      ["reply", "Reply"],
      ["tool", "Read a.ts"],
      ["result", "Result: Read a.ts"],
      ["tool", "Run: npm test"],
      ["error", "Failed: Run: npm test"],
    ]);
    expect(entries[2].body).toBe("The card needs a time.");
    expect(entries[5].body).toBe(long); // nothing is cut from a result
    expect(JSON.parse(entries[6].body)).toEqual({ command: "npm test" });
  });

  it("draws thoughts open, tool results folded, and escapes what the agent wrote", () => {
    const thought = entryHtml({ kind: "thought", at: 0, title: "Thought", body: "is 1 < 2?" });
    expect(thought).toContain('class="e thought"');
    expect(thought).toContain("is 1 &lt; 2?");
    const result = entryHtml({ kind: "result", at: 0, title: "Result: Read", body: "<b>\nx" });
    expect(result.startsWith("<details")).toBe(true);
    expect(result).toContain("&lt;b&gt;");
    expect(result).toContain("2 lines");
    expect(entryHtml({ kind: "thought", at: 0, title: "Thought (not recorded)", body: "" })).not.toContain("<pre>");
    const huge = entryHtml({ kind: "result", at: 0, title: "Result", body: "x".repeat(MAX_BLOCK + 50) });
    expect(huge).toContain("50 more characters are in the transcript file");
  });
});
