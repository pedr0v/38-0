#!/bin/bash
# #2324: read-only scenarios first (main and PR side by side), then the scenarios that write, one at a time.
cd /Volumes/SSD/qa-aistudio-2324/h
OUTF=../logs/batch.out; : > $OUTF
RO="ranking passport daily-home"
for su in ranking passport medals; do for k in list object string; do RO="$RO malformed-$su-$k"; done; done
for k in nullsonly mixed prependnull; do RO="$RO probe-h2h-$k"; done
for k in nullsonly mixed prependnull partialmix; do RO="$RO probe-season-$k"; done
for k in nullsonly mixed partialmix; do RO="$RO probe-passport-$k"; done
RW="profile leagues probe-medals-nullsonly probe-medals-mixed probe-medals-partialmix"
run() { QA_VARIANT=$1 QA_SHELL=$2 QA_SCRIPT=$3 nice -n 5 node run.mjs > ../logs/run-$3-$1-$2.log 2>&1; echo "$(date +%T) $3 $1 $2 exit $?" >> $OUTF; }
chain() { for s in web webapp; do for sc in $RO; do run $1 $s $sc; done; done; }
chain main & chain pr & wait
echo "$(date +%T) RODONE" >> $OUTF
for s in web webapp; do for v in main pr; do for sc in $RW; do run $v $s $sc; done; done; done
echo "$(date +%T) ALLDONE" >> $OUTF
