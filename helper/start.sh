#!/data/data/com.termux/files/usr/bin/bash
# 網站小助理：讓手機不睡死，當掉或斷網就 10 秒後自動重開，每次重開順便更新到 GitHub 上的最新版
# 已經有一個小助理在跑的話（例如開機自動啟動的），會先把它關掉，保證只有一個
cd "$(dirname "$0")"
source ./procs.sh

find_helper bash start.sh
if [ ${#FOUND[@]} -gt 0 ]; then
  echo "關掉正在跑的小助理，改由這裡執行…"
  kill "${FOUND[@]}" 2>/dev/null
fi
find_helper node helper.mjs
[ ${#FOUND[@]} -gt 0 ] && kill "${FOUND[@]}" 2>/dev/null

termux-wake-lock 2>/dev/null
# 看門狗靠 crond 每 15 分鐘叫一次（有跑過 setup-keepalive.sh 才有）；已經在跑的話這行什麼都不做
command -v crond >/dev/null && crond 2>/dev/null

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
