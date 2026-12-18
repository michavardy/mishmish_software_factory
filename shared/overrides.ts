// Lays the user's own choices over a state. Pure.
// The panel uses it to show a change at once, before the scanner has written the next state.
import type { Overrides, State } from "./types";

export function applyOverrides(state: State, overrides: Overrides): State {
  const agents = state.agents.map((a) => {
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
