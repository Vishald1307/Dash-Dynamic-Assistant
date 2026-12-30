# Dash

A small always-on-top island for Windows, in the style of Apple's Dynamic Island. It sits at the edge of the screen, opens when you move the mouse over it, and lets clicks pass through around it.

## Screenshots

All names and numbers in these pictures are made up.

| | |
|---|---|
| <img src="docs/claude.png" width="400" alt="Claude tab: running chats, usage limits and tokens per hour"> | <img src="docs/ask.png" width="400" alt="Ask Claude: a small chat with a model and effort menu"> |
| <img src="docs/work.png" width="400" alt="Work tab: next meeting, standup and a map of local services"> | <img src="docs/github.png" width="400" alt="Work tab: GitHub contributions"> |
| <img src="docs/prs.png" width="400" alt="PRs tab: pull requests grouped by feature"> | <img src="docs/tasks.png" width="400" alt="Tasks tab: each task with its stage"> |
| <img src="docs/apps.png" width="400" alt="Apps tab: last app, VPN and favourites"> | <img src="docs/notes.png" width="400" alt="Notes tab: a reminder counting down"> |
| <img src="docs/voice.png" width="400" alt="Voice tab: hands-free and spoken commands"> | <img src="docs/music.png" width="400" alt="Music tab: the song playing now"> |

## Tabs

| Tab | What it does |
|---|---|
| Claude | Running and earlier Claude Code chats, usage limits, permission questions, and a small chat with a model and effort menu |
| Tasks | A task board |
| PRs | GitHub and Bitbucket pull requests picked up from your chats, grouped by feature |
| Work | Next meetings, standup draft, GitHub contributions, and a map of your local services |
| Apps | Finds and opens any installed app, plus VPN and screenshots |
| Voice | Local speech to text, "Hey Dash" and hands-free commands |
| Notes | Notes, to-dos and reminders |
| Music | What is playing now, with controls |

## Start

You need Windows 10 or 11, Node.js, Git, and Claude Code for the Claude features.

```powershell
npm install
npm start
```

Dash runs without any settings. To add your own, copy `config.example.js` to `private/config.js` and edit it. Git ignores the `private` folder, so your email, repo folders and service names stay on your laptop. A file such as `private/prompts/standup.md` replaces the prompt with the same name.

## Extra parts

- **Claude chats:** add the scripts in `hooks/` to your Claude Code settings: `dash-hook.js` for session events, `permission.js` for `PermissionRequest`, and `statusline.js` for the status line.
- **Music, voice and window control:** these use Python scripts in `helper/`, which expect a virtual environment at `helper/.venv`. The speech models go in `helper/models`. Neither is included here, and there is no installer for them yet.

## Privacy

- The local server listens only on `127.0.0.1:47800`.
- Speech is turned into text on your laptop.
- Notes, tasks and other data are saved in `%APPDATA%\dash`, not in this folder.
- Dash is hidden from screen sharing until you turn that off.
