// Lays the user's own choices over a state. Pure.
// The panel uses it to show a change at once, before the scanner has written the next state.
import type { Overrides, SessionOverride, State } from "./types";

/** Closing the tab of a session can still write a line or two to its transcript. Those do not count as using it again. */
const ARCHIVE_GRACE_MS = 10_000;

/** True while an archived session stays hidden: it was archived and nothing happened in it since. */
export function isArchived(override: SessionOverride | undefined, lastEventAt: number): boolean {
  return !!override?.archivedAt && lastEventAt <= override.archivedAt + ARCHIVE_GRACE_MS;
}

export function applyOverrides(state: State, overrides: Overrides): State {
  const shown = state.agents.filter((a) => !isArchived(overrides.sessions[a.sessionId], a.lastEventAt));
  const agents = shown.map((a) => {
    const o = overrides.sessions[a.sessionId] ?? {};
    return {
      ...a,
      name: o.name || a.autoName,
      nameIsUser: !!o.name,
      project: o.project || a.autoProject,
      projectIsUser: !!o.project,
      priority: !!o.priority,
    };
  });
  const projects = [...new Set([...state.projects, ...overrides.extraProjects, ...agents.map((a) => a.project)])].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );
  return { ...state, agents, projects };
}

/**
 * The agents that "Close idle agents" closes: those that do nothing (idle, or finished a moment ago) and have no star.
 * A working agent, one that waits for a job or for the user, and a broken one all stay.
 */
export function idleToClose<T extends { status: string; priority: boolean }>(agents: T[]): T[] {
  return agents.filter((a) => (a.status === "idle" || a.status === "done") && !a.priority);
}
