# NanoClimb in Pi

Commands run in the background. `stop` acts on the current Pi session; closing or reloading the session also requests cancellation. Let the coordinator finish cleanup before restarting. `run` again continues from saved records with fresh worker contexts, not the interrupted conversation. One coordinator can modify a given workspace at a time.

## Companion skill

Ask Pi to “use NanoClimb to find a worthwhile optimization in this project” or invoke it explicitly:

```text
/skill:nanoclimb Choose a metric, check the baseline and propose a bounded pilot.
/skill:nanoclimb Audit the current record for regressions and benchmark gaming.
```

The skill guides planning and review. You run the proposed `/nanoclimb` commands and confirm execution. No separate skill installation is needed.

## How it works

- `init` snapshots the project, runs the evaluator and creates `.nanoclimb/plan.json`. Repeat `--keep` to allow multiple submission files. The command must exit successfully and print a finite score, e.g. `SCORE=448`. Use `--min` or `--max`. `--eval-timeout` sets the evaluation timeout in seconds. Archive `.nanoclimb` before changing the base or initializing a new task.
- `/nanoclimb init "minimize cycles in the existing benchmark"` instead asks a **paid setup agent** to infer the submission and generate an evaluator. This also happens if any of keep, eval or direction is missing. Prefer explicit setup for reproducible experiments.
- Each leg starts from clean files and a private Pi transcript. A worker can run `nanoclimb-eval` to check a candidate at any time. The coordinator evaluates only the keep files over the frozen base and rechecks winners. The default greedy swarm shares improvements; `--swarm-mode isolated` maintains independent chains. Repeat `--seed-dir` to provide initial candidates.
- The Pi extension defaults to **one leg and no workspace writes by the coordinator** outside `.nanoclimb`. `--legs` is the total number of new legs, not legs per worker. `--apply` opts into overwriting keep files on new records. Otherwise review `.nanoclimb/best/` and copy the desired files yourself. `eval` checks the current submission; `eval --best` checks the record.
- The current Pi model and thinking level are inherited. Override with `--model provider/id` (repeat to rotate), `--thinking`, `--setup-model` on init, or `--referee-thinking` on run. Models must be available to a Pi CLI without extensions. The referee can continue a session or reset it after a plateau. Tune with `--context-window`, `--plateau-threshold`, `--referee-interval-secs`, `--hint-first-leg` or `--no-referee`. Disabling the referee does not disable later stretch hints.
- `--budget-usd` sets a persistent **cumulative** estimate across runs. `--leg-usd` sets a per-leg estimate (upstream default $45). The default leg timeout is 7,200 seconds. Usage is accounted on completed Pi messages, not during generation. Concurrent calls, missing prices, setup and interrupted calls can exceed or evade estimates. Use provider limits for hard spending controls.

## Trust boundary

Use only trusted projects, commands and models. Workers have read, edit, write and bash tools with your user privileges. Private work trees are **not OS sandboxes**. Referees and hint calls run without tools. Child Pi processes use your normal agent directory for provider configuration and auth, not a copy of its credentials. Extensions, MCP and project context loading are disabled. Workers and evaluators can still access the filesystem, environment and network. Do not start in your home directory or a parent of unrelated projects.

Ignore `.nanoclimb/` in version control: it holds source snapshots, logs, scratch data, state and records. Root `.git`, `.pi`, `.env`, `.venv`, `target`, `node_modules` and several agent directories are skipped; this is not secret scanning. Arrange dependencies outside the snapshot when needed.

## Provenance and tests

`engine/` is derived from [paradigmxyz/nanoclimb v0.4.0 at bd6ecb1](https://github.com/paradigmxyz/nanoclimb/tree/bd6ecb14aca9bb7cc5e2dcb43de90c0e142b0b43). The original CLI backend remains for compatibility tests. `engine/src/pi.rs` adapts Pi JSON events, sessions and cancellation. `climb.ts` implements the Pi command and lifecycle. Two upstream swarm test fixtures synchronize on worker progress instead of assuming evaluator speed. See [MIT](engine/LICENSE-MIT) or [Apache-2.0](engine/LICENSE-APACHE).

`npm test` builds the engine, runs its Rust tests, then drives the installed Pi CLI against a temporary loopback provider with synthetic responses. No live model credentials or paid calls required. Rebuild after Rust changes. Uninstall with `pi remove "$PWD"` from this package directory.
