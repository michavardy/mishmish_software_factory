// Session names and project choice. Pure functions.

export const MAX_NAME_WORDS = 5;

/** A name of at most five words, taken from Claude's own title or else from the first prompt. */
export function shortName(title: string, firstPrompt: string): string {
  const source = (title || firstPrompt || "").replace(/\s+/g, " ").trim();
  if (!source) return "New session";
  const words = source.split(" ").slice(0, MAX_NAME_WORDS);
  let name = words.join(" ").replace(/[\s,;:.\-–—]+$/, "");
  if (name.length > 48) name = name.slice(0, 47).trimEnd() + "…";
  return name;
}

/**
 * Picks the project a session belongs to.
 * `hits` maps a place under the projects folder (one or two path segments) to a weight.
 * A two-segment key counts as its own project only when that folder is a git repository
 * inside a parent that is not one ("university/note_sync"); otherwise the first segment is the project.
 */
export function pickProject(hits: ReadonlyMap<string, number>, isRepo: (relativeDir: string) => boolean): string {
  const totals = new Map<string, number>();
  for (const [key, weight] of hits) {
    const segs = key.split("/");
    let project = segs[0];
    if (segs.length > 1 && !isRepo(segs[0]) && isRepo(key)) project = key;
    totals.set(project, (totals.get(project) ?? 0) + weight);
  }
  let best = "";
  let bestWeight = 0;
  for (const [project, weight] of totals) {
    if (weight > bestWeight) {
      best = project;
      bestWeight = weight;
    }
  }
  return best;
}
