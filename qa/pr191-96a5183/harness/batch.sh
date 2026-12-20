#!/bin/bash
# Runs every scenario on main and PR, web and webapp, in 3 chains (at most 3 browsers at once).
B=/Volumes/SSD/qa-aistudio-2332; cd $B/h
SC="switch race bad-err500 bad-missing bad-string bad-number bad-badtypes nick-ok nick-err500 nick-refused nick-string review-ok review-err500 review-notoken"
jobs=(); for sc in $SC; do for sh in web webapp; do for side in main pr; do
  [ "$sc $sh" = "switch web" ] && continue; jobs+=("$side $sh $sc"); done; done; done
chain() { local i=$1; for ((j=i; j<${#jobs[@]}; j+=3)); do set -- ${jobs[$j]}
  node flow.mjs $1 $2 $3 > $B/logs/$3-$1-$2.log 2>&1; echo "$(date +%T) exit=$? ${jobs[$j]}" >> $B/run/batch.done; done; }
: > $B/run/batch.done
chain 0 & chain 1 & chain 2 & wait
echo ALLDONE $(date +%T) >> $B/run/batch.done
