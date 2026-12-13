---
name: sync-upstream
description: 把原作者 Return7-T/nano-live2d-studio（remote 名稱 upstream）的新 commit 合併進這個 fork，並推到 origin（shitcodegenerator 的 fork）。使用時機：開啟專案時 hook 提示「原作者有新 commit」、使用者說「同步原作者」「拉 upstream」「更新到原作者最新版」「sync fork」時。
---

# 同步原作者更新

這個專案是 fork：
- `origin` → https://github.com/shitcodegenerator/nano-live2d-studio（自己的，可推）
- `upstream` → https://github.com/Return7-T/nano-live2d-studio（原作者，只拉不推）

自己加的東西（合併時要保住）：
- `paladin_assets/`、`public/presets/paladin-knight/`、`docs/images/paladin/`
- `scripts/build_paladin_live2d.py`、`docs/LIVE2D_CHATGPT_TUTORIAL.md`
- `src/App.tsx` 的預設清單第一個是 `/presets/paladin-knight/rig.json`
- `.claude/`（這個 skill 與 hook）

## 步驟

1. **確認工作區乾淨**：`git status --short`。有未 commit 的修改就先問使用者要 commit 還是 stash，不要自己決定。
2. **看有什麼更新**：
   ```bash
   git fetch upstream
   git log --oneline HEAD..upstream/main
   git diff --stat HEAD...upstream/main
   ```
   用一兩句話跟使用者說明這次更新的重點（看 commit 訊息）。
3. **合併**：`git merge --no-edit upstream/main`
   - 有衝突時：逐一看衝突檔。上面列的「自己加的東西」以本地為準，其餘以原作者為準；`src/App.tsx` 的預設清單要保留 paladin-knight 那一行。拿不準的衝突要問使用者。
   - `package-lock.json` 衝突：先採用原作者版本，再跑 `npm install` 重新產生。
4. **驗證**：
   - `grep -n "presets/paladin-knight/rig.json" src/App.tsx` 要找得到
   - `package.json` 有變動就跑 `npm install`
   - 跑 `npm run typecheck`，有錯誤就修
5. **推送**：使用者確認後才 `git push origin main`。**絕不推到 upstream。**
6. 回報：合併了幾個 commit、有沒有衝突、怎麼處理的、型別檢查結果。

## 注意

- fork 是公開 repo，推上去的東西任何人都看得到。
- 用 merge，不要 rebase：已經推到 origin 的歷史不要改寫。
