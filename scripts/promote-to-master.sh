#!/usr/bin/env bash
# Opens a PR develop -> master listing every merged work package, then merges it. Run at a slice milestone.
set -e
cd "${1:-/d/WorkSpace_Indie/AI_STEAM/steam_003}"
git fetch -q origin
ahead=$(git rev-list --count origin/master..origin/develop)
[ "$ahead" = "0" ] && { echo "nothing to promote"; exit 0; }
body=$(git log --no-merges --format='- %s' origin/master..origin/develop | head -60)
url=$(gh pr create --base master --head develop --title "release: ${2:-slice} (develop -> master, $ahead commits)" --body "$body" 2>/dev/null || gh pr view develop --json url -q .url)
echo "$url"
gh pr merge "$url" --merge --delete-branch=false
