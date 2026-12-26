# dsh-chat-slim

[中文](README.zh.md)

A host plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH) that makes long Web chat histories smaller to transfer, faster to load, and easier to read.

> **Scope:** `dsh-chat-slim` trims what the Web client receives. It does **not** compress model context, reduce token usage, change tool execution, or rewrite the durable session log. It is complementary to context-compaction plugins, not a replacement for them.

## What it changes

- Folds a contiguous run of two or more successful tool calls and their results into one synthetic tool/result pair named `Tool call summary`. The summary reports the call count, step count, and the most frequent tools. A single successful call stays expanded.
- Shortens tool arguments and results. By default, successful tool output is capped at 300 characters and failed output at 1,024 characters; error details are preserved.
- Keeps only one copy of each distinct request header per history window; request headers keep the call configuration and tool names, while tool descriptions and input schemas are omitted.
- Collapses injected context (including `runtime-context`, `time-context`, and `skill-catalog`) into omission markers or drops it in history pages.
- Reduces reasoning content to an 80-character preview by default. Snapshots keep only the latest assistant reasoning, and history pages omit reasoning entirely.
- Truncates real user text only above 50,000 characters by default.
- Preserves sequence positions with inert `x` events marked `ignorable: true`, because the browser journal requires a contiguous sequence.

The full, untrimmed data remains in the session log on disk.

## Per-request minimal mode

The default trimming applies to every client. A client that wants only minimal session content can pass `chatSlim: 'minimal'` (also accepts `'aggressive'`, `'max'`, or `true`) in the arguments of `session/follow`, `session/page`, or `session/events`:

- **Completed turns:** only real human messages, the final assistant reply (text/images), and turn boundaries plus a small set of control events (title, model, permissions, approvals, retries) are kept. Tool calls, tool results, reasoning, request headers, usage, and intermediate assistant messages are dropped.
- **Open turns:** human messages and assistant text already shown stay; all other process events collapse into one `chat-slim/status` event whose `data.status` is `thinking` or `tool`, with a localized `text` fallback.
- **Assistant streams:** text deltas and image blocks are kept; reasoning deltas are blanked, and tool-argument deltas, usage, and other block boundaries become inert `slim/noop` chunks.
- The mode is per request and does not affect default requests or other clients; omitting the field keeps the previous behavior unchanged.
- Minimal mode drops omitted events, so `seq` values can be sparse; clients must tolerate gaps. If every event in a page is omitted, one inert `x` boundary marker remains so pagination can advance.
- Because the DSH Gateway strips undeclared request fields, clients may also send the standard window `maxMessages: 499` with `turnWindow: { minMessages: 49, minTurns: 2 }` as a minimal-mode sentinel. The plugin restores `maxMessages: 500` and `turnWindow: { minMessages: 50, minTurns: 2 }` before calling the original controller (history pages drop `turnWindow`). The sentinel is a valid standard request even when the plugin is absent.

## Measured payload reduction

Measured by the author: replaying 78 real session logs through the plugin's transform and simulating the stock Web client's first-page request (up to 500 messages per page), the transferred payload shrinks by about 90% on average (median 90.4%, range 83.6%–96.5%). The best single session saves 96.5% on its first page (3.46 MB → 124 KB); the largest first page measured drops from 7.88 MB to 779 KB. Gains depend on how tool-heavy the session is.

## Why the stock protocol still sends a lot

Much of what the history protocol re-sends is content users never look at and the chat UI does not render:

- **Token-delta streams** embedded in every persisted assistant message. They only matter during live generation; reloaded history never reads them, yet they are re-sent on every page (55 MB of JSON in the largest session measured).
- **Injected context** (`runtime-context`, `time-context`, `skill-catalog`), which the chat UI does not render at all.
- **Tool descriptions and input schemas** inside repeated `request/header` blocks; the UI shows the prompt text, not the schemas.
- **Full tool output**, most of which is noise when reviewing history.

The stock pagination bounds the *message count*, not the *byte count*: a page holds up to 500 messages, but every tool call, tool result, step boundary, header, and injected context between them rides along unbounded, and persisted events are passed through verbatim. There is no per-event or per-page size cap, so a single very long turn or a tool-heavy page is transferred whole — and the `follow` opening snapshot plus every "load earlier" page repeat it.

This matters most when the DSH host runs remotely (server, VPS, container) and the Web UI is opened from a bandwidth-limited client: opening or scrolling a long session then pulls megabyte-scale pages across the constrained link. `dsh-chat-slim` removes the ignored content from the wire — roughly 90% less traffic and load time — while leaving the on-disk session log and the model context untouched.

## Install

```sh
dsh plugin --profile web add dsh-chat-slim
```

