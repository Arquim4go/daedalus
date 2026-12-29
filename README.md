<a id="readme-top"></a>

<div align="center">
  <br />
  <a href="https://github.com/Arquim4go/daedalus">
    <img src="./src/assets/theme-icons/elite-pure-black.png" alt="Daedalus Logo" width="144" />
  </a>

  <h1>DAEDALUS</h1>

  <p>
    <strong>Command your own squad of AI coding agents from one Pure Black cockpit.</strong>
    <br />
    Run multiple isolated Claude Code accounts, Codex (GPT), and other CLIs side by side on the same project — with quota failover, mobile remote control, and your own Cloudflare sync.
  </p>

  <p>
    <a href="./README.md">English</a> · <a href="./README.pt-BR.md">Português (BR)</a> · <a href="./README.zh-CN.md">中文</a>
  </p>

  <p>
    <a href="https://github.com/Arquim4go/daedalus/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/Arquim4go/daedalus?style=flat-square&color=111111" /></a>
    <a href="https://github.com/Arquim4go/daedalus/blob/main/LICENSE"><img alt="License" src="https://img.shields.io/github/license/Arquim4go/daedalus?style=flat-square&color=111111" /></a>
    <a href="https://github.com/Arquim4go/daedalus/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/Arquim4go/daedalus?style=flat-square&color=111111" /></a>
  </p>

  <p>
    <a href="https://github.com/Arquim4go/daedalus/releases/latest/download/daedalus.exe"><img alt="Download Windows" src="https://img.shields.io/badge/Download_Windows-daedalus.exe-f97316?style=for-the-badge&logo=windows&logoColor=white" /></a>
    <a href="https://github.com/Arquim4go/daedalus/releases/latest/download/daedalus-mobile.apk"><img alt="Download Android APK" src="https://img.shields.io/badge/Download_Android-daedalus--mobile.apk-16a34a?style=for-the-badge&logo=android&logoColor=white" /></a>
  </p>

  <p>
    <a href="https://github.com/Arquim4go/daedalus/releases">Download</a> ·
    <a href="https://github.com/Arquim4go/daedalus/issues/new?labels=bug">Report Bug</a> ·
    <a href="./SECURITY.md">Security</a> ·
    <a href="./docs/PRIVACY.md">Privacy</a> ·
    <a href="./docs/SYNC_PROTOCOL.md">Sync Protocol</a>
  </p>
</div>

<div align="center">
  <img src="./src/assets/home-bg.png" alt="Daedalus — Dark Fantasy Multi-Agent Cockpit" width="820" />
</div>

---

## Built for Real Multi-Account Parallelism

Most wrappers expect one terminal and one account. **Daedalus** is built for running an entire party of agents at the same time on the same codebase:

- **Multiple Claude Code Accounts Simultaneously** — Create isolated Claude profiles (`claude-2`, `claude-3`, `claude-4`...) in one click via `CLAUDE_CONFIG_DIR`. Every account keeps its own login, session history, and quota bar without stepping on the others.
- **Claude + Codex (GPT) + More, Side by Side** — Split panes, sub-tabs, and isolated Git worktrees let you assign backend to one Claude, UI to another, and code review or refactoring to Codex — all inside one persistent workspace.
- **Orchestrator & Automatic Quota Failover** — Pool your accounts under the Orchestrator so workers automatically fail over when one account hits a rate limit or usage ceiling, while keeping account email and live usage visible.
- **Pure Black OLED Identity** — Zero theme bloat. Pitch-black `#000000` UI paired with monochrome Bayer-dithered dark-fantasy pixel art and selectable RPG class avatars.
- **Daedalus Remote (External Access via Cloudflare Tunnel, LAN, Tailscale & Android APK / PWA)** — Monitor `Orq X/Y` progress, account emails, transcripts, generated files, and steer live terminals or Orchestrator chats from your phone over 4G/5G **without a VPN** via built-in Cloudflare Tunnel (`cloudflared` + `CF-Connecting-IP` brute-force protection). Installable as a **PWA** or via the native **Android APK** (`mobile/`) with a built-in QR Code scanner and release update check.
- **Native Voice & Dictation (`Ctrl+E` + TTS)** — Built-in microphone dictation (`Ctrl+E` or composer mic button) into chat or focused terminals, plus optional text-to-speech reply narration under **Preferences → Voice & Dictation**.
- **Native Git Control, Todo List & Custom CSS Themes** — Integrated Git source control and per-project Todo checklist in the right sidebar, custom `.css` theme import in **Preferences → Appearance**, and **Discord Rich Presence**.
- **Your Own Cloudflare Sync** — Optional sync of projects and preferences using your own Cloudflare Workers + KV endpoint (`docs/SYNC_PROTOCOL.md`).

---

## RPG Class Avatars

Choose your avatar during Quick Setup or anytime in **Preferences → Account**:

<table align="center">
  <tr>
    <td align="center"><img src="./src/assets/avatars/archmage.png" width="96" alt="Archmage" /><br /><sub><b>Archmage</b></sub></td>
    <td align="center"><img src="./src/assets/avatars/knight.png" width="96" alt="Knight" /><br /><sub><b>Knight</b></sub></td>
    <td align="center"><img src="./src/assets/avatars/rogue.png" width="96" alt="Rogue" /><br /><sub><b>Rogue</b></sub></td>
    <td align="center"><img src="./src/assets/avatars/necromancer.png" width="96" alt="Necromancer" /><br /><sub><b>Necromancer</b></sub></td>
  </tr>
