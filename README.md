# Virtual Office

A pixel-art office for your AI coding agents. Every Claude Code and Codex session you've used recently gets a desk:

- **Working**: sits at the desk typing, with a bubble showing the tool it's using (`Bash`, `Edit`, `exec`, ...).
- **Needs you**: a `?` bubble when Codex is waiting for an approval, or when a Claude tool has been running for over a minute (often a permission prompt).
- **Finished**: stands next to the desk waving with `! done` until you reply.
- **Idle**: after 20 minutes it goes to the lounge couch and falls asleep.

Office life on top of that:

- **Coffee runs**: when a tool has been running for 20+ seconds, the agent walks to the coffee bar (its monitor keeps glowing) and heads back as soon as the tool finishes.
- **Unlimited coffee**: the coffee bar is free and bottomless. Finished and idle agents, the boss and resting interns all drop by for a cup, and the chalkboard on the bar counts the cups poured today.
- **Christmas season** (December 1 to January 6): Christmas trees with blinking lights and presents, a garland along the wall, snow falling outside the windows, Santa hats for everyone (elf hats for your agent team, a gold pom-pom for the boss), holiday sweaters and holiday small talk. Add `?theme=xmas` to the URL to turn it on any time, or `?theme=none` to turn it off.
- **Gossip**: finished agents chat with teammates in the corridor or at the water cooler, with speech bubbles.
- **Desk visits and stretches**: working agents now and then drop by a teammate's desk or stand up to stretch.
- **The boss**: you. The boss is named after the login of whoever runs the office (`xai.bandala` becomes `xai`); set `BOSS_NAME` to choose another name. The boss works in the glass corner office. Every time you send a prompt to a Claude Code or Codex session, the boss walks to that agent's desk and hands it over in a gold speech bubble showing the start of your prompt, and the agent answers "on it!". Several prompts in a row are delivered one after another. When there's nothing to deliver, the boss does a random floor round every 3-5 minutes ("ETA?", "nice work!", "wake up!") in a plain bubble.

**Reporting to the boss.** When an agent finishes a task it walks to the boss office, stands in front of the desk and reports the first line of its final reply; the boss answers and the agent goes back to its desk. Agents that finish together queue up and report one at a time. Every report is kept in the side panel under Boss’s inbox (the last 20, saved in your browser).

**Interns (helper agents).** Every helper a session sent out in the last 8 hours has a seat in the **AI AGENTS INTERN** room along the bottom of the office (Claude interns on the left, Codex interns on the right), with its role and "for Claude #1" under its desk. While a helper works, it gets up, walks through the doorway to its parent's desk and stands there with a bubble showing its current tool. When it finishes it says "done!" and goes back to its seat, so finished helpers stay visible like the main agents. Up to 6 seats per team; working helpers come first, then the most recent. Hover an intern to see what it did; the parent's card says how many finished helpers are in the intern room.

**AI agent team (your own agents).** Every agent you define in `~/.claude/agents/*.md` (for example requirement-analyst, planner, architect, developer, code-reviewer, tester, documentation-writer) gets a permanent desk with its name in the **AI AGENT TEAM** room at the bottom, up to 8 agents. Agents whose description says "stage N" are ordered by stage. When one of them runs in any Claude Code session, its monitor lights up, it shows its current tool, and the desk says which agent it works for ("working for Claude #1"). When it finishes it says "done!" and the desk shows when and for whom it last ran. Runs of these agents go to their own desks, not to the intern room. Hover a team member for its description and last task. Set `CLAUDE_AGENTS_DIR` to read agents from another folder.

- Claude Code: subagents from the Agent tool (`~/.claude/projects/<project>/<session>/subagents/`).
- Codex: helper sessions that name a parent thread, such as guardian safety reviews and spawned agents.

