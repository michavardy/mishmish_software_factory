// Installs the row above the Claude prompt: a Claude Code mod that this extension ships in its "band" folder.
// Claude Code loads every folder named in CLAUDE_CODE_PLUGIN_DIRS, which it reads from the env block of ~/.claude/settings.json.
import * as fs from "fs";
import * as path from "path";
import { CLAUDE_DIR, DATA_DIR } from "../../shared/store";

export const BAND_DIR = path.join(DATA_DIR, "band");
const SETTINGS = path.join(CLAUDE_DIR, "settings.json");
const BACKUP = path.join(CLAUDE_DIR, "settings.json.session-ux.bak");
const KEY = "CLAUDE_CODE_PLUGIN_DIRS";

type Settings = Record<string, any>;

/** Pure: the settings with our folder added to the list, or the same object when it is there already. */
export function withBand(s: Settings, dir: string, sep = path.delimiter): Settings {
  const list = String(s.env?.[KEY] ?? "").split(sep).filter(Boolean);
  if (list.includes(dir)) return s;
  return { ...s, env: { ...(s.env ?? {}), [KEY]: [...list, dir].join(sep) } };
}

/** Pure: the settings without our folder. */
export function withoutBand(s: Settings, dir: string, sep = path.delimiter): Settings {
  const list = String(s.env?.[KEY] ?? "").split(sep).filter(Boolean);
  if (!list.includes(dir)) return s;
  const rest = list.filter((d) => d !== dir);
  const env = { ...s.env };
  if (rest.length) env[KEY] = rest.join(sep);
  else delete env[KEY];
  const next = { ...s, env };
  if (!Object.keys(env).length) delete next.env;
  return next;
}

function readSettings(): Settings | undefined {
  if (!fs.existsSync(SETTINGS)) return {};
  try {
    return JSON.parse(fs.readFileSync(SETTINGS, "utf8"));
  } catch {
    return undefined; // a settings file we cannot read is left alone
  }
}

function save(before: Settings, after: Settings): boolean {
  if (after === before) return false;
  if (fs.existsSync(SETTINGS) && !fs.existsSync(BACKUP)) fs.copyFileSync(SETTINGS, BACKUP);
  fs.mkdirSync(CLAUDE_DIR, { recursive: true });
  fs.writeFileSync(SETTINGS, JSON.stringify(after, null, 2) + "\n");
  return true;
}

/** Copies the mod next to the shared data and names it in the settings. Returns true when the settings changed. */
export function installPromptBox(extensionPath: string): boolean {
  fs.cpSync(path.join(extensionPath, "band"), BAND_DIR, { recursive: true });
  const s = readSettings();
  if (!s) throw new Error(`Cannot read ${SETTINGS}`);
  return save(s, withBand(s, BAND_DIR));
}

export function removePromptBox(): boolean {
  const s = readSettings();
  if (!s) throw new Error(`Cannot read ${SETTINGS}`);
  const changed = save(s, withoutBand(s, BAND_DIR));
  fs.rmSync(BAND_DIR, { recursive: true, force: true });
  return changed;
}
