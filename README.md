# Its2Pawan AI Builder

**Describe it. Generate it. Ship it.**

Its2Pawan AI Builder turns a plain-English prompt into a complete, downloadable
project — a Paper Minecraft plugin, a Discord bot in JavaScript or Python, a web
app, or a Chrome extension. No snippets, no half-finished scaffolding: a full
project you can edit in the browser, checkpoint, roll back, and download as a zip.

Built by [Its2Pawan](https://github.com/Its2Pawan) ·
[its2pawan.us.ci](https://its2pawan.us.ci)

![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=node.js&logoColor=white)
![Vanilla JS](https://img.shields.io/badge/frontend-vanilla%20JS-f7df1e?style=flat-square&logo=javascript&logoColor=black)
![No dependencies](https://img.shields.io/badge/dependencies-zero-brightgreen?style=flat-square)
![License: MIT](https://img.shields.io/badge/license-MIT-blue?style=flat-square)
![Made by Its2Pawan](https://img.shields.io/badge/made%20by-Its2Pawan-black?style=flat-square)

---

## Why Its2Pawan AI Builder?

Most "AI code generators" hand you a single file and wish you luck. Its2Pawan AI
Builder runs an **autonomous build loop**: it plans the project structure,
generates every file, streams a live build log to your browser, and keeps going
until the project is complete or it hits a real error. You watch it build, then
you own the result — every file, editable in place.

It also works **fully offline in local template mode**: with no AI API key
configured, built-in generators still produce complete, runnable starter
projects for all five project types. Add an AI provider key and the same loop
generates from your prompt with a real model instead.

## Features

- 🤖 **Autonomous build loop** — prompt in, complete project out, with a live
  streaming build log (polled every 800 ms) so you see every step.
- 🧩 **5 project generators**
  - **Paper Plugin** (Java) — commands, listeners, `config.yml`, `plugin.yml`,
    ready to compile for Paper/Purpur servers.
  - **Discord Bot — JavaScript** — discord.js slash commands (`/ping`, `/help`
    and whatever you ask for), event handlers, clean structure.
  - **Discord Bot — Python** — discord.py cogs and slash commands, async-first.
  - **Web App** — responsive HTML/CSS/JS sites and tools, no build step needed.
  - **Chrome Extension** — Manifest V3 popup, content scripts, load-unpacked ready.
- 🏠 **Local template mode vs AI provider mode** — zero-config local generators,
  or plug in any OpenAI-compatible AI API (`AI_API_KEY`, `AI_BASE_URL`,
  `AI_MODEL`) for prompt-driven generation. The UI badge always shows which
  mode the server is running in.
- 📝 **In-browser code editor** — file tree, multi-file tabs, line numbers with
  synced scrolling, `Ctrl+S` to save, dirty-tab indicators.
- ⏪ **Checkpoints & rollback** — snapshot a project before risky edits and roll
  back to any checkpoint in one click.
- ⬇️ **One-click download** — the whole project as a zip, ready to run or deploy.
- 🔐 **Accounts & auth** — register/login with secure session cookies; guest mode
  lets visitors look around before signing up.
- 🪙 **Credits & plans** — generation costs credits; balances and plan tiers are
  tracked per user and shown in the header. Out of credits returns a clear
  `402` instead of a silent failure.
- 🗂️ **Project management** — rename, duplicate, delete, reopen any past build.
- ⚡ **Zero dependencies** — vanilla JS frontend, Node.js standard library only.
  Nothing to install, nothing to audit, starts instantly.

## Quick Start

Requires **Node.js 18 or newer**. No `npm install` needed — there are no
dependencies.

```bash
# 1. Clone
git clone https://github.com/Its2Pawan/its2pawan-ai-builder.git
cd its2pawan-ai-builder

# 2. Run (local template mode, no API key required)
node server.js

# 3. Open
# http://localhost:3000
```

To enable AI-powered generation, set your provider key before starting:

```bash
AI_API_KEY=your-key-here \
AI_BASE_URL=https://api.openai.com/v1 \
AI_MODEL=gpt-4o-mini \
node server.js
```

Run the end-to-end smoke test (boots its own server on port 4599 with a
throwaway data directory, registers a user, generates projects, verifies
checkpoints, rollback, zip download and credit deduction):

```bash
node scripts/test.js
```

## Environment Variables

| Variable      | Default            | Description                                                                 |
| ------------- | ------------------ | --------------------------------------------------------------------------- |
| `PORT`        | `3000`             | Port the HTTP server listens on.                                            |
| `DATA_DIR`    | `./data`           | Directory where users, projects, files and checkpoints are stored.         |
| `AI_API_KEY`  | _(unset)_          | API key for the AI provider. When unset, the server runs in local template mode. |
| `AI_BASE_URL` | `https://api.openai.com/v1` | Base URL of any OpenAI-compatible chat API.                        |
| `AI_MODEL`    | _(provider default)_ | Model name sent to the AI provider, e.g. `gpt-4o-mini`.                   |
| `ADMIN_KEY`   | _(unset)_          | Secret key that unlocks admin-only operations. Keep it private; never commit it. |

> Never commit real keys. Pass them through your shell, your host's environment
> settings, or a local `.env` file that stays out of git.

## API Reference

All endpoints return JSON. Authenticated endpoints use the session cookie set by
register/login. Generation endpoints return `402` when the user is out of credits.

| Method | Endpoint                              | Description                                              |
| ------ | ------------------------------------- | -------------------------------------------------------- |
| `GET`  | `/api/health`                         | Server status and mode (`local` template or `ai`).       |
| `GET`  | `/api/me`                             | Current user: `username`, `credits`, `plan`, `guest`.    |
| `POST` | `/api/auth/register`                  | Create an account `{ username, password }`.              |
| `POST` | `/api/auth/login`                     | Log in `{ username, password }`.                         |
| `POST` | `/api/auth/logout`                    | End the session.                                         |
| `GET`  | `/api/plans`                          | Available plans with credits and features.               |
| `GET`  | `/api/projects`                       | List the current user's projects.                        |
| `POST` | `/api/projects`                       | Create + generate a project `{ name, type, prompt }` → `201`. |
| `GET`  | `/api/projects/:id`                   | One project with `files`, `checkpoints`, `status`.       |
| `GET`  | `/api/projects/:id/logs`              | Build log lines and current build `status`.              |
| `POST` | `/api/projects/:id/generate`          | (Re)generate a project `{ prompt, type }`.               |
| `GET`  | `/api/projects/:id/file?path=`        | Read one file's `content`.                               |
| `PUT`  | `/api/projects/:id/file`              | Save one file `{ path, content }`.                       |
| `POST` | `/api/projects/:id/checkpoint`        | Snapshot the project `{ label }`.                        |
| `POST` | `/api/projects/:id/rollback`          | Restore a snapshot `{ checkpointId }`.                   |
| `POST` | `/api/projects/:id/rename`            | Rename the project `{ name }`.                           |
| `POST` | `/api/projects/:id/duplicate`         | Copy the project.                                        |
| `DELETE` | `/api/projects/:id`                 | Delete the project.                                      |
| `GET`  | `/api/projects/:id/download`          | Download the project as a `.zip`.                        |

Project `type` is one of: `paper-plugin`, `discord-js`, `discord-py`, `web-app`,
`chrome-extension`. Build `status` moves through `running` → `done` or `error`;
the frontend polls `/logs` every 800 ms until it settles.

## Architecture

```
its2pawan-ai-builder/
├── server.js            # HTTP server + API routes (Node stdlib only)
├── src/                 # Generators, auth, credits, storage, build loop
├── public/
│   ├── index.html       # Landing + builder workspace (SEO meta, OG tags)
│   ├── style.css        # Monochrome terminal UI
│   └── app.js           # Vanilla JS frontend: state, editor, polling
├── scripts/
│   └── test.js          # End-to-end smoke test (child-process server)
└── data/                # Runtime data (DATA_DIR): users, projects, checkpoints
```

- **Frontend** — a single vanilla-JS app. It loads health/me/projects/plans on
  boot, renders type cards and plan cards, drives the generate flow, polls build
  logs into a terminal view, and provides the tabbed editor with line numbers.
- **Backend** — Node.js standard library HTTP server. It owns auth sessions,
  credit accounting, project storage under `DATA_DIR`, the autonomous build
  loop, and zip packaging for downloads.
- **Generators** — one per project type. In local template mode they emit
  complete starter projects deterministically; in AI mode the loop sends your
  prompt to the configured OpenAI-compatible provider and writes the returned
  files, logging progress as it goes.
- **Checkpoints** — full project snapshots stored alongside the project, so
  rollback is a restore, not a reconstruction.

## Plans & Credits

Every generation costs credits, and each plan includes a credit allowance —
the header always shows your remaining balance. Plan details are served live
from `GET /api/plans`, so what you see in the UI is what the server enforces.

**Note on payments:** online payment/checkout is **not** wired up yet. There is
no fake checkout and no card is ever collected by this app. Plan upgrades are
handled manually for now — contact Its2Pawan to upgrade.

## Security

- Passwords are never stored or logged in plain text; sessions use cookies.
- Secrets (`AI_API_KEY`, `ADMIN_KEY`) come from environment variables only and
  are never sent to the browser.
- File read/write endpoints are scoped to the owning user's project directory;
  paths outside the project are rejected.
- Admin operations require the `ADMIN_KEY` secret; without it they stay locked.
- Generated projects are plain source files — review code before running it,
  exactly as you would with any generated or downloaded project.
- Found a security issue? Please report it privately via
  [github.com/Its2Pawan](https://github.com/Its2Pawan) instead of a public issue.

## Links

- 🐙 GitHub: [github.com/Its2Pawan](https://github.com/Its2Pawan)
- 🌐 Website: [its2pawan.us.ci](https://its2pawan.us.ci)

## License

MIT © [Its2Pawan](https://github.com/Its2Pawan). Use it, fork it, build with it —
credit appreciated.
