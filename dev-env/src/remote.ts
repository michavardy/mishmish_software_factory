// Remote Control is Claude Code's own way to drive a session on this computer from the phone app or claude.ai/code.
// Claude Code reads one user setting that turns it on for every session. This file reads and flips that setting.
import * as fs from "fs";
import * as path from "path";
import { CLAUDE_DIR } from "../../shared/store";

const SETTINGS = path.join(CLAUDE_DIR, "settings.json");
const KEY = "remoteControlAtStartup";

/** What to type in a session to turn Remote Control on for that session alone. */
export const REMOTE_COMMAND = "/remote-control";

/** The settings text with Remote Control for all sessions on or off. Every other setting is kept. Throws on text that is not a JSON object. */
export function withRemoteControl(text: string, on: boolean): string {
  const s = text.trim() ? JSON.parse(text) : {};
  if (!s || typeof s !== "object" || Array.isArray(s)) throw new Error("the settings file is not a JSON object");
  if (on) s[KEY] = true;
  else delete s[KEY];
  return JSON.stringify(s, null, 2) + "\n";
}

/** True when Claude Code is set to turn Remote Control on in every session. */
export function isRemoteControlOn(): boolean {
  try {
    return JSON.parse(fs.readFileSync(SETTINGS, "utf8"))?.[KEY] === true;
  } catch {
    return false;
  }
}

export function setRemoteControl(on: boolean): void {
  const before = fs.existsSync(SETTINGS) ? fs.readFileSync(SETTINGS, "utf8") : "";
  const after = withRemoteControl(before, on);
  fs.mkdirSync(CLAUDE_DIR, { recursive: true });
  const tmp = `${SETTINGS}.${process.pid}.dev-env.tmp`;
  fs.writeFileSync(tmp, after);
  try {
    fs.renameSync(tmp, SETTINGS);
  } catch {
    fs.writeFileSync(SETTINGS, after);
    fs.rmSync(tmp, { force: true });
  }
}
