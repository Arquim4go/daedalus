<a id="readme-top"></a>

<div align="center">
  <br />
  <a href="https://github.com/Arquim4go/daedalus">
    <img src="./src/assets/theme-icons/elite-pure-black.png" alt="Logo do Daedalus" width="144" />
  </a>

  <h1>DAEDALUS</h1>

  <p>
    <strong>Comande seu próprio esquadrão de agentes de código em um único cockpit Pure Black.</strong>
    <br />
    Rode várias contas isoladas do Claude Code, Codex (GPT) e outros CLIs lado a lado no mesmo projeto — com failover de cota, controle remoto pelo celular e sync próprio no Cloudflare.
  </p>

  <p>
    <a href="./README.md">English</a> · <a href="./README.pt-BR.md">Português (BR)</a> · <a href="./README.zh-CN.md">中文</a>
  </p>

  <p>
    <a href="https://github.com/Arquim4go/daedalus/releases"><img alt="Última versão" src="https://img.shields.io/github/v/release/Arquim4go/daedalus?style=flat-square&color=111111" /></a>
    <a href="https://github.com/Arquim4go/daedalus/blob/main/LICENSE"><img alt="Licença" src="https://img.shields.io/github/license/Arquim4go/daedalus?style=flat-square&color=111111" /></a>
    <a href="https://github.com/Arquim4go/daedalus/stargazers"><img alt="Stars" src="https://img.shields.io/github/stars/Arquim4go/daedalus?style=flat-square&color=111111" /></a>
  </p>

  <p>
    <a href="https://github.com/Arquim4go/daedalus/releases/latest/download/daedalus.exe"><img alt="Baixar para Windows" src="https://img.shields.io/badge/Baixar_Windows-daedalus.exe-f97316?style=for-the-badge&logo=windows&logoColor=white" /></a>
    <a href="https://github.com/Arquim4go/daedalus/releases/latest/download/daedalus-mobile.apk"><img alt="Baixar APK Android" src="https://img.shields.io/badge/Baixar_Android-daedalus--mobile.apk-16a34a?style=for-the-badge&logo=android&logoColor=white" /></a>
  </p>

  <p>
    <a href="https://github.com/Arquim4go/daedalus/releases">Download</a> ·
    <a href="https://github.com/Arquim4go/daedalus/issues/new?labels=bug">Reportar Bug</a> ·
    <a href="./SECURITY.md">Segurança</a> ·
    <a href="./docs/PRIVACY.md">Privacidade</a> ·
    <a href="./docs/SYNC_PROTOCOL.md">Protocolo de Sync</a>
  </p>
</div>

<div align="center">
  <img src="./src/assets/home-bg.png" alt="Daedalus — Cockpit Multi-Agente Dark Fantasy" width="820" />
</div>

---

## Feito para Paralelismo Real Multi-Conta

A maioria das ferramentas espera que você use um terminal e uma única conta. O **Daedalus** foi moldado para tocar um projeto inteiro com vários agentes trabalhando ao mesmo tempo sob o seu comando:

- **Várias contas do Claude Code ao mesmo tempo** — Crie perfis isolados (`claude-2`, `claude-3`, `claude-4`...) com 1 clique via `CLAUDE_CONFIG_DIR`. Cada conta mantém seu próprio login, histórico e barra de cota sem derrubar as outras.
- **Claude + Codex (GPT) + outros, lado a lado** — Painéis divididos, sub-abas e worktrees Git isoladas para colocar uma conta no backend, outra na UI e o Codex na revisão/refatoração — tudo no mesmo workspace.
- **Orquestrador com Failover Automático de Cota** — Agrupe suas contas para que os workers troquem automaticamente quando uma conta bater no limite, exibindo e-mail e uso em tempo real.
- **Identidade Pure Black (OLED)** — Sem excesso de temas. Interface preto absoluto `#000000` com pixel art dark-fantasy monocromática (Bayer dithering) e avatares de classe RPG.
- **Daedalus Remote (Sem VPN via Cloudflare Tunnel, Tailscale & APK Android / PWA)** — Acompanhe e-mails das contas, status `Orq X/Y`, transcrições, arquivos gerados e envie comandos para terminais ou para o Orquestrador pelo celular no 4G/5G **sem precisar de VPN**, usando Cloudflare Tunnel integrado (`cloudflared` + proteção por `CF-Connecting-IP`). Funciona como **PWA** instalável ou pelo **APK Android nativo** (`mobile/`) com leitor de QR Code e checagem de atualizações.
- **Voz e Ditado Nativos (`Ctrl+E` + TTS)** — Ditado por microfone (`Ctrl+E` ou botão no chat) direto para o chat ou terminal focado, além de leitura opcional das respostas em voz alta em **Preferências → Voz & Ditado**.
- **Git Control, Todo List e Temas `.css` Nativos** — Controle Git e checklist de tarefas integrados na barra lateral direita, importador de temas `.css` em **Preferências → Aparência** e **Rich Presence do Discord**.
- **Cloud Sync próprio no Cloudflare** — Sincronize projetos e preferências entre máquinas usando seu próprio Worker + KV (`docs/SYNC_PROTOCOL.md`).

---

## Avatares de Classe RPG

Escolha seu avatar no **Quick Setup** ou quando quiser em **Preferências → Conta**:

<table align="center">
  <tr>
    <td align="center"><img src="./src/assets/avatars/archmage.png" width="96" alt="Arquimago" /><br /><sub><b>Arquimago</b></sub></td>
    <td align="center"><img src="./src/assets/avatars/knight.png" width="96" alt="Cavaleiro" /><br /><sub><b>Cavaleiro</b></sub></td>
    <td align="center"><img src="./src/assets/avatars/rogue.png" width="96" alt="Ladino" /><br /><sub><b>Ladino</b></sub></td>
    <td align="center"><img src="./src/assets/avatars/necromancer.png" width="96" alt="Necromante" /><br /><sub><b>Necromante</b></sub></td>
  </tr>
