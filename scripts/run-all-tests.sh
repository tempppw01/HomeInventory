#!/bin/sh
# 一次跑完**全部**验收套件(清单从 package.json ∪ ci.yml 派生;顺序敏感:接口类先跑,UI 类后跑)。
#   BASE_URL=... PROBE_PASS=... npm run test:all
#   BASE_URL=... PROBE_PASS=... sh scripts/run-all-tests.sh --list   # 只看计划,不跑
#
# 这份清单**从 package.json 的 test:* 派生**,不再手写 —— 此前手写的 18 条与实际 64 个套件
# 已经漂开很久,而脚本结尾照样打印「全部套件通过」:跑一次就以为全覆盖了,其实四十多个套件
# 一次都没跑(2026-11-29 实测)。清单派生之后不存在「悄悄少跑」这回事;
# 确实跑不了的(需要专用环境)列在下面 SKIP_REASONS 里,并在结尾如实报告跳过了几个。
set -u
cd "$(dirname "$0")/.."

BASE_URL="${BASE_URL:-http://127.0.0.1:3001}"
export BASE_URL

# 需要**专用环境**、单实例跑不了的:列出来并给出原因(结尾会如实报告,不许悄悄跳过)。
SKIP_REASONS="$(cat <<'EOF'
verify-first-run-journey	需要空库实例(它是「从 0 到 1」的旅程)
verify-shopping-list-ui	需要空库实例(首屏要挑到探针物品)
verify-backup-migration	需要第二份空库实例(给 SOURCE_URL / TARGET_URL 就会跑)
verify-schema-outdated	需要第二份「旧结构」实例(BASE_OLD_URL;CI 里是把库复制后删掉两列)
scale-perf-test	性能报告(不是断言套件,需要大规模数据)
EOF
)"

# 套件清单 = **package.json 的 test:* ∪ ci.yml 里跑到的**(去重,按出现顺序)。
# 只按 package.json 派生还不够:CI 里有 16 个套件**不在** test:* 里(verify-consume-chain、
# verify-image-assets、verify-schema-outdated、verify-upgrade-path …),那份清单同样会悄悄少跑。
# 两个来源取并集,才算真的「全部」。辅助脚本(建号 / 造种子)不是断言套件,排除。
SUITES="$(node -e '
const fs = require("fs");
const pkg = require("./package.json");
const helpers = new Set(["make-probe-accounts", "seed-ci-fixtures"]);
const seen = new Set();
const out = [];
const push = (name) => {
  if (!name || helpers.has(name) || seen.has(name)) return;
  seen.add(name);
  out.push(name);
};
for (const key of ["test:api", "test:ui", "test:p2", "test:auth", "test:backup", "test:edge", "test:scale"]) {
  for (const match of String(pkg.scripts[key] ?? "").matchAll(/scripts\/([\w-]+)\.mjs/g)) push(match[1]);
}
for (const match of fs.readFileSync(".github/workflows/ci.yml", "utf8").matchAll(/node scripts\/([\w-]+)\.mjs/g)) push(match[1]);
// 打满登录额度的套件必须最后跑:否则它之后的套件全都会因为「稍后再试」而红
const last = "verify-login-rate-limit";
const at = out.indexOf(last);
if (at >= 0) { out.splice(at, 1); out.push(last); }
process.stdout.write(out.join(" "));
')"

skipped=""
is_skipped() {
  case " $skipped " in *" $1 "*) return 0 ;; esac
  # 换机迁移:调用者自己给了两个实例就照跑
  if [ "$1" = "verify-backup-migration" ] && [ -n "${SOURCE_URL:-}" ] && [ -n "${TARGET_URL:-}" ]; then return 1; fi
  while IFS="$(printf '\t')" read -r name reason; do
    [ "$name" = "$1" ] && return 0
  done <<EOF
$SKIP_REASONS
EOF
  return 1
}

if [ "${1:-}" = "--list" ]; then
  echo "计划:unit 组 + $(printf '%s' "$SUITES" | wc -w) 个套件"
  echo "跳过:"
  printf '%s\n' "$SKIP_REASONS" | while IFS="$(printf '\t')" read -r name reason; do
    printf '  - %s —— %s\n' "$name" "$reason"
  done
  exit 0
fi

FAILED=0
SKIPPED=0
RAN=0
run() {
  label="$1"
  shift
  printf '\n=== %s ===\n' "$label"
  if "$@"; then
    RAN=$((RAN + 1))
  else
    RAN=$((RAN + 1))
    FAILED=$((FAILED + 1))
    printf '^^^ %s 未通过\n' "$label"
  fi
}

run "单元(纯函数)" npm run --silent test:unit

for suite in $SUITES; do
  if is_skipped "$suite"; then
    skipped="$skipped $suite"
    SKIPPED=$((SKIPPED + 1))
    continue
  fi
  run "$suite" node "scripts/$suite.mjs"
done

printf '\n'
if [ "$SKIPPED" -gt 0 ]; then
  echo "跳过了 $SKIPPED 个套件(需要专用环境):"
  for name in $skipped; do
    while IFS="$(printf '\t')" read -r skip_name reason; do
      [ "$skip_name" = "$name" ] && printf '  - %s —— %s\n' "$name" "$reason"
    done <<EOF
$SKIP_REASONS
EOF
  done
fi
if [ "$FAILED" -eq 0 ] && [ "$SKIPPED" -eq 0 ]; then
  echo "全部套件通过(共 $RAN 组)"
elif [ "$FAILED" -eq 0 ]; then
  echo "已跑的 $RAN 组全部通过;另有 $SKIPPED 个套件**没有跑**(见上,不是通过)"
else
  echo "有 $FAILED 组未通过(共跑了 $RAN 组)$( [ "$SKIPPED" -gt 0 ] && echo ",另有 $SKIPPED 个套件没跑")"
fi
exit "$FAILED"
