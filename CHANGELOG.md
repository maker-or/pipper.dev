# Changelog

Each release's notes live here. Add entries under **Unreleased** as you work;
`bun run release:bump` moves them into a dated version section and the release
publish step reuses that text as the GitHub release notes.

## Unreleased

## 0.0.26 - 2026-12-01

- Usage limits tab: provider tabs (Claude, Antigravity, Codex) and cards that show each account's quota and pace.
- Antigravity quota hits are shown as usage limits instead of generic errors.
- macOS builds are signed with a Developer ID certificate and notarized.
- In-app updates: an update button in the header (download, progress, restart) and Settings → Updates. Downloaded updates also install on the next quit.
