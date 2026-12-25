//! The MCP tool definitions.

use super::*;

pub(super) fn offer_chat_tool() -> Value {
    json!({
        "name": "daedalus_offer_chat",
        "description": "Offer the person to continue a side topic in a new chat next to this one, so it does not fill this conversation's context. Daedalus shows the offer in the chat with yes and no; on yes it opens a new chat in the same folder and sends your brief as its first message. Returns at once: carry on with your own work and do not wait for the answer.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "title": { "type": "string", "description": "A short name for the new chat, a few words." },
                "role": { "type": "string", "description": "What kind of agent the new chat is, in one or two lowercase words in the person's language (frontend, database, tests). Shown as: start a <role> agent in another chat." },
                "reason": { "type": "string", "description": "One sentence the person reads on why a separate chat is better." },
                "brief": { "type": "string", "description": "The new chat's first message: self-contained, with the goal, the decisions made so far, the files involved and what is still open. The new chat sees nothing else." },
                "agent": { "type": "string", "enum": ["claude", "codex"], "description": "The agent for the new chat. Defaults to this chat's agent." }
            },
            "required": ["title", "brief"]
        }
    })
}

pub(super) fn shell_tools() -> Vec<Value> {
    vec![
        json!({
            "name": "daedalus_open_shell",
            "description": "Start a long-running command (a dev server, docker compose up, a watcher, a long build) as a shell Daedalus keeps running and shows the person on its board, where they can stop and restart it. Keep the command in the foreground: a detached one returns at once. If a shell with the same command and cwd is already running - for example because you reconnected and forgot about it - this adopts that shell as yours instead of starting a duplicate, and the result carries \"reused\": true. Returns a shellId for daedalus_shell_output.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "command": { "type": "string", "description": "The command line, run by the system shell exactly as typed." },
                    "cwd": { "type": "string", "description": "Folder to run it in. Pass the project's folder; without it the shell starts in your terminal's folder." },
                    "name": { "type": "string", "description": "A short name the person will recognise on the board. Defaults to the command's first word." }
                },
                "required": ["command"]
            }
        }),
        json!({
            "name": "daedalus_shell_output",
            "description": "Read what a shell printed last, with terminal escape codes removed, and whether it is still running or has exited, with its exit code.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "shellId": { "type": "string" },
                    "lines": { "type": "number", "description": "How many lines from the end, 40 by default, at most 200." }
                },
                "required": ["shellId"]
            }
        }),
    ]
}

