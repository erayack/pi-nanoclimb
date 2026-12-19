//! Pi backend for `NanoClimb`. The coordinator owns the stdin lease; dropping
//! it on extension unload, exit, or /nanoclimb stop cancels the entire pool.
use crate::{
    agent::AgentTurnRequest,
    error::{Error, Result},
};
use serde_json::{Value, json};
use std::{
    env,
    fs::{self, File},
    io::Read as _,
    path::Path,
    process::{Command, Stdio},
    sync::atomic::{AtomicBool, Ordering},
    thread,
};

static CANCEL: AtomicBool = AtomicBool::new(false);
pub(crate) fn stopped() -> bool {
    CANCEL.load(Ordering::Acquire)
}
pub(crate) fn enabled() -> bool {
    env::var_os("PI_NANOCLIMB_BIN").is_some()
}

pub(crate) fn lease(dir: &Path) -> Result<File> {
    if dir.is_symlink() {
        return Err(Error::Usage("refusing symlinked state directory".into()));
    }
    fs::create_dir_all(dir).map_err(|e| Error::io("create state", dir, e))?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join("pi.lock"))
        .map_err(|e| Error::io("open lease", dir, e))?;
    lock.try_lock()
        .map_err(|_| Error::Usage("another NanoClimb operation owns this workspace".into()))?;
    thread::spawn(|| {
        let _ = std::io::stdin().read(&mut [0]);
        CANCEL.store(true, Ordering::Release);
    });
    Ok(lock)
}

pub(crate) fn command(req: &AgentTurnRequest<'_, '_, '_>) -> Result<Command> {
    let home = req
        .isolated_home
        .ok_or_else(|| Error::Usage("missing private Pi home".into()))?;
    let mut cmd = Command::new(env::var_os("PI_NANOCLIMB_BIN").unwrap_or_default());
    cmd.current_dir(req.work_dir).args([
        "--mode",
        "json",
        "--print",
        "--offline",
        "--no-approve",
        "--no-extensions",
        "--no-mcp",
        "--no-context-files",
        "--no-skills",
        "--no-prompt-templates",
        "--no-themes",
    ]);
    if req.ephemeral {
        cmd.arg("--no-session");
    } else {
        // One transcript per leg. Never resume the host or a sibling session.
        let session = home.nanocode_home.join("leg.jsonl");
        if req.resume_session_id.is_none() {
            File::create_new(&session)
                .map_err(|e| Error::io("create Pi transcript", &session, e))?;
        } else if !session.is_file() {
            return Err(Error::Usage("Pi transcript missing on resume".into()));
        }
        cmd.arg("--session").arg(session);
    }
    if req.ephemeral && req.event_log_path.is_none() {
        cmd.arg("--no-tools");
    } else {
        cmd.args(["--tools", "read,edit,write,bash"]);
    }
    if let Some(model) = req.model {
        cmd.arg("--model").arg(model);
    }
    if let Some(level) = req.thinking {
        cmd.arg("--thinking").arg(level);
    }
    if let Some(slot) = req.worker_slot {
        cmd.env("NANOCLIMB_WORKER_SLOT", slot.to_string());
    }
    if let Some(bin) = req.extra_path_dir {
        cmd.env("PATH", crate::agent::prepend_path_env(bin));
    }
    for (name, _) in env::vars_os() {
        if name.to_string_lossy().starts_with("PI_") {
            cmd.env_remove(name);
        }
    }
    // Read the normal provider catalog/auth directly, not copied OAuth secrets.
    let agent = env::var_os("PI_NANOCLIMB_AGENT")
        .ok_or_else(|| Error::Usage("missing Pi agent directory".into()))?;
    cmd.arg("--agent-dir")
        .arg(agent)
        .env("HOME", &home.nanocode_home)
        .env("GIT_CEILING_DIRECTORIES", req.work_dir);
    for key in ["TMPDIR", "TEMP", "TMP"] {
        cmd.env(key, &home.tmp_dir);
    }
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    Ok(cmd)
}

// Normalize only finalized public message blocks. Never persist token deltas,
// hidden reasoning blocks, model signatures or the agent_end message replay.
#[derive(Default)]
pub(crate) struct Stream {
    failure: Option<String>,
    seen: bool,
    model_start: Option<std::time::Instant>,
}
impl Stream {
    pub(crate) fn translate(&mut self, line: &str) -> Vec<String> {
        let Ok(e) = serde_json::from_str::<Value>(line) else {
            return vec![];
        };
        let mut events = vec![];
        let mut send = |kind: &str, payload: Value| {
            events.push(json!({"type":kind,"payload":payload}).to_string());
        };
        match e["type"].as_str().unwrap_or_default() {
            "session" => send("input.accepted", json!({"session_id":e["id"]})),
            "message_start" if e["message"]["role"] == "assistant" => {
                self.model_start = Some(std::time::Instant::now());
                send("model.call.started", json!({}));
            }
            "message_end" if e["message"]["role"] == "assistant" => {
                self.seen = true;
                let m = &e["message"];
                let u = &m["usage"];
                self.failure = match m["stopReason"].as_str() {
                    Some("error" | "aborted") => {
                        Some(m["errorMessage"].as_str().unwrap_or("Pi failed").to_owned())
                    }
                    _ => None,
                };
                let text = public_text(&m["content"]);
                if !text.is_empty() {
                    send("assistant.message", json!({"text":text}));
                }
                let tokens = u["totalTokens"]
                    .as_u64()
                    .filter(|n| *n > 0)
                    .unwrap_or_else(|| {
                        ["input", "output", "cacheRead", "cacheWrite"]
                            .iter()
                            .map(|k| u[*k].as_u64().unwrap_or(0))
                            .sum()
                    });
                send(
                    "model.call.completed",
                    json!({"model":m["model"],"duration_ns":self.model_start.take().map(|t|t.elapsed().as_nanos()),"usage":{"input_tokens":tokens,"cost":u["cost"]["total"]}}),
                );
            }
            "tool_execution_start" => send(
                "tool.call",
                json!({"call_id":e["toolCallId"],"tool":e["toolName"],"arguments":e["args"]}),
            ),
            "tool_execution_end" => send(
                "tool.result",
                json!({"call_id":e["toolCallId"],"result":public_text(&e["result"]["content"]),"duration_ns":e["durationMs"].as_u64().unwrap_or(0).saturating_mul(1_000_000)}),
            ),
            _ => {}
        }
        events
    }
    pub(crate) fn finish(self) -> Option<String> {
        self.failure
            .or_else(|| (!self.seen).then(|| "Pi returned no assistant message".to_owned()))
    }
}
fn public_text(v: &Value) -> String {
    v.as_array()
        .into_iter()
        .flatten()
        .filter(|b| b["type"] == "text")
        .filter_map(|b| b["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n")
}
