# Virtual Office

A pixel-art office for your AI coding agents. Every Claude Code and Codex session you've used recently gets a desk:

- **Working**: sits at the desk typing, with a bubble showing the tool it's using (`Bash`, `Edit`, `exec`, ...).
- **Needs you**: a `?` bubble when Codex is waiting for an approval, or when a Claude tool has been running for over a minute (often a permission prompt).
- **Finished**: stands next to the desk waving with `! done` until you reply.
- **Idle**: after 20 minutes it goes to the lounge couch and falls asleep.

Office life on top of that:

- **Coffee runs**: when a tool has been running for 20+ seconds, the agent walks to the coffee bar (its monitor keeps glowing) and heads back as soon as the tool finishes.
- **Gossip**: finished agents chat with teammates in the corridor or at the water cooler, with speech bubbles.
- **Desk visits and stretches**: working agents now and then drop by a teammate's desk or stand up to stretch.
- **The boss**: `xai` works in the glass corner office. Every time you send a prompt to a Claude Code or Codex session, the boss walks to that agent's desk and hands it over in a gold speech bubble showing the start of your prompt, and the agent answers "on it!". Several prompts in a row are delivered one after another. When there's nothing to deliver, the boss does a random floor round every 3-5 minutes ("ETA?", "nice work!", "wake up!") in a plain bubble. Change `BOSS_NAME` in `public/office.js` to rename.

**Reporting to the boss.** When an agent finishes a task it walks to the boss office, stands in front of the desk and reports the first line of its final reply; the boss answers and the agent goes back to its desk. Agents that finish together queue up and report one at a time. Every report is kept in the side panel under Boss’s inbox (the last 20, saved in your browser).

**Interns (helper agents).** When a session sends out helpers, each one walks in as a small intern with a yellow visitor badge, stands in front of its parent's desk with a bubble showing its current tool, then says "done!" and walks out when it finishes. Hover an intern to see what it's working on; the parent's card in the side panel lists its working helpers.

- Claude Code: subagents from the Agent tool (`~/.claude/projects/<project>/<session>/subagents/`).
- Codex: helper sessions that name a parent thread, such as guardian safety reviews and spawned agents.

**Desks and decor.** Desks are named by team and number (Claude #1, Codex #2, ...); the side panel shows each one's project folder. The room is an IT office: dual monitors that glow while an agent works, RGB keyboards, PC towers, server racks, a live sprint board (one sticky per session: To do = idle, Doing = working, Done = finished) and a wall TV dashboard showing how many agents are busy and how many are waiting on you.

The side panel lists every session with its project, model, current tool, your last prompt and the agent's last reply. The browser tab shows how many agents are waiting on you.

## Run

Needs Node.js 18+ and nothing else (no `npm install`).

```
npm start
```

Then open http://127.0.0.1:4317. On Windows you can also double-click `start-office.cmd`.

## How it works

`server.js` reads the logs both tools already write and serves the office on localhost only:

- Claude Code: `~/.claude/projects/*/*.jsonl`
- Codex: `~/.codex/sessions/YYYY/MM/DD/*.jsonl` (titles from `~/.codex/session_index.jsonl`)

It only reads the end of each recent log, never writes to them, and refuses requests that don't come from `localhost`/`127.0.0.1`, because the logs hold your conversations.

## Settings (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `4317` | Port to serve on |
| `ACTIVE_HOURS` | `8` | Sessions touched within this many hours get a desk |
| `IDLE_MINUTES` | `20` | A finished agent moves to the lounge after this |
| `CLAUDE_PROJECTS_DIR` | `~/.claude/projects` | Claude Code log folder |
| `CODEX_HOME` | `~/.codex` | Codex home folder |

Each team has 6 desks; the 6 most recently active sessions per tool are shown.
