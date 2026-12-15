#!/usr/bin/env bash
# Marks a Renovate PR as waiting on a human: adds the needs-manual-review
# label, then posts a "Needs human review" comment whose last line is the
# judged marker for HEAD_SHA, so later sweeps skip this commit.
#
# The label goes on first and must succeed. If it fails, nothing marks the
# commit as judged and the next sweep tries again, rather than leaving a PR
# that every sweep skips but the label filter doesn't show.
#
# Env: GH_TOKEN, GITHUB_REPOSITORY, PR_NUMBER, HEAD_SHA, REASON.
set -euo pipefail

# Bind the referral to the commit collect evaluated; if renovate pushed since,
# the next sweep evaluates the new head.
current=$(gh pr view "$PR_NUMBER" --repo "$GITHUB_REPOSITORY" --json headRefOid --jq .headRefOid)
if [ "$current" != "$HEAD_SHA" ]; then
  echo "Head moved from $HEAD_SHA to $current since collect; not flagging."
  exit 0
fi

gh pr edit "$PR_NUMBER" --repo "$GITHUB_REPOSITORY" --add-label needs-manual-review
gh pr comment "$PR_NUMBER" --repo "$GITHUB_REPOSITORY" \
  --body "$(printf 'Needs human review: %s\n\n<!-- renovate-approve: judged %s -->' "$REASON" "$HEAD_SHA")"
