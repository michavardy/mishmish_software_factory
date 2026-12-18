// Which session a VS Code window is "on". Pure, so both extensions and the tests share it.
import type { AgentInfo } from "./types";

function inFolder(cwd: string, folders: string[]): boolean {
  const c = cwd.replace(/\\/g, "/").toLowerCase();
  return folders.some((f) => {
    const dir = f.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
    return c === dir || c.startsWith(dir + "/");
  });
}

/** The sessions that belong to a window: those started in one of its folders. A window with no folder sees all. */
export function agentsOfWindow(agents: AgentInfo[], folders: string[]): AgentInfo[] {
  if (!folders.length) return agents;
  return agents.filter((a) => inFolder(a.cwd, folders));
}

/** The title Claude Code puts on the tab of a session: names over 25 characters are cut to 24 and an ellipsis. */
export function tabTitle(name: string): string {
  return name.length > 25 ? name.substring(0, 24) + "\u2026" : name;
}

/** True when a tab with this label can be the tab of the agent. Claude Code may pad a title with spaces to tell two tabs apart. */
export function matchesTab(a: AgentInfo, label: string): boolean {
  const l = label.trimEnd();
  return [a.claudeName, a.name, a.autoName].some((n) => !!n && tabTitle(n).trimEnd() === l);
}

/**
 * The session in front: the one whose Claude tab is active, else the one the user last jumped to,
 * else the live session of this window that was active last.
 */
export function pickCurrent(agents: AgentInfo[], folders: string[], activeTabLabel: string | undefined, lastJumpedId?: string): AgentInfo | undefined {
  const here = agentsOfWindow(agents, folders);
  const pool = here.length ? here : agents;
  if (activeTabLabel) {
    const byTab = pool.find((a) => matchesTab(a, activeTabLabel));
    if (byTab) return byTab;
  }
  const jumped = lastJumpedId ? pool.find((a) => a.sessionId === lastJumpedId) : undefined;
  if (jumped) return jumped;
  const live = pool.filter((a) => a.live);
  return [...live].sort((a, b) => b.lastEventAt - a.lastEventAt)[0];
}

/** The id `step` rows after (or before, when negative) the current one, wrapping around. */
export function stepId(order: string[], currentId: string | undefined, step: 1 | -1): string | undefined {
  if (!order.length) return undefined;
  const i = currentId ? order.indexOf(currentId) : -1;
  if (i < 0) return step > 0 ? order[0] : order[order.length - 1];
  return order[(i + step + order.length) % order.length];
}