**Desks and decor.** Desks are named by team and number (Claude #1, Codex #2, ...); the side panel shows each one's project folder. The room is an IT office: dual monitors that glow while an agent works, RGB keyboards, PC towers, server racks, a live sprint board (one sticky per session: To do = idle, Doing = working, Done = finished) and a wall TV dashboard showing how many agents are busy and how many are waiting on you.

The side panel lists every session with its project, model, current tool, your last prompt and the agent's last reply. The browser tab shows how many agents are waiting on you.

**Alerts.** Tick **Desktop alerts** at the top of the side panel to get a notification when an agent finishes ("Claude #1 finished: ...") or needs your approval, while the office tab is in the background; your browser asks for permission once. Tick **Sound** for a short chime on the same events, even when the tab is open. Both choices are remembered.

**Resume a session.** Each card has a **Copy resume command** button. It copies the command that reopens that session in a terminal, in its project folder:

- Claude Code: `cd "<project>"; claude --resume <session id>`
- Codex: `cd "<project>"; codex resume <session id>`

On Windows the command is written for PowerShell / Windows Terminal; on macOS and Linux it uses `cd '<project>' && ...`.

## Install on any laptop or PC

The office reads the Claude Code and Codex sessions of whoever is signed in on that computer, from their own home folder. Nothing to configure.

1. Install **Node.js 18 or newer** from https://nodejs.org (check with `node --version`).
2. Get the code:
   ```
   git clone https://github.com/xaibandala/virtual-office.git
   cd virtual-office
   ```
   or download the ZIP from GitHub (Code > Download ZIP) and unzip it. There is no `npm install` step: it has no dependencies.
3. Start it:
   - **Windows**: double-click `start-office.cmd` (starts the server and opens the browser).
   - **Any system**: `npm start`, then open http://127.0.0.1:4317.

Keep that window open while you use the office. To update later: `git pull` in the folder, then restart it.

When it starts, the server prints the boss name and which AI tools it found on the computer, for example:

```
Virtual Office is open at http://127.0.0.1:4317
  Boss: xai (from your login name; set BOSS_NAME to change it)
  AI tools on this computer:
    [shown]   Claude Code
    [shown]   Codex
    [not yet] Cursor
```

The same list is at the bottom of the side panel. Only Claude Code and Codex appear in the office; other tools are listed so you know they were found.

### Start automatically

- **Windows**: double-click `install-autostart.cmd`. The office then starts hidden every time you sign in, and starts right away too. Double-click `uninstall-autostart.cmd` to undo it (this also stops the running office).
- **macOS / Linux**: add a login job, for example with `crontab -e`:
  ```
  @reboot cd /path/to/virtual-office && node server.js
  ```

Starting it twice is harmless: the second copy sees the port is taken and exits.

## How it works

`server.js` reads the logs both tools already write and serves the office on localhost only:

- Claude Code: `~/.claude/projects/*/*.jsonl`
- Codex: `~/.codex/sessions/YYYY/MM/DD/*.jsonl` (titles from `~/.codex/session_index.jsonl`)

It only reads the end of each recent log, never writes to them, and refuses requests that don't come from `localhost`/`127.0.0.1`, because the logs hold your conversations.

## Settings (environment variables)

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `4317` | Port to serve on |
| `BOSS_NAME` | first part of your login name | Name of the boss in the corner office |
| `CLAUDE_AGENTS_DIR` | `~/.claude/agents` | Folder of your own agents that get a desk in the AI agent team room |
| `ACTIVE_HOURS` | `8` | Sessions touched within this many hours get a desk |
| `IDLE_MINUTES` | `20` | A finished agent moves to the lounge after this |
| `CLAUDE_PROJECTS_DIR` | `~/.claude/projects` | Claude Code log folder |
| `CODEX_HOME` | `~/.codex` | Codex home folder |

Set a variable for one run with `PORT=4400 npm start` (macOS/Linux) or `set PORT=4400 && npm start` (Windows Command Prompt).

Each team has 6 desks; the 6 most recently active sessions per tool are shown.
