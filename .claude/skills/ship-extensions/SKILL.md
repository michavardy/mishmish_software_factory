---
name: ship-extensions
description: Ship a change to the session_ux or dev-env VS Code extension in this repository - bump the version, check, rebuild, reinstall into VS Code, update the README, commit, push to GitHub and publish the .vsix files as a release. Use right after a feature or fix is added to either extension or to shared/, or when the user says "ship", "release", "reinstall the extensions" or "push the extensions".
---

# Ship the extensions

This repository holds two VS Code extensions, `session_ux/` and `dev-env/`, and code both use in `shared/`.
A change is not finished until the new build runs in the user's VS Code and is on GitHub.
Do every step below, in order, after you add a feature or fix. Stop and report if a step fails; do not skip it.

## 1. Decide which extensions changed

| Changed files | Ship |
| --- | --- |
| `session_ux/**` (including `session_ux/band/**`, the box above the Claude prompt) | `session_ux` |
| `dev-env/**` | `dev-env` |
| `shared/**` | both |

## 2. Bump the version

In the `package.json` of each extension you ship, raise `version`: the last number for a fix, the middle number for a new feature.
If you changed `session_ux/band/**`, raise `version` in `session_ux/band/.claude-plugin/plugin.json` too.

## 3. Check

```
npm run typecheck
npm test
```

Add or update a test in `test/` for new logic in `shared/` or in `dev-env/src/webview/render.ts`.
For a change to how the panel looks, run `npm run preview` and look at `docs/preview.html` in a browser.
For a change to the prompt box, run `claude plugin validate session_ux/band`.

## 4. Rebuild and reinstall

```
node scripts/build.mjs --package --install            # both
node scripts/build.mjs --package --install dev-env    # one of them
```

This builds, makes the `.vsix` and installs it into VS Code with `code --install-extension --force`.
When you ship only one extension, still run `npm run package` afterwards if the other `.vsix` is missing, because the release needs both files.
The new build runs only after the window reloads: tell the user to run "Developer: Reload Window". You cannot do that for them.

## 5. Update the README

`README.md` is what other people install from. Keep it true:

- Add the new feature to the list of what its extension does. Describe what the user sees, not the code.
- Update the settings and commands tables when you add, rename or remove one.
- Update the install section when the requirements or the steps change.
- When the server manager gains or changes a config field, update `example.config.yaml` and the field table in the README together. Never commit a `config.yaml`: it is each user's own list.

## 6. Commit, push and release

```
git add -A
git commit -m "<what changed, in one line>"
git push
npm run release
```

`npm run release` uploads both `.vsix` files to a GitHub release named after the two versions, using `gh`.
The remote is `github.com/michavardy/mishmish_software_factory`. If `gh` is missing or not signed in, say so and stop; do not sign in for the user.
If `git push` asks for a password, push with gh's credentials:
`git -c "credential.helper=!gh auth git-credential" push`.

## 7. Report

Tell the user: which extensions and versions were shipped, the link to the release, and that they must reload the window.
Say plainly if a step did not run.
