# Changelog

## 0.1.0 - 2026-12-17

- Initial public release of the web-chat wire trimming plugin.
- Folds contiguous successful tool-call runs into a summary and trims long tool output, request headers, injected context, and reasoning.
- Wraps the deprecated `sessionController.page` API and the current `sessionController.events` API alongside `follow`.
- Adds Plugin Manager metadata, English and Chinese descriptions, a detail preview image, and an icon.
- Adds unit tests for the trimming helpers and the controller wrapper lifecycle.
