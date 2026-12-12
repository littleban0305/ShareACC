#!/data/data/com.termux/files/usr/bin/bash
# 網站小助理：讓手機不睡死，當掉或斷網就 10 秒後自動重開，每次重開順便更新到 GitHub 上的最新版
cd "$(dirname "$0")"
termux-wake-lock 2>/dev/null

update() {
  git -C .. pull --ff-only -q 2>/dev/null
  # package.json 有更新（例如多了新套件）就自動重新安裝
  if [ ! -f node_modules/.package-lock.json ] || [ package.json -nt node_modules/.package-lock.json ]; then
    npm install --omit=dev --no-audit --no-fund && touch node_modules/.package-lock.json
  fi
}

update
while true; do
  node helper.mjs
  echo "網站小助理停止了，10 秒後重新啟動…"
  sleep 10
  update
done
