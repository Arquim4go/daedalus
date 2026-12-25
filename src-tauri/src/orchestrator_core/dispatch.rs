//! Running one MCP tool call.

use super::*;

pub(super) fn dispatch_tool(
    core: &Core,
    name: &str,
    arguments: &Map<String, Value>,
    planner: Option<&str>,
) -> Result<Value, String> {
    match name {
        "daedalus_delegate" => dispatch_delegate(core, arguments, planner),

        "daedalus_check" => {
            let wait = arguments
                .get("wait")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let until_all_settled = arguments
                .get("untilAllSettled")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let timeout = arguments
                .get("timeoutMs")
                .and_then(Value::as_u64)
                .unwrap_or(MAX_WAIT_MS)
                .min(MAX_WAIT_MS);
            let ack = arguments.get("ack").and_then(Value::as_u64);

            let mine = |delivery: &Delivery| visible_to(planner, delivery.planner_id.as_deref());
            let mut inner = guard(&core.inner);
            if let Some(ack) = ack {
                inner
                    .deliveries
                    .retain(|delivery| delivery.seq > ack || !mine(delivery));
            }
            if wait {
                let deadline = Instant::now() + Duration::from_millis(timeout);
                loop {
                    if inner.busy_for(planner) == 0 {
                        break;
                    }
                    // Only news ends the wait early, and a question always does; a repeat is not news.
                    if inner.deliveries.iter().any(|delivery| {
                        mine(delivery)
                            && !delivery.sent
                            && (!until_all_settled || delivery.kind == DELIVERY_BLOCKED)
                    }) {
                        break;
                    }
                    let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
                        break;
                    };
                    let (next, timed_out) = core
                        .signal
                        .wait_timeout(inner, remaining)
                        .map_err(|_| "orchestrator state poisoned".to_string())?;
                    inner = next;
                    if timed_out.timed_out() {
                        break;
                    }
                }
            }

            let mut deliveries = Vec::new();
            let mut ack = None;
            for delivery in inner
                .deliveries
                .iter_mut()
                .filter(|delivery| mine(delivery))
            {
                deliveries.push(delivery.to_value());
                delivery.sent = true;
                ack = Some(delivery.seq);
            }
            let pending = inner.busy_for(planner);
            let blocked = inner.jobs.values().any(|job| {
                job.status == STATUS_BLOCKED && visible_to(planner, job.planner_id.as_deref())
            });
            Ok(json!({
                "deliveries": deliveries,
                "ack": ack,
                "workersStillBusy": pending,
                "note": if blocked {
                    "a worker is blocked on a question: answer it with daedalus_answer, then call daedalus_check again"
                } else if pending > 0 {
                    "timed out with workers still running: call daedalus_check again"
                } else {
                    "every worker settled"
                }
            }))
        }

        "daedalus_open_shell" => {
            let command = required_str(arguments, "command")?;
            let name = arguments.get("name").and_then(Value::as_str);
            let cwd = arguments
                .get("cwd")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned)
                .or_else(|| planner.and_then(|planner| core.planner_cwd(planner)))
                .or_else(|| {
                    std::env::current_dir()
                        .ok()
                        .map(|path| path.to_string_lossy().into_owned())
                })
                .unwrap_or_default();
            core.open_shell(planner, &command, name, &cwd)
        }
        "daedalus_shell_output" => {
            let shell_id = required_str(arguments, "shellId")?;
            let lines = arguments
                .get("lines")
                .and_then(Value::as_u64)
                .map_or(DEFAULT_OUTPUT_LINES, |value| value as usize);
            core.shell_output(&shell_id, lines)
        }

        "daedalus_offer_chat" => {
            if !is_chat_planner(planner) {
                return Err("only a chat in Daedalus can offer a new chat".to_string());
            }
            let title = required_str(arguments, "title")?;
            let brief = required_str(arguments, "brief")?;
            if arguments
                .get("role")
                .and_then(Value::as_str)
                .is_some_and(|role| role.chars().count() > 40)
            {
                return Err("role must be one or two words".to_string());
            }
            if title.trim().is_empty() || brief.trim().is_empty() {
                return Err("title and brief must not be empty".to_string());
            }
            if let Some(agent) = arguments.get("agent").and_then(Value::as_str) {
                if agent != "claude" && agent != "codex" {
                    return Err(format!("unknown agent {agent}: use claude or codex"));
                }
            }
            Ok(json!({
                "offered": true,
                "note": "The person sees the offer in this chat and decides. Carry on; do not repeat the brief."
            }))
        }
        "daedalus_guide" => Ok(Value::String(PLANNER_GUIDE.to_string())),
        "daedalus_rules" => {
            let sets = core.rule_sets();
            match arguments
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| !value.is_empty())
            {
                Some(name) => find_set(&sets, name)
                    .map(|found| Value::String(found.text.clone()))
                    .ok_or_else(|| unknown_set_error(&sets, name)),
                None => Ok(json!({
                    "sets": sets.iter().map(|set| set.name.clone()).collect::<Vec<_>>()
                })),
            }
        }
        "daedalus_playbooks" => {
            let loaded = guard(&core.inner).playbooks.clone();
            let id = arguments
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|id| !id.is_empty());
            playbooks::listing(&loaded, id)
        }
        "daedalus_status" => Ok(planner_status(
            core.snapshot(),
            planner,
            arguments
                .get("all")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        )),

        "daedalus_steer" => {
            let job_id = required_str(arguments, "jobId")?;
            let message = required_str(arguments, "message")?;
            let mut inner = guard(&core.inner);
            let (agent, thread_id, turn_id) = {
                let job = inner
                    .jobs
                    .get(&job_id)
                    .ok_or_else(|| format!("unknown job {job_id}"))?;
                let thread_id = job
                    .thread_id
                    .clone()
                    .ok_or_else(|| format!("job {job_id} has no thread yet"))?;
                (job.agent.clone(), thread_id, job.active_turn_id.clone())
            };
            if agent == "claude" {
                let job = inner
                    .jobs
                    .get_mut(&job_id)
                    .ok_or_else(|| format!("unknown job {job_id}"))?;
                // Claude has no mid-turn steer: the only control message that reaches a running
                // turn is `interrupt`. Queueing the correction first and aborting second gets the
                // same result, because `finish_turn` hands the inbox straight back to the worker.
                let live = job.status == STATUS_RUNNING;
                let stdin = job.stdin.clone();
                match (live, stdin) {
                    (true, Some(stdin)) => {
                        job.inbox.push_front(message);
                        job.awaiting_steer = true;
                        job.next_request_id += 1;
                        let request_id = format!("{job_id}-interrupt-{}", job.next_request_id);
                        core.notify(&inner);
                        drop(inner);
                        let request = json!({
                            "type": "control_request",
                            "request_id": request_id,
                            "request": { "subtype": "interrupt" }
                        });
                        send_rpc(&stdin, &request)?;
                        return Ok(json!({ "steered": job_id }));
                    }
                    _ => {
                        job.inbox.push_back(message);
                        let queued = job.inbox.len();
                        core.notify(&inner);
                        return Ok(json!({
                            "queued": job_id,
                            "waiting": queued,
                            "note": "worker is not running a turn; the steer starts as its next one"
                        }));
                    }
                }
            }
            let turn_id =
                turn_id.ok_or_else(|| format!("job {job_id} has no running turn to steer"))?;
            let (stdin, request) = stage_rpc(
                &mut inner,
                &job_id,
                "turn/steer",
                json!({
                    "threadId": thread_id,
                    "input": [{ "type": "text", "text": message }],
                    "expectedTurnId": turn_id
                }),
            )?;
            drop(inner);
            send_rpc(&stdin, &request)?;
            Ok(json!({ "steered": job_id, "turnId": turn_id }))
        }

        "daedalus_send" => {
            let job_id = required_str(arguments, "jobId")?;
            let message = required_str(arguments, "message")?;
            let mut inner = guard(&core.inner);
            let job = inner
                .jobs
                .get(&job_id)
                .ok_or_else(|| format!("unknown job {job_id}"))?;
            let thread_id = job
                .thread_id
                .clone()
                .ok_or_else(|| format!("job {job_id} has no thread"))?;
            // Waiting beats both alternatives: refusing would make the lead babysit the worker,
            // and steering would bend the turn already in flight instead of adding to it.
            if !job.settled() {
                let job = inner
                    .jobs
                    .get_mut(&job_id)
                    .ok_or_else(|| format!("unknown job {job_id}"))?;
                job.inbox.push_back(message);
                let queued = job.inbox.len();
                core.notify(&inner);
                return Ok(json!({ "queued": job_id, "waiting": queued }));
            }
            // A worker whose process is gone still has its thread on disk, so instead of refusing
            // the message it is started again and picks up where it left off.
            if job.stdin.is_none() {
                let job = inner
                    .jobs
                    .get_mut(&job_id)
                    .ok_or_else(|| format!("unknown job {job_id}"))?;
                job.inbox.push_back(message);
                job.status = STATUS_QUEUED.to_string();
                job.superseded_by = None;
                inner.enqueue(&job_id);
                core.notify(&inner);
                drop(inner);
                core.persist();
                core.drain_queue();
                return Ok(
                    json!({ "revived": job_id, "resumedThread": thread_id, "queued": true }),
                );
            }
            if inner.running() >= inner.max_concurrent {
                return Err(format!(
                    "concurrency limit {} reached, call daedalus_check first",
                    inner.max_concurrent
                ));
            }
            // Claude's process is already sitting there, multi-turn — the next line written on its
            // stdin just is the next turn, no `turn/start` RPC to build like Codex needs.
            let is_claude = job.agent == "claude";
            let (stdin, request) = if is_claude {
                let stdin = job
                    .stdin
                    .clone()
                    .ok_or_else(|| format!("job {job_id} has no live worker"))?;
                (
                    stdin,
                    json!({
                        "type": "user",
                        "message": { "role": "user", "content": [{ "type": "text", "text": message }] }
                    }),
                )
            } else {
                stage_turn_start(&mut inner, &job_id, &thread_id, &message)?
            };
            if let Some(job) = inner.jobs.get_mut(&job_id) {
                job.status = STATUS_RUNNING.to_string();
                job.superseded_by = None;
                job.outcome = None;
                job.ended_at = None;
                job.reply.clear();
                job.report.clear();
                job.turn += 1;
            }
            core.notify(&inner);
            drop(inner);
            core.arm_watchdog(&job_id);
            // The slot was taken before the write, so a worker that never receives the turn has to
            // give it back rather than hold it until the process dies.
            if let Err(error) = send_rpc(&stdin, &request) {
                core.settle(&job_id, STATUS_FAILED, "send-failed", &error);
                return Err(error);
            }
            core.persist();
            Ok(json!({ "sent": job_id }))
        }

        "daedalus_answer" => {
            let job_id = required_str(arguments, "jobId")?;
            let decision = required_str(arguments, "decision")?;
            core.answer(&job_id, &decision)
        }

        "daedalus_cancel" => {
            let cancelled = core.cancel_jobs(&string_list(arguments, "jobIds"));
            Ok(json!({ "cancelled": cancelled }))
        }

        "daedalus_release" => {
            let ids = string_list(arguments, "jobIds");
            let mut released = Vec::new();
            for job_id in &ids {
                let settled = {
                    let mut inner = guard(&core.inner);
                    let Some(job) = inner.jobs.get_mut(job_id) else {
                        continue;
                    };
                    if job.status == STATUS_RUNNING {
                        continue;
                    }
                    let settled = job.settled();
                    if settled {
                        job.teardown();
                        job.status = STATUS_RELEASED.to_string();
                        inner.queue.retain(|queued| queued != job_id);
                        core.notify(&inner);
                    }
                    settled
                };
                // Blocked or still queued: the normal ending gives back its slot and its queue place.
                if !settled {
                    core.finish_turn(
                        job_id,
                        STATUS_RELEASED,
                        Some("released".into()),
                        "released by the lead".into(),
                        true,
                        false,
                    );
                }
                released.push(job_id.clone());
            }
            core.persist();
            Ok(json!({ "released": released }))
        }

        "daedalus_diff" => {
            let job_id = required_str(arguments, "jobId")?;
            let inner = guard(&core.inner);
            let job = inner
                .jobs
                .get(&job_id)
                .ok_or_else(|| format!("unknown job {job_id}"))?;
            Ok(json!({ "jobId": job_id, "diff": job.diff.clone().unwrap_or_default() }))
        }

        "daedalus_configure_workers" => {
            let provider = arguments
                .get("provider")
                .and_then(Value::as_str)
                .unwrap_or("all");
            let model = option_name(arguments, "model")?;
            let effort = option_name(arguments, "effort")?;
            let targets: Vec<&str> = match provider {
                "claude" => vec!["claude"],
                "codex" => vec!["codex"],
                "all" => vec!["claude", "codex"],
                other => return Err(format!("unknown provider {other} (expected claude, codex, or all)")),
            };
            let mut inner = guard(&core.inner);
            let mut updated = Map::new();
            for target in targets {
                let entry = inner
                    .worker_defaults
                    .entry(target.to_string())
                    .or_insert((None, None));
                if let Some(m) = &model {
                    entry.0 = Some(m.clone());
                }
                if let Some(e) = &effort {
                    entry.1 = Some(e.clone());
                }
                updated.insert(
                    target.to_string(),
                    json!({ "model": entry.0, "effort": entry.1 }),
                );
            }
            Ok(json!({ "updated": updated }))
        }

        "daedalus_list_accounts" => core.terminal_host()?.list_accounts(),

        "daedalus_list_terminals" => core.terminal_host()?.list_terminals(),

        "daedalus_send_terminal" => {
            let pty_id = required_str(arguments, "ptyId")?;
            let text = required_str(arguments, "text")?;
            let submit = arguments
                .get("submit")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            core.terminal_host()?.send_terminal(&pty_id, &text, submit)?;
            Ok(json!({ "sent": true, "ptyId": pty_id }))
        }

        "daedalus_read_terminal" => {
            let pty_id = required_str(arguments, "ptyId")?;
            let lines = arguments
                .get("lines")
                .and_then(Value::as_u64)
                .unwrap_or(40)
                .clamp(1, 200) as usize;
            let output = core.terminal_host()?.read_terminal(&pty_id, lines)?;
            Ok(json!({ "ptyId": pty_id, "output": output }))
        }

        "daedalus_list_chats" => core.terminal_host()?.list_chats(),

        "daedalus_send_chat" => {
            let conversation_id = required_str(arguments, "conversationId")?;
            let text = required_str(arguments, "text")?;
            core.terminal_host()?.send_chat(&conversation_id, &text)?;
            Ok(json!({ "sent": true, "conversationId": conversation_id }))
        }

        "daedalus_read_chat" => {
            let conversation_id = required_str(arguments, "conversationId")?;
            let messages = arguments
                .get("messages")
                .and_then(Value::as_u64)
                .unwrap_or(12)
                .clamp(1, 50) as usize;
            core.terminal_host()?.read_chat(&conversation_id, messages)
        }

        other => Err(format!("unknown tool {other}")),
    }
}