From the Web UI, open **Plugins** → **Add plugin**, enter `dsh-chat-slim`, install it, and choose **Enable now** in the finished dialog. Closing the dialog instead leaves it installed but off; switch **Chat slim** on later from **Plugins**.

From GitHub before or instead of an npm release:

```sh
dsh plugin --profile web add github:yotasama/dsh-chat-slim
```

There are no build scripts. The single peer dependency, `@deepseek-ai/schemastery`, is provided by DSH. Pinning a version (for example `dsh-chat-slim@0.2.0`) is recommended when trying a release you just published, because pnpm may resolve an unpinned spec to a version that is at least 24 hours old.

## Verify

1. Open the **Plugins** page and confirm **Chat slim** is installed, enabled, and shows the chat-bubble icon; its detail page should show the preview image.
2. Open a long session and reload it. A run of at least two successful tool calls should appear as one **Tool call summary** row. A single successful call stays expanded, and its long tool output should contain markers such as `…[omitted 120 chars]`.
3. Disable **Chat slim** on the **Plugins** page and reopen the session. The original full history should return, because the log was never changed. If the open session still shows trimmed entries, reload the page.

## Configuration

The plugin works with its defaults. To change them, add an id-targeted override to your profile's `cordis.patch.yml`; on a loopback browser, the Settings header's **Open configuration file** action opens that file.

```yaml
- id: dsh-chat-slim
  config:
    language: zh
    maxToolResultChars: 500
```

A matching patch replaces the row's whole `config`; fields you omit use the defaults below.

| Field | Default | Accepted values | Meaning |
|---|---|---|---|
| `language` | `en` | `en`, `zh` | Labels used by the synthetic summary and omission markers. |
| `maxToolResultChars` | `300` | 1–1,000,000 | Character cap for successful tool output. |
| `maxFailedToolResultChars` | `1024` | 1–1,000,000 | Character cap for failed tool output. |
| `maxReasoningPreviewChars` | `80` | 1–10,000 | Character cap for reasoning previews in live frames and follow snapshots; history pages omit reasoning. |
| `maxUserTextChars` | `50000` | 1–10,000,000 | Character cap for real user text. |

Values outside the accepted range prevent the plugin row from activating.

## Disable and remove

To stop trimming, disable **Chat slim** on the **Plugins** page. No configuration is required to disable it.

```sh
# remove the bundle from a profile
dsh plugin --profile web remove dsh-chat-slim
```

## Compatibility and limitations

- **DSH versions:** requires `^0.3.0-rc.2`; tested against DSH 0.3.0-rc.2. Use the DSH version's own Node requirement (Node `^24.22.3 || >=26.13.1` at the time of writing).
- **Implementation:** this is a host-side plugin that wraps `sessionController.follow`, `page`, and `events`. `page` is deprecated in favour of `events`; both are wrapped so current and future clients are covered. These are internal method shapes, so a DSH upgrade may require a plugin update. The range `^0.3.0-rc.2` accepts DSH 0.3.x versions up to `<0.4.0`.
- **Other clients:** trimming happens at the session controller, so every client that uses those methods sees the trimmed payload, not only the stock Web chat.
- **Labels:** the generated summary and omission labels follow the `language` setting (`en` by default; `zh` is available).
- **Interaction with other plugins:** avoid stacking another plugin that also rewrites session history. Multiple wrappers can double-trim the same window or fight over surface records.
- **Not for API consumers:** synthetic tool summaries and inert `x` records exist only on the wire. Code that needs exact historical tool output should read the session log or run with this plugin disabled.
- **No performance guarantee:** see [Measured payload reduction](#measured-payload-reduction) for the author's numbers; the actual gain still depends on your sessions and tool output.
- **Not affiliated with DeepSeek.** It is a community plugin.

Original tool output is not shown by the compacted view. To see it, disable the plugin and reopen the session; if the open session still shows trimmed entries, reload the page. You can also read the complete durable history without disabling the plugin with **Copy Session as Markdown** or **Download session log** from the Session Header's more-actions menu, or with `/export`.

## Development

Requires a Node version supported by DSH. DSH provides the single peer dependency, `@deepseek-ai/schemastery`; it is also listed as a dev dependency so the tests can import the plugin directly.

```sh
npm install       # dev dependency for direct tests
npm test          # unit tests for the trimming rules and controller wrapper
node --check index.js
node --check transform.js
```

The tests use only Node's built-in test runner. They cover the pure trimming helpers and the `follow`, `page`, and `events` wrapper lifecycle, including cleanup and failure fallback.

```text
index.js          plugin entry: Config, lifecycle, and sessionController wrappers
transform.js      configurable wire-trimming helpers
locale/           Plugin Manager title and description (en, zh)
docs/             detail page and preview image
test/             unit tests and event fixtures
cordis.patch.yml  bundle patch that inserts the host plugin row
```

## License

MIT
