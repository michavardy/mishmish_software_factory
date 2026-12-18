// The Servers section inside the side panel: draws the list and sends button presses to the extension.
import type { ServersModel } from "../servers/render";
import { renderServers } from "../servers/render";

declare function acquireVsCodeApi(): { postMessage(m: unknown): void };
const vscode = acquireVsCodeApi();
const root = document.getElementById("root")!;
let lastHtml = "";

window.addEventListener("message", (e: MessageEvent) => {
  if (e.data?.type !== "servers") return;
  const html = renderServers(e.data.model as ServersModel);
  // Drawing only on change keeps the spinner from restarting.
  if (html === lastHtml) return;
  lastHtml = html;
  root.innerHTML = html;
});

root.addEventListener("click", (e) => {
  const target = e.target as HTMLElement;
  const link = target.closest<HTMLElement>("a[data-url]");
  if (link) {
    e.preventDefault();
    vscode.postMessage({ type: "openUrl", url: link.dataset.url });
    return;
  }
  const act = target.closest<HTMLElement>("[data-act]");
  if (!act || (act as HTMLButtonElement).disabled) return;
  e.preventDefault();
  vscode.postMessage({ type: act.dataset.act, name: act.closest<HTMLElement>("tr.server")?.dataset.name });
});

vscode.postMessage({ type: "ready" });
