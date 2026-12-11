#!/usr/bin/env bash
# Runs `scriptc coverage` on every non-test module under the given dirs and
# writes one TSV row per file: path, status, statements, static, static%, dynamic, ts_errors.
set -u
SCRIPTC=${SCRIPTC:-/tmp/scriptc-try/node_modules/.bin/scriptc}
OUT=${OUT:-spikes/scriptc/coverage.tsv}
LOGDIR=${LOGDIR:-/tmp/scriptc-cov-logs}
mkdir -p "$LOGDIR"
one() {
  f=$1; log="$LOGDIR/$(echo "$f" | tr / _).log"
  timeout 90 "$SCRIPTC" coverage "$f" >"$log" 2>&1; rc=$?
  if [ $rc -eq 124 ]; then echo -e "$f\ttimeout\t\t\t\t\t"; return; fi
  if grep -q 'not analyzable' "$log"; then
    n=$(grep -oP 'not analyzable: \K[0-9]+' "$log"); echo -e "$f\ttype-errors\t\t\t\t\t$n"; return; fi
  st=$(grep -oP 'statements analyzed\s+\K[0-9]+' "$log")
  sc=$(grep -oP 'compile statically\s+\K[0-9]+' "$log")
  pc=$(grep -oP 'compile statically\s+[0-9]+\s+\(\K[0-9.]+' "$log")
  dy=$(grep -oP 'in dynamic tier\s+\K[0-9]+' "$log")
  if [ -z "$st" ]; then echo -e "$f\terror\t\t\t\t\t"; return; fi
  echo -e "$f\tok\t$st\t$sc\t$pc\t${dy:-0}\t0"
}
export -f one; export SCRIPTC LOGDIR
echo -e "file\tstatus\tstatements\tstatic\tstatic_pct\tdynamic\tts_errors" >"$OUT"
fd -e ts -E '*.test.ts' -E '*.d.ts' -E '__tests__' . "$@" | sort \
  | xargs -P "${JOBS:-8}" -I{} bash -c 'one "$1"' _ {} | tee -a "$OUT"
echo "done: $(($(wc -l <"$OUT")-1)) files"
