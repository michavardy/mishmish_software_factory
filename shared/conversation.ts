// Turns the lines of a Claude Code transcript into the whole conversation, in order: what was asked, what the agent
// thought, what it said, every tool call with its full input, and every result in full.
// No vscode or fs imports: unit tests feed it lines, and the Dev Env transcript tab feeds it a growing file.
import { describeTool } from "./transcript";

export type EntryKind = "prompt" | "thought" | "reply" | "tool" | "result" | "error";

export interface Entry {
  kind: EntryKind;
  at: number;
  /** One line that says what the entry is. */
  title: string;
  /** The full text. Empty for a thought that Claude Code did not record. */
  body: string;
  /** True for the work of a sub-agent. */
  side?: boolean;
}

/** Longer blocks are cut, so one huge file read cannot freeze the tab. */
export const MAX_BLOCK = 200_000;

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content == null ? "" : JSON.stringify(content, null, 2);
  return content
    .map((c: any) => (typeof c === "string" ? c : c?.type === "text" ? String(c.text ?? "") : c?.type === "image" ? "[image]" : JSON.stringify(c, null, 2)))
    .join("\n");
}

function seconds(ms: unknown): string {
  return typeof ms === "number" && ms > 0 ? ` for ${ms < 10_000 ? (ms / 1000).toFixed(1) : Math.round(ms / 1000)} s` : "";
}

/** A tool call in one line, with what it was pointed at. */
function callLine(name: string, input: any): string {
  const s = (v: unknown) => (typeof v === "string" ? v : "");
  if (name === "Read") return `Read ${s(input?.file_path)}`;
  if (name === "Glob" || name === "Grep") return `${name} ${s(input?.pattern)}${input?.path ? ` in ${s(input.path)}` : ""}`;
  if (name === "Agent" || name === "Task") return `Sub-agent: ${s(input?.description) || s(input?.prompt).slice(0, 80)}`;
  return describeTool(name, input);
}

/** Reads a transcript line by line. It remembers the tool calls, so a result can say what it answers. */
export class Conversation {
  private tools = new Map<string, string>();

  /** The entries of one line of the transcript. Most lines (settings, request records) give none. */
  feed(raw: string): Entry[] {
    if (!raw) return [];
    let e: any;
    try {
      e = JSON.parse(raw);
    } catch {
      return []; // the last line of a live transcript can be half written
    }
    if (e?.type !== "user" && e?.type !== "assistant") return [];
    const at = e.timestamp ? Date.parse(e.timestamp) || 0 : 0;
    const side = e.isSidechain ? true : undefined;
    const content = e.message?.content;
    const out: Entry[] = [];
    const add = (kind: EntryKind, title: string, body: string) => out.push({ kind, at, title, body, side });

    if (e.type === "user") {
      if (typeof content === "string") {
        if (content.trim()) add("prompt", e.isMeta ? "Added by Claude Code" : "Prompt", content);
        return out;
      }
      for (const b of Array.isArray(content) ? content : []) {
        if (b?.type === "tool_result") {
          const what = this.tools.get(b.tool_use_id) ?? "a tool call";
          add(b.is_error ? "error" : "result", `${b.is_error ? "Failed" : "Result"}: ${what}`, textOf(b.content));
        } else if (b?.type === "text" && String(b.text ?? "").trim()) add("prompt", e.isMeta ? "Added by Claude Code" : "Prompt", String(b.text));
      }
      return out;
    }

    for (const b of Array.isArray(content) ? content : []) {
      if (b?.type === "thinking") {
        const text = String(b.thinking ?? "").trim();
        add("thought", text ? "Thought" : `Thought${seconds(e.thinkingDurationMs)} (not recorded)`, text);
      } else if (b?.type === "redacted_thinking") add("thought", "Thought (not recorded)", "");
      else if (b?.type === "text" && String(b.text ?? "").trim()) add(e.isApiErrorMessage ? "error" : "reply", e.isApiErrorMessage ? "API error" : "Reply", String(b.text));
      else if (b?.type === "tool_use") {
        const what = callLine(String(b.name), b.input);
        this.tools.set(b.id, what);
        add("tool", what, JSON.stringify(b.input ?? {}, null, 2));
      }
    }
    return out;
  }
}

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function clock(at: number): string {
  if (!at) return "";
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

/** One entry as HTML. Prompts, thoughts and replies are open; tool calls and results are folded, with the full text inside. */
export function entryHtml(e: Entry): string {
  let body = e.body;
  if (body.length > MAX_BLOCK) body = `${body.slice(0, MAX_BLOCK)}\n\n[cut here: ${body.length - MAX_BLOCK} more characters are in the transcript file]`;
  const cls = `e ${e.kind}${e.side ? " side" : ""}`;
  const head = `<span class="at">${clock(e.at)}</span><span class="what">${esc(e.title)}</span>${e.side ? '<span class="tag">sub-agent</span>' : ""}`;
  if (!body) return `<div class="${cls} empty"><div class="head">${head}</div></div>`;
  if (e.kind === "tool" || e.kind === "result" || e.kind === "error") {
    const lines = body.split("\n").length;
    return `<details class="${cls}"><summary class="head">${head}<span class="size">${lines} line${lines === 1 ? "" : "s"}</span></summary><pre>${esc(body)}</pre></details>`;
  }
  return `<div class="${cls}"><div class="head">${head}</div><pre>${esc(body)}</pre></div>`;
}
