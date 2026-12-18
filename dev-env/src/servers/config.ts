// Reads the server list from config.yaml. Pure: text in, definitions and problems out.
import { parse } from "yaml";

export interface ServerDef {
  name: string;
  /** Command line typed into the terminal. */
  command: string;
  /** Folder the command runs in. */
  cwd?: string;
  port?: number;
  /** Address to open in a browser. Defaults to http://localhost:<port>. */
  url?: string;
  /** Start when VS Code starts. */
  autostart: boolean;
  env?: Record<string, string>;
}

export interface ParsedConfig {
  servers: ServerDef[];
  /** What is wrong with the file, in words a person can act on. */
  errors: string[];
}

export function parseConfig(text: string): ParsedConfig {
  const errors: string[] = [];
  let doc: any;
  try {
    doc = parse(text);
  } catch (e: any) {
    return { servers: [], errors: [`The file is not valid YAML: ${String(e?.message ?? e).split("\n")[0]}`] };
  }
  const list = doc?.servers;
  if (list === undefined || list === null) return { servers: [], errors: ['The file has no "servers" list.'] };
  if (!Array.isArray(list)) return { servers: [], errors: ['"servers" must be a list.'] };

  const servers: ServerDef[] = [];
  const seen = new Set<string>();
  list.forEach((raw: any, i: number) => {
    const where = `Server ${i + 1}${raw?.name ? ` (${raw.name})` : ""}`;
    if (!raw || typeof raw !== "object") return void errors.push(`${where}: must be a block with name and command.`);
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    const command = typeof raw.command === "string" ? raw.command.trim() : "";
    if (!name) return void errors.push(`${where}: "name" is missing.`);
    if (!command) return void errors.push(`${where}: "command" is missing.`);
    if (seen.has(name)) return void errors.push(`${where}: the name is used twice. Names must differ.`);
    let port: number | undefined;
    if (raw.port !== undefined && raw.port !== null) {
      port = Number(raw.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        errors.push(`${where}: "port" must be a number from 1 to 65535. The port is ignored.`);
        port = undefined;
      }
    }
    let env: Record<string, string> | undefined;
    if (raw.env && typeof raw.env === "object" && !Array.isArray(raw.env)) {
      env = {};
      for (const [k, v] of Object.entries(raw.env)) env[k] = String(v);
    }
    seen.add(name);
    servers.push({
      name,
      command,
      cwd: typeof raw.cwd === "string" && raw.cwd.trim() ? raw.cwd.trim() : undefined,
      port,
      url: typeof raw.url === "string" && raw.url.trim() ? raw.url.trim() : port ? `http://localhost:${port}` : undefined,
      autostart: raw.autostart === true,
      env,
    });
  });
  return { servers, errors };
}

export type ServerStatus = "stopped" | "starting" | "running" | "crashed" | "external";

export interface ServerRow extends ServerDef {
  status: ServerStatus;
  /** More about the status, for the tooltip. */
  detail?: string;
  /** True when this window holds the terminal of the server, so logs can be shown. */
  hasTerminal: boolean;
}

/**
 * The status of one server, from what is known about its terminal and its port.
 * `terminal`: "none", "alive" (command still runs) or "ended" (command finished, with its exit code when known).
 */
export function statusOf(terminal: "none" | "alive" | "ended", exitCode: number | undefined, hasPort: boolean, portOpen: boolean): { status: ServerStatus; detail: string } {
  if (terminal === "alive") {
    if (!hasPort) return { status: "running", detail: "Running. No port is set, so only the terminal is watched." };
    return portOpen ? { status: "running", detail: "Running. The port answers." } : { status: "starting", detail: "Started. Waiting for the port to answer." };
  }
  if (hasPort && portOpen) return { status: "external", detail: "The port answers, but the server was not started from this window." };
  if (terminal === "ended" && exitCode !== undefined && exitCode !== 0) return { status: "crashed", detail: `The command ended with exit code ${exitCode}.` };
  return { status: "stopped", detail: terminal === "ended" ? "The command ended." : "Stopped." };
}
