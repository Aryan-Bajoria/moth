import { listFiles } from "./tools/search.ts";

const refresh = 10_000;
const cache = new Map<string, { time: number; files: Promise<string[]> }>();

const projectFiles = (cwd: string) => {
  const saved = cache.get(cwd);
  if (saved && Date.now() - saved.time < refresh) return saved.files;
  const files = listFiles(cwd, new AbortController().signal);
  cache.set(cwd, { time: Date.now(), files });
  return files;
};

/** Ranks a match in the file name above one in the folders, and short paths above long ones. */
function score(path: string, query: string): number {
  const lower = path.toLowerCase();
  const name = lower.slice(lower.lastIndexOf("/") + 1);
  if (name.startsWith(query)) return path.length;
  if (name.includes(query)) return 1000 + path.length;
  if (lower.includes(query)) return 2000 + path.length;
  let index = 0;
  for (const char of query) {
    index = lower.indexOf(char, index) + 1;
    if (!index) return Infinity;
  }
  return 3000 + path.length;
}

export async function suggestFiles(cwd: string, query: string, limit = 8): Promise<string[]> {
  const files = await projectFiles(cwd);
  return files
    .map((path) => ({ path, rank: score(path, query.toLowerCase()) }))
    .filter(({ rank }) => rank < Infinity)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map(({ path }) => path);
}