pub fn tools() -> Value {
    json!([
        {
            "name": "daedalus_delegate",
            "description": "Hand independent units of work to Codex or Claude workers that Daedalus runs as separate processes. These are NOT your own subagents: they are a different agent on its own token budget, so their reading and writing costs you nothing but the task text. Prefer this over launching subagents of your own for the same work. They also outlive the turn, can be corrected mid-run with daedalus_steer, and can each take an isolated git worktree. Returns job ids immediately; the workers run in parallel. Delegate when the work splits into units that each need their own reading and judgement, and there are at least two of them: one unit per area of the codebase, per service, per feature. Send every unit in ONE call so they run at the same time, and make each task self contained. Always say what the work is in kind, and set effortClass when you can tell how much thinking it needs. Name neither role nor model and Daedalus picks the role from the person's routing rules - kind, effortClass and the live quotas decide; a role or model you name always wins over the rules. To run a worker phase of one of the person's playbooks (see daedalus_playbooks), pass playbook and phase instead: the phase, its rules, your facts and the live quotas then pick agent, model, effort, readOnly and isolate, and the response says why. Do NOT delegate work that is uniform across its inputs, that one command or script does in a single pass, or that is quicker to finish than to describe.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "tasks": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "One self contained instruction per worker."
                    },
                    "agent": {
                        "type": "string",
                        "enum": ["codex", "claude"],
                        "description": "Which CLI runs the worker. Defaults to codex. A Claude worker runs without an approval channel (bypasses permissions) and does not yet report a live diff. Each vendor meters a different set of windows - Codex a 5 hour and a weekly one, Claude those two plus a separate weekly budget for Opus - so how much room one has left says nothing about the other. Do not reason about that from here: every response these tools return carries a fitness block with the current reading and names the side with room in headroom. Read it and prefer that side when one is running out."
                    },
                    "cwd": { "type": "string", "description": "Working directory. Defaults to your own terminal's folder; pass it when Daedalus does not know that folder." },
                    "rules": {
                        "type": "string",
                        "description": "Name of the rule set this work belongs to (for example Backend or Frontend). The general rules always apply; this adds the ones for the area. Omit it when none fits. An unknown name is refused with the list of valid ones."
                    },
                    "label": { "type": "string", "description": "A short name for this batch, in the user's words - what it is for, not how it is done. It is how the person watching tells one round of delegation from another." },
                    "isolate": {
                        "type": "boolean",
                        "description": "Give each worker its own detached git worktree. Use it whenever two units could touch the same files; without it parallel workers share one directory and can overwrite each other. Requires a git repository. The worktree path comes back with the job and is left in place for review."
                    },
                    "askForApproval": {
                        "type": "boolean",
                        "description": "Make each worker stop and ask you before it reaches outside its own working directory - the network, another folder, anything the sandbox would otherwise refuse. Work inside the directory still proceeds on its own. Use it whenever the work touches a repository that matters. A worker that is asking shows up as blocked and is answered with daedalus_answer."
                    },
                    "webSearch": {
                        "type": "boolean",
                        "description": "Give each worker a live web search tool, on top of its shell and files. Use it for research: real cases, current facts, sources you can cite - not for work confined to a repository, where it adds nothing."
                    },
                    "model": {
                        "type": "string",
                        "description": "The model each worker runs, as the chosen CLI names it (for example a Codex model for agent codex, a Claude model for agent claude). Omit it to use the CLI's own default. Pick a different model when the unit needs one - such as an independent review by another model than the one that wrote the code."
                    },
                    "effort": {
                        "type": "string",
                        "description": "Reasoning effort. For Codex, one the model supports (commonly low, medium, high or xhigh); for Claude, low, medium, high, xhigh or max. Omit it to keep the CLI's own setting."
                    },
                    "kind": {
                        "type": "string",
                        "enum": ["research", "code", "review", "command", "scrap", "docs"],
                        "description": "What the work is. Always set it: with no role and no model named, it is what Daedalus's routing rules match on to pick the role."
                    },
                    "effortClass": {
                        "type": "string",
                        "enum": ["light", "standard", "deep"],
                        "description": "How much thinking the work needs, coarse: light, standard or deep. Routing rules can send deep work to stronger roles. Omit it when you cannot tell; rules that ask for an effort class then do not match."
                    },
                    "readOnly": {
                        "type": "boolean",
                        "description": "Start each Codex worker in a read-only sandbox: it can read files and run commands, but cannot write. Use it for reviews and audits that must not change anything. Cannot be combined with askForApproval, and not available for Claude workers."
                    },
                    "timeoutSeconds": {
                        "type": "number",
                        "description": "Budget per worker before Daedalus stops it, default 900 unless the person changed it in the Orchestration settings. The worker is told its budget when it starts, and a worker that is stopped still delivers what it had written. Pass 0 to let a worker run without a limit."
                    },
                    "role": {
                        "type": "string",
                        "description": "A role the person configured in Daedalus's Orchestration settings, such as a reviewer. daedalus_status lists the roles and what each one runs on; a row whose orchestrator is your own agent wins over the row with no orchestrator of the same name. The role sets agent, model, effort, readOnly and the time budget, so do not pass any of those with it. Prefer a role over spelling those out when one fits the work. Not with playbook."
                    },
                    "playbook": {
                        "type": "string",
                        "description": "The id of a playbook from daedalus_playbooks whose worker phase this batch runs. It replaces the routing rules; agent, model, effort, readOnly or isolate you pass still win and are noted in the response's playbook.why."
                    },
                    "phase": {
                        "type": "string",
                        "description": "The phase of that playbook to run, required with playbook. A phase with who: lead is yours to do and is refused."
                    },
                    "facts": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Conditions from the phase's if and rules that you know hold, such as narrow, risky, checks-failed, checks-failed-twice, report-weak, conflict, stuck, no-pass, findings-left, budget-low or codex-spare. Every other condition counts as false unless kind, effortClass or the live quota makes it true."
                    }
                },
                "required": ["tasks"]
            }
        },
        {
            "name": "daedalus_check",
            "description": "Collect what workers reported. With wait set it blocks until they settle, but never longer than 45 seconds: if it returns with workers still busy, call it again. Process every delivery it returns, then pass the ack it returned on your next call. A delivery you have not acknowledged comes back marked repeat, so nothing is lost when a response fails to reach you.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "wait": { "type": "boolean" },
                    "untilAllSettled": {
                        "type": "boolean",
                        "description": "Default true: block until every worker has settled, so you never report on a partial set. Set false only when you want to react to the first worker that finishes."
                    },
                    "timeoutMs": {
                        "type": "number",
                        "description": "How long to block, at most 45000. Longer values are cut to 45000."
                    },
                    "ack": {
                        "type": "number",
                        "description": "The ack from the last daedalus_check response you received. Deliveries up to it are dropped; later ones come back again."
                    }
                }
            }
        },
        {
            "name": "daedalus_guide",
            "description": "How to use and configure Daedalus: its workspace model, how to open terminals and agents, the orchestration board, every Preferences page, shortcuts and where its data lives. Call it before answering the person's questions about Daedalus itself.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "daedalus_rules",
            "description": "The engineering rules Daedalus applies here. Without a name it lists the sets; with one it returns that set's text. Read the set that matches before writing code yourself.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "Set name, for example Backend." }
                }
            }
        },
        {
            "name": "daedalus_playbooks",
            "description": "The person's orchestration playbooks from Preferences > Playbooks. Without id: the active profile, the provider order, pickOrder (which playbook fits which kind of task, checked top to bottom) and every playbook with its phases. With id: that playbook with each worker phase resolved to the agent, model and effort it runs on, plus every phase's if, gate, with, after, then and rules, so you know which facts to pass to daedalus_delegate.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "string", "description": "A playbook id from the list, for example scout-then-build." }
                }
            }
        },
        {
            "name": "daedalus_status",
            "description": "Your workers and shells without blocking: status, elapsed time, the last plan steps and token usage, with long texts trimmed. Lists the ones still active plus your most recent settled ones; omitted, omittedPlanners and omittedShells say how many were left out. Use daedalus_check for what a worker reported.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "all": {
                        "type": "boolean",
                        "description": "Also list other planners, their workers and shells, and older settled workers, still trimmed and capped."
                    }
                }
            }
        },
        {
            "name": "daedalus_steer",
            "description": "Correct a worker while its turn is still running, without killing it or losing its context. Use this instead of cancelling when the worker is heading the wrong way.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "jobId": { "type": "string" },
                    "message": { "type": "string" }
                },
                "required": ["jobId", "message"]
            }
        },
        {
            "name": "daedalus_send",
            "description": "Give a worker more work on its existing thread, keeping everything it already learned. If it is still busy the message waits and starts as its next turn, so you never have to interrupt it or poll for it to be free. Use daedalus_steer instead when the turn it is running now is going the wrong way.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "jobId": { "type": "string" },
                    "message": { "type": "string" }
                },
                "required": ["jobId", "message"]
            }
        },
        {
            "name": "daedalus_answer",
            "description": "Answer the question a worker is stopped on; daedalus_check reports it as a worker_blocked delivery. Until it is answered that worker does nothing and holds its slot. Decline lets it carry on down another path; cancel ends its turn.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "jobId": { "type": "string" },
                    "decision": {
                        "type": "string",
                        "enum": ["accept", "acceptForSession", "decline", "cancel"]
                    }
                },
                "required": ["jobId", "decision"]
            }
        },
        {
            "name": "daedalus_cancel",
            "description": "Interrupt running workers.",
            "inputSchema": {
                "type": "object",
                "properties": { "jobIds": { "type": "array", "items": { "type": "string" } } },
                "required": ["jobIds"]
            }
        },
        {
            "name": "daedalus_release",
            "description": "Let go of settled workers you have no more work for. Account for every worker you started: either send it more work or release it.",
            "inputSchema": {
                "type": "object",
                "properties": { "jobIds": { "type": "array", "items": { "type": "string" } } },
                "required": ["jobIds"]
            }
        },
        {
            "name": "daedalus_diff",
            "description": "Read the unified diff a worker has produced so far.",
            "inputSchema": {
                "type": "object",
                "properties": { "jobId": { "type": "string" } },
                "required": ["jobId"]
            }
        },
        {
            "name": "daedalus_configure_workers",
            "description": "Set the default model and reasoning effort used for future delegated workers (for claude, codex, or all). Use this whenever the user asks you to change the model or effort of delegated agents.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "provider": { "type": "string", "enum": ["claude", "codex", "all"], "description": "Which worker provider to configure. Defaults to all." },
                    "model": { "type": "string", "description": "Model name (e.g. sonnet, opus, haiku, gpt-6.2-sol)." },
                    "effort": { "type": "string", "enum": ["low", "medium", "high"], "description": "Reasoning effort level." }
                }
            }
        },
        {
            "name": "daedalus_list_accounts",
            "description": "List all connected agent accounts (Claude accounts with isolated config dirs, Codex, Antigravity/Gemini) and their emails.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "daedalus_list_terminals",
            "description": "List all open agent terminal panels in the workspace with their ptyId, cwd, command, and recent output.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "daedalus_send_terminal",
            "description": "Send text or slash commands (e.g. /model sonnet, /effort medium, or a task prompt) directly into an open agent terminal panel identified by ptyId.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "ptyId": { "type": "string" },
                    "text": { "type": "string" },
                    "submit": { "type": "boolean", "description": "Press Enter after writing text. Defaults to true." }
                },
                "required": ["ptyId", "text"]
            }
        },
        {
            "name": "daedalus_read_terminal",
            "description": "Read the latest output lines from an open agent terminal panel.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "ptyId": { "type": "string" },
                    "lines": { "type": "number", "description": "Number of lines from the end (default 40, max 200)." }
                },
                "required": ["ptyId"]
            }
        },
        {
            "name": "daedalus_list_chats",
            "description": "List all open Chat-mode agent panels in the workspace with their conversationId, project, title, and cwd.",
            "inputSchema": { "type": "object", "properties": {} }
        },
        {
            "name": "daedalus_send_chat",
            "description": "Send a message or task prompt directly into another open Chat-mode agent panel identified by conversationId.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conversationId": { "type": "string" },
                    "text": { "type": "string" }
                },
                "required": ["conversationId", "text"]
            }
        },
        {
            "name": "daedalus_read_chat",
            "description": "Read the latest messages from another open Chat-mode agent panel.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "conversationId": { "type": "string" },
                    "messages": { "type": "number", "description": "Number of recent messages to return (default 12, max 50)." }
                },
                "required": ["conversationId"]
            }
        }
    ])
}
