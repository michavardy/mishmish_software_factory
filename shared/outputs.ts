// Builds one page that shows the images and HTML pages a session produced.
import * as fs from "fs";
import * as path from "path";
import { pathToFileURL } from "url";
import { OUTPUTS_DIR } from "./store";

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

export function outputPage(name: string, files: string[]): string {
  const items = files
    .map((f) => {
      const url = esc(pathToFileURL(f).href);
      const label = esc(path.basename(f));
      const isImage = /\.(png|jpe?g|gif|webp|svg)$/i.test(f);
      const body = isImage ? `<a href="${url}"><img src="${url}" alt="${label}" loading="lazy"></a>` : `<a class="page" href="${url}">Open page</a>`;
      return `<figure>${body}<figcaption title="${esc(f)}">${label}</figcaption></figure>`;
    })
    .join("\n");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(name)}: outputs</title>
<style>
body{font:14px system-ui,sans-serif;margin:24px;background:#1e1e1e;color:#ddd}
h1{font-size:18px;font-weight:600}
main{display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:16px}
figure{margin:0;padding:10px;background:#2a2a2a;border-radius:8px}
img{max-width:100%;border-radius:4px;background:#fff}
figcaption{margin-top:6px;font-size:12px;color:#aaa;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
a{color:#6cb6ff}.page{display:block;padding:36px 0;text-align:center;border:1px dashed #555;border-radius:4px;text-decoration:none}
</style></head><body><h1>${esc(name)}: ${files.length} output${files.length === 1 ? "" : "s"}</h1><main>
${items}
</main></body></html>`;
}

const written = new Map<string, string>();

/** Writes the page when the list of files changed, and returns its path. Returns undefined when there is nothing to show. */
export function writeOutputPage(sessionId: string, name: string, files: string[]): string | undefined {
  const existing = files.filter((f) => fs.existsSync(f));
  if (!existing.length) return undefined;
  const file = path.join(OUTPUTS_DIR, `${sessionId}.html`);
  const key = name + "\n" + existing.join("\n");
  if (written.get(sessionId) !== key || !fs.existsSync(file)) {
    fs.mkdirSync(OUTPUTS_DIR, { recursive: true });
    fs.writeFileSync(file, outputPage(name, existing));
    written.set(sessionId, key);
  }
  return file;
}
