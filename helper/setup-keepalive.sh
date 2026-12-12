#!/data/data/com.termux/files/usr/bin/bash
# 只要跑一次：設定開機自動啟動（要先裝好 Termux:Boot 並打開過一次）＋每 15 分鐘的看門狗
set -e
cd "$(dirname "$0")"
HELPER_DIR=$(pwd -P)

echo "① 安裝 cronie（看門狗定時執行用）"
pkg install -y cronie

echo "② 設定開機自動啟動"
mkdir -p "$HOME/.termux/boot"
rm -f "$HOME/.termux/boot/start-relay.sh"
cat > "$HOME/.termux/boot/start-helper.sh" <<BOOT
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock
crond
exec bash "$HELPER_DIR/start.sh" >> "\$HOME/helper.log" 2>&1
BOOT
chmod +x "$HOME/.termux/boot/start-helper.sh"

echo "③ 設定看門狗（每 15 分鐘檢查一次）"
( crontab -l 2>/dev/null | grep -v 'helper/watchdog.sh' || true
  echo "*/15 * * * * bash $HELPER_DIR/watchdog.sh" ) | crontab -
crond 2>/dev/null || true

chmod +x start.sh watchdog.sh
echo
echo "設定完成。現在可以用 ./start.sh 啟動小助理。"
echo "之後關掉 Termux 視窗，看門狗 15 分鐘內會在背景叫醒它；手機重開機也會自動啟動。"
echo "背景執行的紀錄在 ~/helper.log（看最新的：tail -f ~/helper.log）"