</table>

---

## Agentes e CLIs Suportados

CLIs ausentes podem ser instalados, atualizados ou apontados manualmente direto pelo Daedalus, e qualquer CLI extra (incluindo contas isoladas do Claude) pode ser adicionada em **Preferências → Agentes Customizados**:

| | Agente | CLI | Destaques |
|:-:|---|---|---|
| <img src="./src/assets/claude-code.png" width="24" height="24" alt="" /> | **Claude Code** | `claude` | Isolamento multi-conta (`CLAUDE_CONFIG_DIR`), retomada de sessão, barras de uso |
| <img src="./src/assets/codex.png" width="24" height="24" alt="" /> | **Codex** | `codex` | Barras de uso multi-conta, retomada de sessão, handoff Claude ↔ Codex |
| <img src="./src/assets/antigravity.png" width="24" height="24" alt="" /> | **Antigravity** | `agy` | Cartões de cota e uso |
| <picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/agents/copilot-dark.svg" /><img src="./docs/assets/agents/copilot-light.svg" width="24" height="24" alt="" /></picture> | **GitHub Copilot CLI** | `copilot` | Painel PTY nativo |
| <picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/agents/cursor-dark.svg" /><img src="./docs/assets/agents/cursor-light.svg" width="24" height="24" alt="" /></picture> | **Cursor** | `cursor-agent` | Retomada de sessão |
| <picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/agents/opencode-dark.png" /><img src="./docs/assets/agents/opencode-light.png" width="24" height="24" alt="" /></picture> | **OpenCode** | `opencode` | Retomada de sessão e plugin de estado GSD |
| <img src="./src/assets/kiro.svg" width="24" height="24" alt="" /> | **Kiro CLI** | `kiro-cli` | Painel PTY nativo |
| <picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/agents/kimi-dark.svg" /><img src="./docs/assets/agents/kimi-light.svg" width="24" height="24" alt="" /></picture> | **Kimi Code** | `kimi` | Painel PTY nativo e cartão de uso |
| <picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/agents/grok-dark.svg" /><img src="./docs/assets/agents/grok-light.svg" width="24" height="24" alt="" /></picture> | **Grok Build** | `grok` | Painel PTY nativo |
| <picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/agents/shell-dark.svg" /><img src="./docs/assets/agents/shell-light.svg" width="24" height="24" alt="" /></picture> | **Shell / WSL** | `pwsh` / `bash` / `wsl.exe` | Mesmo modelo de painéis e sub-abas |

---

## Orquestração, Contexto e Ferramentas Compartilhadas

- **Orquestrador e Playbooks**: Um agente líder delega tarefas para workers Claude e Codex em paralelo — opcionalmente em worktrees Git isoladas, com pool de contas e failover automático de cota. Os workers entregam `result.md` e `diff.patch` enquanto as transcrições completas ficam em disco, mantendo o contexto do líder enxuto.
- **Contexto Preservado**: Sessões retomam após reiniciar, **Conversas recentes** reabre chats por pasta e o **handoff Claude ↔ Codex** transfere um pacote de contexto higienizado entre agentes sem copiar e colar à mão.
- **MCPs, Skills e Graphify Unificados**: Gerencie servidores MCP entre Claude Code, Codex, Cursor, OpenCode e Antigravity em um só lugar (com backup e escrita atômica), navegue por Skills compartilhadas e sirva o grafo de código do projeto via Graphify MCP.
- **Worktrees, Diffs e Revisão de PR**: Painel Git integrado, analisador de conflitos/merge e revisão de Pull Request por IA em modo somente leitura via `gh` local.

<p align="center">
  <img src="./docs/assets/orchestration/daedalus-orchestration-flow.jpg" alt="Fluxo de Orquestração do Daedalus" width="860" />
</p>

---

## Conceitos Principais

| Conceito | Significado |
|---|---|
| **Grupo** | Coleção de projetos que abre, recolhe e suspende em conjunto. |
| **Projeto** | Contexto de trabalho salvo: terminais, layout, cor e estado local. |
| **Container** | Moldura visível de um projeto aberto. Fechar apenas oculta a janela, sem matar os PTYs. |
| **Painel (Pane)** | Um terminal, chat ou visualizador de conteúdo dentro do container. |
| **Sub-aba** | Sessão independente de agente ou shell dentro do mesmo painel. |
| **PTY** | O processo real no backend, vivo independente de reorganizações na interface. |

---

## Stack e Instalação

- **Stack:** React, TypeScript, Vite, Zustand, `xterm.js` + Rust, Tauri 2, `portable-pty`, SQLite
- **Plataformas:** Windows (principal — instaladores `.exe` NSIS e `.msi`) e Linux

> [!NOTE]
> Builds locais no Windows ainda não possuem assinatura digital comercial, então o Windows Defender pode eventualmente sinalizar `daedalus.exe` como falso positivo heurístico por abrir processos PTY filhos. Use apenas builds gerados por você ou releases oficiais deste repositório.

### Rodar em desenvolvimento

```bash
git clone https://github.com/Arquim4go/daedalus.git
cd daedalus
npm install
npm run app
```

### Gerar instalador Windows

```bash
npm run tauri build
```

### Gerar APK Android (`mobile/`)

```bash
cd mobile
npm install
npx cap sync android
cd android && ./gradlew assembleDebug
```

---

<div align="center">
  <sub>Mantido por <a href="https://github.com/Arquim4go">Arquimago</a> · Licença <a href="./LICENSE">AGPL-3.0</a></sub>
</div>
