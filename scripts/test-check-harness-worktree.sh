#!/usr/bin/env bash
# test-check-harness-worktree.sh — shell tests for check-harness-worktree.sh.
#
# Simulates two environments by overriding REPO_ROOT detection via a wrapper trick:
# the script uses `git rev-parse --show-toplevel`; we test by calling it from a
# temp dir with a mocked git in PATH.
#
# Usage: bash scripts/test-check-harness-worktree.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CHECK_SCRIPT="$SCRIPT_DIR/check-harness-worktree.sh"
PASS=0
FAIL=0

run_test() {
  local label="$1"
  local fake_root="$2"
  local expected_fragment="$3"

  # Create a temp dir with a fake `git` binary that returns the desired show-toplevel
  local tmpdir
  tmpdir="$(mktemp -d)"
  cat > "$tmpdir/git" <<EOF
#!/usr/bin/env bash
if [[ "\$*" == *"show-toplevel"* ]]; then
  echo "$fake_root"
else
  command git "\$@"
fi
EOF
  chmod +x "$tmpdir/git"

  local output
  output="$(PATH="$tmpdir:$PATH" bash "$CHECK_SCRIPT" 2>&1)"
  rm -rf "$tmpdir"

  if echo "$output" | grep -qF "$expected_fragment"; then
    echo "  PASS: $label"
    PASS=$((PASS + 1))
  else
    echo "  FAIL: $label"
    echo "    expected fragment: $expected_fragment"
    echo "    actual output:     $output"
    FAIL=$((FAIL + 1))
  fi
}

echo "Running check-harness-worktree.sh tests..."

# Test 1: main repo dir → warning message
run_test \
  "main repo dir triggers warning" \
  "/Users/example/chanakya" \
  "Harness session detected in main repo dir"

# Test 2: dedicated harness worktree → verified message
run_test \
  "harness worktree shows verified" \
  "/Users/example/chanakya-harness" \
  "Harness worktree verified"

# Test 3: unrelated dir → silent (empty output)
unrelated_output="$(
  tmpdir="$(mktemp -d)"
  cat > "$tmpdir/git" <<'EOF'
#!/usr/bin/env bash
if [[ "$*" == *"show-toplevel"* ]]; then echo "/Users/example/some-other-project"; else command git "$@"; fi
EOF
  chmod +x "$tmpdir/git"
  PATH="$tmpdir:$PATH" bash "$CHECK_SCRIPT" 2>&1
  rm -rf "$tmpdir"
)"
if [ -z "$unrelated_output" ]; then
  echo "  PASS: unrelated dir is silent"
  PASS=$((PASS + 1))
else
  echo "  FAIL: unrelated dir should be silent"
  echo "    actual output: $unrelated_output"
  FAIL=$((FAIL + 1))
fi

# Test 4: script always exits 0 (even in main repo dir)
tmpdir="$(mktemp -d)"
cat > "$tmpdir/git" <<'EOF'
#!/usr/bin/env bash
if [[ "$*" == *"show-toplevel"* ]]; then echo "/Users/example/chanakya"; else command git "$@"; fi
EOF
chmod +x "$tmpdir/git"
if PATH="$tmpdir:$PATH" bash "$CHECK_SCRIPT" > /dev/null 2>&1; then
  echo "  PASS: script exits 0 in main repo dir"
  PASS=$((PASS + 1))
else
  echo "  FAIL: script must exit 0 (warn-only), got non-zero"
  FAIL=$((FAIL + 1))
fi
rm -rf "$tmpdir"

echo ""
echo "Results: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ] && exit 0 || exit 1