</table>

---

## Supported Agents & CLIs

Missing CLIs can be installed, updated, or pointed to a custom path directly from Daedalus, and any extra CLI (including isolated Claude accounts) can be added under **Preferences → Custom Agents**:

| | Agent | CLI | Highlights |
|:-:|---|---|---|
| <img src="./src/assets/claude-code.png" width="24" height="24" alt="" /> | **Claude Code** | `claude` | Multi-account isolation (`CLAUDE_CONFIG_DIR`), session resume, usage cards |
| <img src="./src/assets/codex.png" width="24" height="24" alt="" /> | **Codex** | `codex` | Multi-account usage bars, session resume, Claude ↔ Codex handoff |
| <img src="./src/assets/antigravity.png" width="24" height="24" alt="" /> | **Antigravity** | `agy` | Quota & usage cards |
| <picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/agents/copilot-dark.svg" /><img src="./docs/assets/agents/copilot-light.svg" width="24" height="24" alt="" /></picture> | **GitHub Copilot CLI** | `copilot` | Native PTY pane |
| <picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/agents/cursor-dark.svg" /><img src="./docs/assets/agents/cursor-light.svg" width="24" height="24" alt="" /></picture> | **Cursor** | `cursor-agent` | Session resume |
| <picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/agents/opencode-dark.png" /><img src="./docs/assets/agents/opencode-light.png" width="24" height="24" alt="" /></picture> | **OpenCode** | `opencode` | Session resume & GSD state plugin |
| <img src="./src/assets/kiro.svg" width="24" height="24" alt="" /> | **Kiro CLI** | `kiro-cli` | Native PTY pane |
| <picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/agents/kimi-dark.svg" /><img src="./docs/assets/agents/kimi-light.svg" width="24" height="24" alt="" /></picture> | **Kimi Code** | `kimi` | Native PTY pane & usage card |
| <picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/agents/grok-dark.svg" /><img src="./docs/assets/agents/grok-light.svg" width="24" height="24" alt="" /></picture> | **Grok Build** | `grok` | Native PTY pane |
| <picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/agents/shell-dark.svg" /><img src="./docs/assets/agents/shell-light.svg" width="24" height="24" alt="" /></picture> | **Shell / WSL** | `pwsh` / `bash` / `wsl.exe` | Same pane & sub-tab model |

---

## Orchestration, Context & Shared Tooling

- **Orchestrator & Playbooks**: A lead agent delegates units of work to Claude and Codex workers running in parallel — optionally in isolated Git worktrees, with account pooling and automatic quota failover. Workers write `result.md` and `diff.patch` while keeping full transcripts on disk, so the lead's context stays lean.
- **Keep Context Across Restarts & Agents**: Sessions resume after a restart, **Recent chats** reopens conversations per working directory, and **Claude ↔ Codex handoff** transfers a locally redacted context packet between agents without manual copy-paste.
- **Unified MCP, Skills & Graphify**: Manage MCP servers across Claude Code, Codex, Cursor, OpenCode, and Antigravity from one tab (backed up and written atomically), browse shared Skills, and serve a live project code graph to agents via Graphify MCP.
- **Worktrees, Diffs & PR Review**: Built-in Git panel, conflict/merge analyzer, and read-only AI Pull Request review using your local `gh` CLI.

<p align="center">
  <img src="./docs/assets/orchestration/daedalus-orchestration-flow.jpg" alt="Daedalus Orchestration Flow" width="860" />
</p>

---

## Core Concepts

| Concept | Meaning |
|---|---|
| **Group** | A collection of projects that opens, collapses, and suspends together. |
| **Project** | A saved working context: terminals, layout, accent color, and local state. |
| **Container** | The visible frame of an open project. Closing it hides the view without killing PTYs. |
| **Pane** | A terminal, chat, or content view inside a container. |
| **Sub-tab** | An independent agent or shell session nested inside the same pane. |
| **PTY** | The real native backend process, alive independently of UI layout changes. |

---

## Stack & Install

- **Stack:** React, TypeScript, Vite, Zustand, `xterm.js` + Rust, Tauri 2, `portable-pty`, SQLite
- **Platforms:** Windows (primary — NSIS `.exe` & `.msi` installers) and Linux

> [!NOTE]
> Local Windows builds are currently unsigned, so Windows Defender may occasionally flag `daedalus.exe` as a heuristic false positive due to spawning child PTY processes. Verify you are running your own build or an official release from this repository.

### Run from Source

```bash
git clone https://github.com/Arquim4go/daedalus.git
cd daedalus
npm install
npm run app
```

### Build Windows Installer

```bash
npm run tauri build
```

### Build Android APK (`mobile/`)

```bash
cd mobile
npm install
npx cap sync android
cd android && ./gradlew assembleDebug
```

---

<div align="center">
  <sub>Maintained by <a href="https://github.com/Arquim4go">Arquimago</a> · Licensed under <a href="./LICENSE">AGPL-3.0</a></sub>
</div>
