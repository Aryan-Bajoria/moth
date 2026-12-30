import { z } from "zod";
import { matches, searchChats } from "../chats.ts";
import { addMemory, listMemories, removeMemory } from "../memory.ts";
import { listAgents, skillPrompt } from "../prompt.ts";
import { defineTool } from "./tool.ts";

export const plan = defineTool({
  name: "plan",
  description: "Show the user your list of steps. Send the whole list each time. Keep one step active while you work, and mark a step done as soon as it is.",
  input: z.object({ steps: z.array(z.object({ text: z.string(), status: z.enum(["pending", "active", "done"]) })).max(30) }),
  title: ({ steps }) => `Plan, ${steps.filter(({ status }) => status === "done").length} of ${steps.length} done`,
  async run({ steps }, { setTodos }) {
    setTodos(steps);
    return { content: "Updated.", text: steps.map(({ text, status }) => `${{ pending: "○", active: "◐", done: "●" }[status]} ${text}`).join("\n") };
  },
});

export const proposePlan = defineTool({
  name: "propose_plan",
  description: "In plan mode, show the user your finished plan and ask to start. Write it in Markdown: the approach, the files to change, and how you will check the result.",
  input: z.object({ plan: z.string() }),
  title: () => "Propose a plan",
  async run({ plan: detail }, { ask, setMode }) {
    const answer = await ask({
      kind: "plan",
      title: "Start on this plan?",
      detail,
      choices: [
        { id: "edit", label: "Start", hint: "Edits files freely, asks before commands" },
        { id: "ask", label: "Start and ask first", hint: "Asks before each edit and command" },
        { id: "no", label: "Keep planning" },
      ],
      allowText: true,
    });
    const [choice] = answer.choices;
    const note = answer.text ? ` The user said: ${answer.text}` : "";
    if (choice !== "edit" && choice !== "ask") return { content: `The user wants to keep planning.${note}`, text: detail };
    setMode(choice);
    return { content: `The user approved the plan. Plan mode is off, so start now.${note}`, text: detail };
  },
});

export const ask = defineTool({
  name: "ask",
  description: "Ask the user a question when only they can decide and the answer changes the work. Put the option you recommend first.",
  input: z.object({
    question: z.string(),
    options: z.array(z.object({ label: z.string(), hint: z.string().optional() })).min(2).max(6),
    multiple: z.boolean().optional().describe("Let the user pick more than one"),
  }),
  title: ({ question }) => question,
  async run({ question, options, multiple }, context) {
    const answer = await context.ask({
      kind: "question",
      title: question,
      choices: options.map((option, index) => ({ id: String(index), ...option })),
      multiple,
      allowText: true,
    });
    const picked = answer.choices.map((id) => options[Number(id)]?.label).filter(Boolean);
    const reply = [...picked, answer.text].filter(Boolean).join(". ");
    return reply ? `The user answered: ${reply}` : "The user skipped the question. Use your best judgment.";
  },
});

export const skill = defineTool({
  name: "skill",
  description: "Load the instructions of a skill from the list in your system prompt.",
  input: z.object({ name: z.string() }),
  title: ({ name }) => `Load the ${name} skill`,
  async run({ name }, { cwd }) {
    const text = skillPrompt(cwd, name);
    if (!text) throw new Error(`There is no skill called ${name}.`);
    return text;
  },
});

export const memory = defineTool({
  name: "memory",
  description:
    "Work with saved memories. save stores one sentence for later chats. search looks through full memories and summaries of past chats in this project. delete removes a memory by id.",
  input: z.object({
    action: z.enum(["save", "search", "delete"]),
    text: z.string().describe("The memory to save, the words to search for, or the id to delete"),
    everywhere: z.boolean().optional().describe("When saving, apply to every project and not only this one"),
  }),
  title: ({ action, text }) => ({ save: `Remember: ${text}`, search: `Search memory for ${text}`, delete: "Forget a memory" })[action],
  async run({ action, text, everywhere }, { cwd }) {
    if (action === "save") return `Saved as ${addMemory(text, everywhere ? "all" : cwd, "agent").id}.`;
    if (action === "delete") {
      if (!listMemories(cwd).some(({ id }) => id === text) || !removeMemory(text)) throw new Error(`There is no memory with id ${text}.`);
      return "Deleted.";
    }
    const words = text.toLowerCase().split(/\s+/).filter((word) => word.length > 2);
    const memories = listMemories(cwd).filter((item) => matches(item.text, words)).map((item) => `[${item.id}] ${item.text}`);
    const chats = searchChats(cwd, words).map((chat) => `${new Date(chat.updated).toISOString().slice(0, 10)} ${chat.title}\n${chat.summary}`);
    if (!memories.length && !chats.length) return "Nothing matches.";
    return [memories.length ? `Memories:\n${memories.join("\n")}` : "", chats.length ? `Past chats:\n${chats.join("\n\n")}` : ""].filter(Boolean).join("\n\n");
  },
});

export const task = defineTool({
  name: "task",
  description:
    "Hand a separate piece of work to a helper agent that cannot see this chat. It returns one final report. explore can only read. general can also edit and run commands. Several explore tasks can run at the same time.",
  input: z.object({
    title: z.string().describe("Three to six words"),
    prompt: z.string().describe("The goal, what you already know, and what to report back"),
    agent: z.string().default("explore").describe("explore, general, or an agent named in your system prompt"),
  }),
  parallel: ({ agent }) => agent === "explore",
  title: ({ title }) => title,
  async run({ prompt, agent }, { cwd, runAgent, callId }) {
    const names = ["explore", "general", ...listAgents(cwd).map(({ id }) => id)];
    if (!names.includes(agent)) throw new Error(`There is no agent called ${agent}. Choose from: ${names.join(", ")}.`);
    return runAgent(prompt, agent, callId);
  },
});
