import { ask, memory, plan, proposePlan, skill, task } from "./chat.ts";
import { edit, read, write } from "./files.ts";
import { find, search } from "./search.ts";
import { bash, bashOutput } from "./shell.ts";
import type { Tool } from "./tool.ts";

export const builtInTools: Tool[] = [read, find, search, edit, write, bash, bashOutput, task, skill, memory, plan, proposePlan, ask];

const exploreTools: Tool[] = [read, find, search];
const agentTools: Tool[] = [...exploreTools, edit, write, bash, bashOutput, skill];

/** Tools for a helper agent. A custom agent can narrow them with a comma-separated `tools` line. */
export function toolsForAgent(agent: string, allowed?: string): Tool[] {
  if (agent === "explore") return exploreTools;
  const names = allowed?.split(",").map((name) => name.trim());
  return names ? agentTools.filter(({ name }) => names.includes(name)) : agentTools;
}
