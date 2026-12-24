# Assistant and MCP server

The assistant finds problems in your drone, explains the cause, and suggests parts that improve it. Open it with **Assistant** in the bottom bar. It reads the open project and never changes it.

## Ask a question

- "What is wrong with my drone?" lists each problem with its cause and fix. **Show in Workshop** selects the part.
- "Which parts would fix it?" and "How can I make it fly longer?" try motors, propellers, batteries and ESCs from the library on a copy of your build. A part is suggested only if it adds no problem and hides no missing data.
- "What if I use the MN3510 KV700?" shows the numbers before and after.
- "How long will it fly?", "Can it carry 200 g?", "How much does it cost?" and "Is it ready to fly?" use the app's own calculations.
- "Why does it shake?" lists the usual causes and the ones the checks can see in your build.
- "Why did my last flight end?" uses the latest recorded run.

It only answers about drones and this app.

## Built-in or a local AI model

**Built-in assistant** is free, works offline and has no AI model. It recognises common English questions and takes every number from the app. It can miss an unusual wording.

For freer conversation, or another language, install [Ollama](https://ollama.com) and download a model that supports tools. It then appears under **Answers from**. The app only contacts Ollama on this PC (`127.0.0.1:11434`) and leaves out its cloud models. A model can make mistakes: check important numbers with the built-in assistant.

## Use it from another AI app (MCP)

The MCP server gives apps such as Claude Desktop, Claude Code or Cursor the same read-only tools.

1. Install [Node.js](https://nodejs.org) 22.13 or newer.
2. In Blaze UAV, open **Settings → Assistant** and click **Copy**.
3. Paste it into the MCP settings of the AI app, then restart that app.
4. Ask it, for example, "Check my drone in Blaze UAV".

| Tool | What it does |
| --- | --- |
| `list_projects` | Lists your projects |
| `check_build` | Parts, numbers and every problem with its cause and fix |
| `explain_problem` | One problem, with parts that clear it |
| `suggest_improvements` | Parts for a goal: fix, flight time, thrust, lighter or cheaper |
| `try_part` | The effect of one part on a copy of the build |
| `find_parts` | Searches the component library |
| `recent_runs` | The latest flights and how each ended |
| `explain_term` | What a drone term means |

The server opens the database read-only, uses no network and reads the last saved version of a project. The AI app you connect may send what it reads to its own online service.

## Limits

- Hover current is an estimate. For the ready-made survey quad it gives 7.2 A, and the physics engine settles at 7.6 A. Hover time counts 80 % of the pack, only the motors and no wind.
- A thrust-to-weight of 2 is a rule of thumb, not a physical limit.
- When a new part does not state a value you typed for the old one, that value is kept and shown as "Assumed".
- A clean result is not proof that a real drone is safe to fly.
