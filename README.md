# recall-check

Do your AI assistants remember what you told the others? If you share one memory between several of them (an MCP
memory server), this checks that it works end to end: it saves ten made-up facts, buries them under unrelated notes,
then asks each assistant for them and scores the answers. A fact that changed only counts with the new value.

    git clone https://github.com/FieldHacker/recall-check && cd recall-check
    npm test
    node recall-check.mjs                                   # the built-in example memory, no AI, no network
    node recall-check.mjs --only claude,codex               # ask the real assistants (uses your plan)
    node recall-check.mjs --config examples/official-memory.json   # the official MCP memory server (downloads it)

For CI, run `node recall-check.mjs --json` to print the report as a single JSON object:
`{"ok":true,"results":[{"who":"direct","right":10,"of":10,"missed":[]}]}`.
The flag changes only the report format. Exit codes stay the same: 0 for a pass, 1 for a failed check,
and 2 for an error such as a missing config file. Errors still go to stderr.

Needs Node 20 or newer. Asking `claude` or `codex` needs that command installed and signed in. Exit code 0 means every
assistant that could be asked got at least 9 of 10. If a command isn't on your PATH, set `RECALL_CHECK_CLAUDE` or
`RECALL_CHECK_CODEX` to its full path.

Claude is started with only your memory server, and Codex without your Codex settings and with account apps, plugins and web search switched off. Codex keeps its own
built-in tools, in a read-only sandbox. A newer Codex could add something on by default, so check before you rely on it.

## Your own memory server

Copy `examples/notes.json` to `examples/my-memory.json`, change these, and pass it with `--config`. Relative paths
in `server` start from the config's folder.

| key | meaning |
|---|---|
| `server` | how to start your memory server (stdio). `{tmp}` is a fresh folder for each run |
| `save` | the tool that stores one fact. `{id}` and `{fact}` are filled in |
| `search` | the tool used by the `direct` check. `{question}` is filled in |
| `readTools` | the only tools the assistants may use (defaults to the search tool) |
| `askers` | any of `direct`, `claude`, `codex` |
| `throwaway` | must be `true`: the run **writes made-up facts into this memory**, so use a spare store |

## What it does not check

- Whether an assistant remembers to *save* what you tell it. The check starts from saved facts.
- Gemini and other assistants without a headless command here.
- Hosted memory servers that need a web sign-in.

## How it was made

Built with AI help (Claude). The built-in example and the official MCP memory server have been run with signed-in
Claude and Codex on Windows. Not tried on macOS.
