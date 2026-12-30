# Moth

**A coding agent that works with any API key.** Use Anthropic, OpenAI, Google Gemini, OpenRouter, xAI, Groq, DeepSeek, Mistral or Together AI. Point it at your own endpoint, or run a local model with no key at all.

Moth reads, searches and edits your code, runs commands, and asks before it does anything you have not allowed. It runs in the terminal, in the browser and as a desktop app.

![Moth asking to approve an edit](assets/screenshot.png)

## Start

You need Node 22.6 or later.

```bash
npm install
npm run build
npm link
```

Add a key, then start Moth in a project folder:

```bash
moth key    # paste a key from any provider
moth        # terminal, or `moth app` for the app
```

Type `/model` to see every model your key can use. `/model` with part of a name searches the list.

## Use any API key

Moth recognizes most keys by how they begin. Name the provider for the others, as in `moth key deepseek`. In the app, paste the key on the start screen or in Settings. You can also set an environment variable.

| Provider | Name | Environment variable |
| --- | --- | --- |
| Anthropic | `anthropic` | `ANTHROPIC_API_KEY` |
| OpenAI | `openai` | `OPENAI_API_KEY` |
| Google Gemini | `gemini` | `GEMINI_API_KEY` |
| OpenRouter | `openrouter` | `OPENROUTER_API_KEY` |
| xAI | `xai` | `XAI_API_KEY` |
| Groq | `groq` | `GROQ_API_KEY` |
| DeepSeek | `deepseek` | `DEEPSEEK_API_KEY` |
| Mistral | `mistral` | `MISTRAL_API_KEY` |
| Together AI | `together` | `TOGETHER_API_KEY` |
| Ollama, LM Studio | `ollama`, `lmstudio` | None. Start the server and its models appear in `/model` |

You can save several keys and change model in the middle of a chat. For Claude you can also sign in without a key: `ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart`.

### Another provider

Any service with an OpenAI-compatible API works. Add it to `~/.moth/settings.json`, then run `moth key acme`:

```json
{
  "providers": {
    "acme": { "name": "Acme", "url": "https://api.acme.example/v1" }
  }
}
```

Set `"local": true` for a server that needs no key.

### What to expect

- The model must support tool calls. Small models often struggle with long tasks.
- Web search, PDF reading and cost estimates work with Claude models only.
- Keys are saved in `~/.moth/credentials.json`, readable only by you. Each one is sent only to its own provider, and so are your chats and their summaries. Changing model during a chat sends that chat to the new provider.
- Ollama's default context is small. Raise it to at least 32,000 tokens.
- The default model, Claude Opus 5.6, needs 30-day data retention on your Anthropic account.

## More ways to run it

```bash
moth -p "explain this repo"               # one reply, for scripts. Add --json for each step
moth -m openrouter/some/model             # choose a model for one chat
```

`npm run app` opens the desktop window. `npm run package` builds an installer for the system you run it on.

## Controls

| Key or command | What it does |
| --- | --- |
| `Shift+Tab` | Switch between asking first, allowing edits, planning only, and automatic |
| `Esc` | Stop. The chat keeps what was done so far |
| `@` | Mention a file |
| `/undo` | Undo the file edits from the last turn. Changes made by commands are not covered |
| `/changes` | See every file changed in this chat |
| `/compact` | Condense a long chat. This also happens by itself |
| `/help` | List everything else |

You can type while Moth works. The message joins the current turn.

## System prompt and personas

`/prompt` opens the system prompt. Edit it, save it, or restore the original. The app also shows the exact text a new chat receives.

A persona adds instructions to that prompt: Engineer, Architect, Reviewer, Teacher, Sprinter or Designer. Switch with `/persona`, edit any of them, or add your own.

To test a prompt on real tasks, run the evaluation. It calls the API, so it costs money.

```bash
npm run eval
node evals/run.ts --prompt my-prompt.md --runs 3
node evals/run.ts --model openai/some-model
```

## Memory

Moth saves lasting facts and preferences. `/memory` shows every entry, and you can add, edit or delete them. The agent does not receive the entries. It receives a short summary, and searches the full list when it needs one.

Finished chats are summarized into a log that updates as you work, so a new chat knows what happened before. You can turn memory off in Settings.

## Skills

Included: `/taste`, `/review`, `/security`, `/simplify`, `/debug`, `/test`, `/commit`, `/pr`, `/init` and `/new-skill`. Moth also loads one by itself when a request fits.

Add your own as `SKILL.md` files in `~/.moth/skills/<name>/` or a project's `.moth/skills/<name>/`.

`/taste` is a compact design guide based on [taste-skill](https://github.com/Leonxlnx/taste-skill) by Leonxlnx (MIT).

## Rules, hooks and MCP servers

These live in `~/.moth/settings.json`, or in a project's `.moth/settings.json`. A project's own file does nothing until you run `/trust`, because it can run commands.

```json
{
  "allow": ["bash(npm test)", "edit(src/**)"],
  "deny": ["bash(git push *)"],
  "hooks": {
    "afterTool": [{ "match": "edit", "run": "npx prettier --write src" }]
  },
  "mcp": {
    "docs": { "command": "npx", "args": ["-y", "some-mcp-server"] },
    "tracker": { "url": "https://example.com/mcp" }
  }
}
```

Hooks run at `sessionStart`, `beforeTool`, `afterTool` and `turnEnd`. Moth also reads `AGENTS.md` or `CLAUDE.md`.

## Safety

Moth asks before it edits files or runs commands that change things. It has no operating system sandbox, so an allowed command can do whatever your account can do. Use automatic mode only in a project you trust, or in a container.

The app listens only on your own computer, behind a private link.

## Work on Moth

```bash
npm run check    # types
npm test         # the harness, against a scripted API
```

`src/core` is the harness, `src/tui` the terminal, `src/web` and `src/server` the app, and `src/desktop` the window around it.
