/** What the Session UX extension writes to ~/.claude/session-ux/sessions/<session id>.json. */
export type BandProcess = { pid: number; summary: string; command: string; ports: number[]; logPath?: string }

export type BandInfo = {
  name: string
  project: string
  status: string
  statusDetail?: string
  git?: { branch?: string; worktree?: string; repoUrl?: string; isGithub?: boolean; prUrl?: string; prNumber?: number }
  urls: string[]
  processes: BandProcess[]
}

declare module 'claude-code' {
  interface PluginState {
    'session-ux-band': { info: BandInfo | null }
  }
}
