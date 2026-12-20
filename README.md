# pi-nanoclimb

Give [Pi](https://pi.dev/) a file to improve and a command that scores it. Workers try changes in separate copies of your project. [NanoClimb](https://github.com/paradigmxyz/nanoclimb) rechecks the best result and saves it in `.nanoclimb/best/` for you to review.

This independent port uses NanoClimb’s Rust engine with Pi as the agent. You don’t need nanocode.

## Install from source

The npm release is [in preparation](RELEASING.md). For now, build once from source. You’ll need Pi on your PATH, Node.js 24, Rust 1.97+ with Cargo, and a Unix shell.

```sh
git clone https://github.com/erayack/pi-nanoclimb.git
cd pi-nanoclimb
npm run build
pi install "$PWD"
```

## Try it

The included Python example asks Pi to schedule instructions in fewer clock cycles. Start in a temporary directory:

```sh
work=$(mktemp -d)
cp engine/examples/toy-schedule/*.py "$work/"
cd "$work" && pi
```

In Pi, run these commands one at a time. The baseline is **448 cycles**. Measuring it makes no model calls.

```text
/nanoclimb init --keep schedule.py --eval 'python3 eval.py' --min --unit cycles
/nanoclimb status
```

Ready to try beating it? This starts two workers using your current Pi model for four attempts in total:

```text
/nanoclimb run --workers 2 --legs 4 --budget-usd 5 --leg-timeout 600
```

Use `/nanoclimb stop` to stop early or `/nanoclimb eval --best` to verify the winner. The coordinator won’t overwrite your original files unless you pass `--apply`.

**Use trusted projects only.** Workers can run shell commands as your user. The dollar budget is a cumulative estimate, not a hard spending limit.

For your own project, try `/skill:nanoclimb Help me choose a metric and check the baseline.` See the [guide](GUIDE.md) for evaluator design, worker settings and tests.

[MIT](engine/LICENSE-MIT) or [Apache-2.0](engine/LICENSE-APACHE) · Based on [Paradigm’s NanoClimb v0.4.0](https://github.com/paradigmxyz/nanoclimb/tree/bd6ecb14aca9bb7cc5e2dcb43de90c0e142b0b43).
