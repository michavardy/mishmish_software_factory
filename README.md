# mishmish software factory

Two VS Code extensions for people who run several [Claude Code](https://claude.com/claude-code) sessions at once.

- **Session UX** works out what each Claude Code session is about: a short name, its project, git branch, GitHub links and running processes. It shows this for the current session above the Claude prompt and in the status bar.
- **Dev Env** adds a side panel that lists every session as an agent in one table, grouped by project. It also has a server manager that starts, stops and watches your local servers from one list.

![The Agents table of Dev Env](docs/preview.png)

## Install

You need VS Code 1.90 or newer, the Claude Code extension, and `git`.
The pull request link also needs the [GitHub command line tool](https://cli.github.com) (`gh`), signed in with `gh auth login`. Everything else works without it.

### From a release

1. Open the [latest release](https://github.com/michavardy/mishmish_software_factory/releases/latest) and download the two `.vsix` files.
2. Install Session UX first, because Dev Env depends on it. Replace the file names with the ones you downloaded:

   ```
   code --install-extension session-ux-0.1.5.vsix
   code --install-extension dev-env-0.10.0.vsix
   ```

   You can also use "Extensions: Install from VSIX…" from the VS Code command palette.
3. Run "Developer: Reload Window" from the command palette.

With `gh` you can do steps 1 and 2 in a terminal:

```
gh release download --repo michavardy/mishmish_software_factory --pattern "*.vsix"
code --install-extension session-ux-*.vsix
code --install-extension dev-env-*.vsix
```

### From source

You need Node 22 or newer.

```
git clone https://github.com/michavardy/mishmish_software_factory
cd mishmish_software_factory
npm install
npm run reinstall
```

`npm run reinstall` builds both extensions and installs them into VS Code. Reload the window afterwards.
If you use [pixi](https://pixi.sh), `pixi run reinstall` does the same and brings its own Node and `gh`.

### Uninstall

Run "Session UX: Remove the box above the Claude prompt" first, then uninstall both extensions from the Extensions view.
The shared data is in `~/.claude/session-ux`; delete that folder to remove it.

## Session UX

For every Claude Code session on your machine, Session UX finds:

| What | How it is found |
| --- | --- |
| Name | Claude's own title for the session, cut to five words. A name you give always wins. |
| Project | The folder in your projects folder that the session reads and edits most. It can differ from the folder the session was started in. |
| Branch and worktree | `git` in the project folder. |
| GitHub link | The remote of the repository. |
| Pull request | `gh pr view` for the branch, when `gh` is installed and signed in. |
| Processes | Programs the session started that are still running, with their process id and a short description. |
| Web app address | Ports that those processes listen on. |

Where you see it:

- **Above the Claude prompt.** A row with the name, project, branch, links and processes of that session. It appears in sessions started after the install.
- **In the status bar.** The session of the Claude tab in front. Click it to rename the session, change its project, mark it high priority, or open its links, logs and outputs.

### How the row above the prompt works

VS Code does not let one extension draw inside another, so the row is a small Claude Code mod that Session UX installs.
On first start Session UX copies the mod to `~/.claude/session-ux/band` and adds that folder to `CLAUDE_CODE_PLUGIN_DIRS` in the `env` block of `~/.claude/settings.json`.
It saves a copy of your settings as `settings.json.session-ux.bak` before the first change.
To turn the row off, set `sessionUx.promptBox` to false or run "Session UX: Remove the box above the Claude prompt".

### Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `sessionUx.projectsDir` | `projects` in your home folder | Folder that holds your projects. |
| `sessionUx.recentHours` | 12 | A closed session still shows while its last activity is younger than this. |
| `sessionUx.promptBox` | true | Show the row above the Claude prompt. |
| `sessionUx.ghPath` | empty | Path to `gh`. Leave empty to search for it. |

### Commands

- Session UX: Show session details
- Session UX: Rename session
- Session UX: Change project of session
- Session UX: Install the box above the Claude prompt
- Session UX: Remove the box above the Claude prompt

## Dev Env

Click the factory icon in the activity bar. The drawer is titled Dev Env and has one foldable section, Agents.
Each row is one Claude Code session.

| Column | What it shows |
| --- | --- |
| Status | Spinner: working. Pulsing blue: the turn is over, but a background job it started (a long command, a monitor, a sub-agent) still runs; when the job ends Claude carries on, and the dot turns green when it finishes. Flashing yellow: the agent needs something from you. Red: broken (an API error, or it stopped in the middle of a task). Green: finished within the last minute. Grey ring: idle. Hover for details. |
| Star | Click to mark high priority. The star turns yellow, and Prune keeps the agent. |
| Name | The name from Session UX. Double-click to change it. Clear it to go back to the automatic name. |
| Branch | A tag icon, a phone icon, a bin icon, then the git branch, and the worktree when the session works in one. Click the tag to pick another project from a list, or type a new name and press + to add a project that has no folder. The tag is blue when you chose the project yourself. Click the phone to continue the session on your phone, and the bin to archive it (both below). |
| Web app | Address and port of a web app the session serves. |
| GitHub | The GitHub mark opens the repository. A pull request of the branch shows next to it as a link. |
| Process | Process id and a short description. Hover for the full command. |
| Logs | Opens the output of a process that the session started in the background. |
| Output | "transcript" opens the agent's whole conversation in a tab (below). "N files" opens a page with the images and HTML files the session wrote. |

Rows are grouped by project, as Session UX found it. Projects and rows keep their place: nothing moves when a status changes or a star is set, and a new project or session is added at the end. Click a project to fold it. Drag a row onto another project to move the agent there.

### The transcript of an agent

Click "transcript" in the Output column to see everything an agent did, in order, in one tab:
each prompt, each thought, each reply, every tool call with its full input, and every result in full.
Tool calls and results are folded; click one to open it. The tab follows the agent while it works.
The boxes at the top hide the thoughts or the tool calls, and "Open session" brings up the session's Claude Code tab to carry it on by hand.
This also works for sessions that another program runs without a window, such as `claude -p`.

Thoughts show only when Claude Code recorded them. By default it saves a thought as an empty block, and the tab then says "Thought for 3 s (not recorded)".
To have them recorded, set `"showThinkingSummaries": true` in `~/.claude/settings.json`, or start a headless agent with `--thinking-display summarized`. What is recorded is a summary of the thinking, not every word.

Another program can open a transcript with the link `vscode://mishmish.dev-env/transcript?session=<session id>`.

### The session in front, and jumping between sessions

The row of the Claude Code session that is in front in this window is marked with a translucent bar.
Click a row to bring that session to the front with the cursor in its prompt. A closed session opens in a tab.

| Keys | What happens |
| --- | --- |
| Ctrl+B then Down (Cmd+B then Down on a Mac) | Go to the next session in the table. |
| Ctrl+B then Up (Cmd+B then Up on a Mac) | Go to the previous session in the table. |
| Ctrl+B then N (Cmd+B then N on a Mac) | Open a new Claude Code session with the cursor in its prompt. |
| Ctrl+B then Delete (Cmd+B then Delete on a Mac) | Archive the marked session, like its bin icon. |
| Ctrl+B then T (Cmd+B then T on a Mac) | Open the transcript of the marked session. |

The session's tab comes to the front and the cursor lands in its prompt, so you can keep typing.
The keys follow the order of the table, skip folded projects, and wrap around at the ends.
They step through the sessions that were started in the folders of this window, and open a closed one in a tab.
They work everywhere except in a text editor and in a terminal, where Ctrl+B keeps its usual job.
If the selection or the keys misbehave, `~/.claude/session-ux/dev-env.log` records each tab change and each jump.
To use other keys, search for "Dev Env:" in "Preferences: Open Keyboard Shortcuts".

### Continuing on your phone

Claude Code's Remote Control lets the Claude phone app, or claude.ai/code, drive a session that runs on this computer. The computer and VS Code must stay on, and it needs a paid Claude plan signed in with `/login`.

- The phone icon in a row brings that session to the front and copies `/remote-control`. Press Ctrl+V, then Enter, in the prompt. Claude Code accepts this command only from the session's own prompt, so Dev Env cannot send it for you.
- The phone button in the title of the Agents section turns Remote Control on or off for all sessions. It sets `remoteControlAtStartup` in `~/.claude/settings.json` and keeps every other setting. While it is on, the phone icons in the rows are blue.

### Archiving a session

The bin icon, or Ctrl+B then Delete on the marked row, closes the session's Claude Code tab in this window and takes the row off the list.
Nothing is deleted: the conversation stays in Claude Code's own session history.
A message with an Undo button shows for a few seconds. After that, the session comes back to the list when you open it from Claude Code's history and send it a prompt.
Dev Env asks first when the session is still working, because closing the tab stops the work.
Dev Env cannot set Claude Code's own "Archive" mark, so the session still shows in Claude Code's Sessions list until you archive it there too.

### Prune: closing the idle agents

The **Prune** button above the table closes every agent that is doing nothing and has no star: grey ring (idle) or green (just finished).
Each of them is archived as above: its tab in this window is closed and its row leaves the list. Nothing is deleted.
Agents that are working, wait for a background job, need you or are broken stay, and so does every agent with a star.
A project heading shows a smaller "close N idle" button that does the same for that project only.
The button in the title of the Agents section and the command "Dev Env: Prune" do the same as the button above the table.
A message with an Undo button puts the rows back on the list.
Another program can do it with the link `vscode://mishmish.dev-env/close-idle`, or `vscode://mishmish.dev-env/close-idle?project=<project name>` for one project.

### Server manager

The Dev Env drawer has a second foldable section, Servers. It runs the servers you list in a YAML file, each in its own VS Code terminal.

![The Servers section](docs/servers.png)

**Set it up.** Run "Dev Env: Edit server config" (or click the gear in the title bar of the section). The first time, this copies [example.config.yaml](example.config.yaml) to `config.yaml` in the `.dev-env` folder of your home folder and opens it. Replace the example servers with your own and save; Dev Env reads the file again on every save.

```yaml
servers:
  - name: web
    cwd: C:\Users\me\projects\my-app\web
    command: npm run dev
    port: 3000
    autostart: true
```

| Field | Meaning |
| --- | --- |
| `name` | Shown in the list. Must be unique. |
| `command` | Typed into the terminal, in your default shell. |
| `cwd` | Folder the command runs in. Optional. |
| `port` | Port the server listens on. Optional, but needed to tell "starting" from "running". |
| `url` | Address to open in a browser. Default: `http://localhost:<port>`. |
| `autostart` | `true` to start the server when VS Code starts. Default: `false`. |
| `env` | Extra environment variables. Optional. |

**Use it.**

| In the list | What it does |
| --- | --- |
| Status dot | Grey ring: stopped. Spinner: started, port not answering yet. Green: running. Red: the command ended with an error. Green ring: the port answers, but the server was started outside this window. |
| Port, Link | The port number, and a link that opens the address in your browser. |
| ▶ / ■ | Start or stop. Stopping closes the terminal of the server. |
| ↻ | Restart. |
| logs | Shows the terminal of the server. |

The title bar of the section has buttons to start all, stop all, reload the config and edit it.

**At startup** Dev Env starts the servers marked `autostart: true`, and those that were running in this window before it was reloaded. A server whose port already answers, or that another VS Code window runs, is not started a second time. Turn this off with the setting `devEnv.startServersOnStartup`.

| Setting | Default | Meaning |
| --- | --- | --- |
| `devEnv.serversConfig` | `.dev-env/config.yaml` in your home folder | Path to the server list. |
| `devEnv.startServersOnStartup` | true | Start servers when VS Code starts. |

Reloading or closing the window stops the servers it runs, because they live in its terminals.

## How the two fit together

Session UX scans `~/.claude/sessions` and the transcripts in `~/.claude/projects` every two seconds and writes the result to `~/.claude/session-ux/state.json`.
Dev Env reads that file. What you change in either place (name, project, priority) is saved in `~/.claude/session-ux/overrides.json`.
Nothing leaves your machine except the `gh pr view` call to GitHub.

## Limits

- The process list is read with PowerShell on Windows and with `ps` and `lsof` on macOS and Linux. It was tested on Windows only.
- A permission prompt is detected for file edits. A command that waits for permission looks the same as a command that runs, so it shows as working.
- A log link needs a process that Claude started in the background, because only those write their output to a file.
- The row above the prompt needs a Claude Code version that supports mods.
- The server manager knows that a command ended only when the terminal has shell integration (VS Code 1.93 or newer, with PowerShell, bash, zsh or fish). Without it, a server with no port shows as running until you stop it.

## Develop

```
npm run typecheck      # check types
npm test               # unit tests
npm run preview        # write docs/preview.html, the Agents table with sample data
npm run scan-once      # print what the scanner finds on this machine
npm run reinstall      # build, package and install both extensions
npm run release        # publish the .vsix files as a GitHub release
```

Layout:

- `shared/` reads sessions, transcripts, git and processes. Both extensions use it.
- `session_ux/` is the scanner, the status bar and, in `band/`, the row above the prompt.
- `dev-env/` is the side panel. `src/webview/` is the HTML and TypeScript of the table.
- `.claude/skills/ship-extensions/` tells Claude Code how to ship a change: bump the version, check, reinstall, update this README, push and release.

## License

MIT
