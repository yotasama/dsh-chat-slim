# dsh-chat-slim

[中文](README.zh.md)

A host plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) that makes long Web chat histories smaller to transfer and easier to read.

> **Scope:** `dsh-chat-slim` trims what the Web client receives. It does **not** compress model context, reduce token usage, change tool execution, or rewrite the durable session log. It is complementary to context-compaction plugins, not a replacement for them.

## What it changes

- Folds a contiguous run of two or more successful tool calls and results into one synthetic tool/result pair named `Tool call summary`. The summary reports the call count, step count, and the most frequent tools.
- Shortens tool arguments and results. Successful tool output is capped at 300 characters and failed output at 1,024 characters; error details are preserved.
- Keeps only one copy of each distinct request header per history window and removes tool descriptions from request headers.
- Collapses injected context (including `runtime-context`, `time-context`, and `skill-catalog`) and drops repeated setup noise.
- Reduces reasoning content to an 80-character preview. Snapshots keep only the latest assistant reasoning, and history pages omit reasoning entirely.
- Truncates real user text only above 50,000 characters.
- Preserves sequence positions with inert `x` events marked `ignorable: true`, because the browser journal requires a contiguous sequence.

The full, untrimmed data remains in the session log on disk.

## Install

```sh
dsh plugin --profile web add dsh-chat-slim
```

From GitHub before or instead of an npm release:

```sh
dsh plugin --profile web add github:yotasama/dsh-chat-slim
```

There are no dependencies or build scripts. Pinning a version (for example `dsh-chat-slim@0.1.0`) is recommended when trying a release you just published, because pnpm may resolve an unpinned spec to a version that is at least 24 hours old.

## Verify

1. Open the **Plugins** page and confirm **Chat slim** is installed with the chat-bubble icon and that its detail page shows the preview image.
2. Open a long session, reload it, and find a run of at least two successful tool calls. It should appear as one **Tool call summary** row. Long tool output should contain markers such as `…[omitted 120 chars]`.
3. Disable **Chat slim** on the **Plugins** page and reopen the session. The original full history should return, because the log was never changed.

## Disable and remove

To stop trimming, disable **Chat slim** on the **Plugins** page. No settings page or configuration is required.

```sh
# remove the bundle from a profile
dsh plugin --profile web remove dsh-chat-slim
```

## Compatibility and limitations

- **DSH versions:** requires `^0.3.0-rc.2`; tested against DSH 0.3.0-rc.2. Use the DSH version's own Node requirement (Node `^24.22.3 || >=26.13.1` at the time of writing).
- **Implementation:** this is a host-side plugin that wraps `sessionController.follow`, `page`, and `events`. `page` is deprecated in favour of `events`; both are wrapped so current and future clients are covered. These are internal method shapes, so a DSH upgrade may require a plugin update. The version range is intentionally capped.
- **Other clients:** trimming happens at the session controller, so every client that uses those methods sees the trimmed payload, not only the stock Web chat.
- **UI labels:** the generated summary and omission labels are in English.
- **Interaction with other plugins:** avoid stacking another plugin that also rewrites session history. Multiple wrappers can double-trim the same window or fight over surface records.
- **Not for API consumers:** synthetic tool summaries and inert `x` records exist only on the wire. Code that needs exact historical tool output should read the session log or run with this plugin disabled.
- **No performance guarantee:** the plugin reduces payload and render work in principle, but no benchmark is included; the gain depends on the session and its tool output.
- **Not affiliated with DeepSeek.** It is a community plugin.

Original tool output is not shown by the compacted view. Disable the plugin and reopen the session to see it, or inspect/export the session log with DSH tooling.

## Development

Requires a Node version supported by DSH. There are no runtime dependencies.

```sh
npm test          # unit tests for the trimming rules and controller wrapper
node --check index.js
node --check transform.js
```

The tests use only Node's built-in test runner. They cover the pure trimming helpers and the `follow`, `page`, and `events` wrapper lifecycle, including cleanup and failure fallback.

```text
index.js          plugin entry: wraps sessionController.follow/page/events
transform.js      pure wire-trimming helpers
locale/           Plugin Manager title and description (en, zh)
docs/             detail page and preview image
test/             unit tests and event fixtures
cordis.patch.yml  bundle patch that inserts the host plugin row
```

## License

MIT
