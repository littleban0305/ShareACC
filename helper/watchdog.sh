#!/data/data/com.termux/files/usr/bin/bash
# 網站小助理看門狗：crond 每 15 分鐘執行一次（setup-keepalive.sh 會設定好）
#   - 小助理沒在跑（例如 Termux 視窗被關掉）→ 在背景重新啟動
#   - 小助理還在但超過 5 分鐘沒心跳（卡住）→ 關掉它，start.sh 會自動重開
cd "$(dirname "$0")"
source ./procs.sh
LOG="$HOME/helper.log"
stamp() { date '+%Y-%m-%d %H:%M:%S'; }

# 紀錄檔太大就只留最後 2000 行
if [ -f "$LOG" ] && [ "$(wc -c < "$LOG")" -gt 1000000 ]; then
  tail -n 2000 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi

find_helper bash start.sh
if [ ${#FOUND[@]} -eq 0 ]; then
  echo "[$(stamp)] 看門狗：小助理沒在跑，重新啟動" >> "$LOG"
  nohup bash ./start.sh >> "$LOG" 2>&1 &
  exit 0
fi

last=$(cat .alive 2>/dev/null || echo 0)
now=$(date +%s)
if [ $((now - last)) -gt 300 ]; then
  find_helper node helper.mjs
  if [ ${#FOUND[@]} -gt 0 ]; then
    echo "[$(stamp)] 看門狗：小助理超過 5 分鐘沒心跳，重新啟動" >> "$LOG"
    kill "${FOUND[@]}" 2>/dev/null
  fi
fi
