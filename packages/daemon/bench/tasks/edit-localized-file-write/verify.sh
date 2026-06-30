#!/usr/bin/env bash
set -euo pipefail

expected='hello cnk bench edit-localized-file-write'
actual_path="${CNK_BENCH_WORKSPACE}/out.txt"

if [[ ! -f "${actual_path}" ]]; then
  exit 1
fi

# Strict byte comparison: printf avoids command-substitution newline stripping,
# so a file with a trailing newline correctly fails.
if printf '%s' "${expected}" | cmp -s - "${actual_path}"; then
  exit 0
fi

exit 1
