## Agent skills

### Issue tracker

Issues and specs are tracked as local markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the five default triage roles (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`) recorded as `Status:` lines. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context layout (`GLOSSARY.md` and `docs/adr/` at the repo root). See `docs/agents/domain.md`.

## UI components

For interactive UI controls and icons, prefer mature, popular, actively maintained component libraries that fit the existing stack (e.g. Radix UI primitives, Lucide icons) over hand-rolled implementations.

For dialogs and select menus, reuse the shared thin wrappers (`src/components/ModalDialog.tsx`, `src/components/SelectDropdown.tsx`) and verify interactive changes against `docs/agents/ui-acceptance-checklist.md`.
