# Changelog

## 0.1.0 - 2026-12-17

- Initial public release of the web-chat wire trimming plugin.
- Folds contiguous runs of at least two successful tool calls into a summary; a single successful call stays expanded with its result truncated.
- Trims long tool output, request headers, injected context, and reasoning.
- Wraps the deprecated `sessionController.page` API and the current `sessionController.events` API alongside `follow`.
- Exposes a validated Config for the label language and output caps.
- Restores the controller wrappers through `ctx.effect` when the plugin unloads or hot-reloads.
- Adds Plugin Manager metadata, English and Chinese descriptions, a detail preview image, and an icon.
- Adds unit tests for the trimming helpers, Config defaults and validation, and the controller wrapper lifecycle.
