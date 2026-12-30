#!/usr/bin/env bash
set -euo pipefail

# The newest CHANGELOG section says what it announces (docs/PROJECT_INFO.md, "Novità").
news="$(awk '/^## /{n++} n==1' CHANGELOG.md | sed -n 's/^Novità: *//p')"
if [[ -z "${news}" ]]; then
  echo '[docs-guard] The newest CHANGELOG.md section needs a line "Novità: <id>" (ids of src/lib/whats-new.ts) or "Novità: nessuna".' >&2
  exit 1
fi
for id in ${news//,/ }; do
  if [[ "${id}" != nessuna ]] && ! grep -qF "id: \"${id}\"" src/lib/whats-new.ts; then
    echo "[docs-guard] \"Novità: ${id}\" in CHANGELOG.md is not an id of src/lib/whats-new.ts." >&2
    exit 1
  fi
done

# Fails when core project files changed but project docs were not updated.

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  exit 0
fi

if git rev-parse --verify HEAD >/dev/null 2>&1; then
  changed_files="$(git diff --name-only HEAD)"
else
  changed_files="$(git ls-files -m -o --exclude-standard)"
fi

if [[ -z "${changed_files}" ]]; then
  exit 0
fi

tracked_regex='^(package\.json|\.env\.example|drizzle\.config\.ts|migrations/[0-9][0-9][0-9][0-9]_[^/]+\.sql|src/app/layout\.tsx|src/app/\(app\)/layout\.tsx|src/components/layout/AppShell\.tsx|src/components/ai-elements/prompt-input\.tsx|src/components/chat/(ChatInterface|ChatSidebar|SettingsPanel|SourcesPanel)\.tsx|src/app/api/chat/route\.ts|src/app/api/chat/\[id\]/stream/route\.ts|src/app/api/search/route\.ts|src/app/api/conversations/route\.ts|src/app/api/conversations/\[id\]/route\.ts|src/lib/chat/(client-lifecycle|conversation-list|generation|resumable-stream|turn|turn-store|rate-limit)\.ts|src/lib/db/(schema|index)\.ts|src/lib/types\.ts|src/lib/rag/(retriever|embedder|cache|system-prompt|scripture-reference|citation-links)\.ts)$'
docs_regex='^(AGENTS\.md|docs/PROJECT_INFO\.md)$'

if echo "${changed_files}" | grep -Eq "${tracked_regex}"; then
  if ! echo "${changed_files}" | grep -Eq "${docs_regex}"; then
    echo "[docs-guard] Core project files changed but docs were not updated." >&2
    echo "[docs-guard] Update AGENTS.md or docs/PROJECT_INFO.md in the same change." >&2
    echo "" >&2
    echo "Changed core tooling files:" >&2
    echo "${changed_files}" | grep -E "${tracked_regex}" >&2 || true
    exit 1
  fi
fi

exit 0
