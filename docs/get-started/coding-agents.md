# Connect AmphionLive to your coding agent

AmphionLive handles voice. Your agent uses its own model and account for project work. If it already answers typed questions, keep your current sign-in.

[Connect a voice model](hosts/web.md#connect-a-model), then find your agent below. Skip the install command if you already installed its plugin.

Run install commands from the AmphionLive checkout.

## Pi

```bash
./scripts/install.sh --host pi
```

Restart Pi. Use `/login` if needed, then `/model` to choose a coding model. Run `/live`.

## Claude Code

```bash
./scripts/install.sh --host claude
```

Start `claude` and sign in if prompted. You can also use `ANTHROPIC_API_KEY`. Run `/live`.

## Codex CLI

```bash
./scripts/install.sh --host codex
amphionlive-codex doctor --test
```

If prompted, sign in with `codex login`. In Codex, open `/hooks` and review the AmphionLive hooks. Approve the ones you trust, rerun the check, then type `$live`.

## DSH

```bash
./scripts/install.sh --host dsh
```

Quit and reopen DSH. If needed, add a provider under **Settings → Models**. Open a conversation and click the microphone.

## Try a task

Ask “What files are in this folder?” You should see the agent work in the same conversation and hear a spoken answer.
