import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { BandInfo } from '../types'

const info = atom({ plugin: 'session-ux-band', key: 'info' } as const, null)

export const register: Register = on => {
  let lastText = ''

  on('session.start', async ($, e, next) => {
    const result = await next(e)

    const load = async () => {
      try {
        const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
        if (home === undefined) return
        const id = await $.session.id()
        const file = `${home.replace(/\\/g, '/')}/.claude/session-ux/sessions/${id}.json`
        const text = await $.fs.read(file)
        if (text === lastText) return
        const parsed = JSON.parse(text) as BandInfo
        lastText = text
        await update($, info, () => parsed)
      } catch {
        // The extension has not written the file yet, or is half way through writing it.
      }
    }

    await load()
    $.clock.every(3000, load)

    return result
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, info)

    if (now === null || e.props.hasSurvey) {
      return next(e)
    }

    const { Box, Link, Text } = $.ui.resolve(e)
    const git = now.git
    const where = git?.worktree ? `${git.branch ?? ''} (worktree ${git.worktree})` : git?.branch
    const procs = now.processes.slice(0, 2)

    return (
      <Box gap="sm" flexWrap="wrap">
        <Text bold>{now.name}</Text>
        <Text dimColor>{now.project}</Text>
        {where ? <Text dimColor>{`branch ${where}`}</Text> : null}
        {git?.repoUrl ? <Link href={git.repoUrl} label={git.isGithub ? 'GitHub' : 'Remote'} /> : null}
        {git?.prUrl ? <Link href={git.prUrl} label={`PR #${git.prNumber ?? ''}`} /> : null}
        {now.urls.slice(0, 2).map(url => (
          <Link href={url} label={url.replace('http://', '')} />
        ))}
        {procs.map(p => (
          <Text dimColor>{`pid ${p.pid} ${p.summary}`}</Text>
        ))}
        {now.processes.length > procs.length ? <Text dimColor>{`+${now.processes.length - procs.length} more`}</Text> : null}
      </Box>
    )
  })
}
