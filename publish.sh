#!/usr/bin/env bash
# One-time launch: creates the GitHub repo, pushes, adds topics, issues and the v1.0.0 release.
# Needs: gh logged in as vinay-tr, a clean working tree on main.
set -euo pipefail
cd "$(dirname "$0")"

REPO=vinay-tr/trajectory-assert

user=$(gh api user --jq .login)
[ "$user" = "vinay-tr" ] || { echo "gh is logged in as $user, expected vinay-tr" >&2; exit 1; }
[ "$(git branch --show-current)" = "main" ] || { echo "not on main" >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "working tree is not clean" >&2; exit 1; }
npm test
issues=$(node scripts/issues.js)

gh repo create "$REPO" --public --source . --remote origin --push \
  --description "Run YAML assertion rules over Claude Code and Codex session logs. Deterministic, no LLM, zero dependencies."

gh repo edit "$REPO" \
  --add-topic claude-code --add-topic codex --add-topic ai-agents \
  --add-topic testing --add-topic ci --add-topic cli

gh api --method PUT "repos/$REPO/private-vulnerability-reporting" --silent ||
  echo "warning: turn on private vulnerability reporting in the repo settings" >&2

while IFS= read -r issue; do
  field() { node -p 'JSON.parse(process.argv[1])[process.argv[2]]' "$issue" "$1"; }
  field body | gh issue create --repo "$REPO" --title "$(field title)" --label "$(field labels)" --body-file -
done <<< "$issues"

gh release create v1.0.0 --repo "$REPO" --target main --title v1.0.0 --notes \
"First release. Nine assertion types over Claude Code and Codex session logs, with an exit code for CI.

Codex support is written from the Codex source and tested on synthetic logs; reports from real rollouts are welcome."

echo "Done: https://github.com/$REPO"
