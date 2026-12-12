# 網站小助理共用：找出在這個資料夾裡跑的小助理程式（start.sh、watchdog.sh 會載入這支）
# 只看「工作資料夾就是這裡」而且是用 bash 跑 start.sh、用 node 跑 helper.mjs 的程式，不會動到其他東西

HELPER_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)

# find_helper bash start.sh 或 find_helper node helper.mjs → 找到的程式編號放在 FOUND 陣列（不含自己）
find_helper() {
  FOUND=()
  local d p args a
  for d in /proc/[0-9]*; do
    p=${d#/proc/}
    [ "$p" = "$$" ] && continue
    [ "$d/cwd" -ef "$HELPER_DIR" ] || continue
    mapfile -d '' args 2>/dev/null < "$d/cmdline" || continue
    [ ${#args[@]} -ge 2 ] || continue
    [ "${args[0]##*/}" = "$1" ] || continue
    for a in "${args[@]:1}"; do
      if [ "${a##*/}" = "$2" ]; then FOUND+=("$p"); break; fi
    done
  done
}
