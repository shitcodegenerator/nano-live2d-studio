#!/usr/bin/env bash
# SessionStart hook：檢查原作者（upstream）是否有本地還沒合併的新 commit。
# 只讀取、不修改任何檔案；有更新時提示使用 sync-upstream skill。
set -u

UPSTREAM_REMOTE="upstream"
UPSTREAM_BRANCH="main"

cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" || exit 0

git remote get-url "$UPSTREAM_REMOTE" >/dev/null 2>&1 || exit 0

# 不跳出帳密詢問，網路不通就靜默略過
if ! GIT_TERMINAL_PROMPT=0 git fetch --quiet "$UPSTREAM_REMOTE" "$UPSTREAM_BRANCH" 2>/dev/null; then
  exit 0
fi

ref="$UPSTREAM_REMOTE/$UPSTREAM_BRANCH"
count=$(git rev-list --count "HEAD..$ref" 2>/dev/null || echo 0)
[ "$count" -gt 0 ] || exit 0

log=$(git log --oneline --no-decorate -10 "HEAD..$ref")

jq -n --arg count "$count" --arg log "$log" '{
  systemMessage: ("⬆️ 原作者 Return7-T/nano-live2d-studio 有 " + $count + " 個新 commit 尚未合併"),
  hookSpecificOutput: {
    hookEventName: "SessionStart",
    additionalContext: ("upstream/main 有 " + $count + " 個本地尚未合併的 commit：\n" + $log + "\n\n在回覆使用者第一則訊息時，先用一句話告知有原作者更新，並詢問是否要用 sync-upstream skill 合併。使用者同意前不要自行合併。")
  }
}'
