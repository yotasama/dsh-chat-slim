# Changelog

## 0.2.0 - 2026-12-26

- Add per-request minimal mode (`chatSlim: 'minimal' | 'aggressive' | 'max' | true`) for `session/follow`, `session/page`, and `session/events`.
- Completed turns keep only human messages, final assistant replies (text or images), turn boundaries, and control events; open turns collapse process events into `chat-slim/status` (`thinking` / `tool`) events.
- Minimal records and live events drop omitted entries (sparse `seq`), keeping one inert `x` boundary marker only for an otherwise empty page.
- Minimal assistant streams keep text deltas and image blocks, blank reasoning deltas, and replace tool-argument, usage, and non-text block chunks with inert `slim/noop` chunks.
- Recognize the gateway-safe sentinel (`maxMessages: 499`, `turnWindow: { minMessages: 49, minTurns: 2 }`) and restore the standard window before invoking the original controller.

## 0.1.0 - 2026-12-17

- Initial public release of the web-chat wire trimming plugin.
- Folds contiguous runs of at least two successful tool calls into a summary; a single successful call stays expanded with its result truncated.
- Trims long tool output, request headers, injected context, and reasoning.
- Wraps the deprecated `sessionController.page` API and the current `sessionController.events` API alongside `follow`.
- Exposes a validated Config for the label language and output caps.
- Restores the controller wrappers through `ctx.effect` when the plugin unloads or hot-reloads.
- Adds Plugin Manager metadata, English and Chinese descriptions, a detail preview image, and an icon.
- Adds unit tests for the trimming helpers, Config defaults and validation, and the controller wrapper lifecycle.
