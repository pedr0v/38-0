#!/bin/bash
# usage: all.sh <variant> <shell> <group>
cd /Volumes/SSD/qa-aistudio-2309/h
v=$1; s=$2; g=$3
if [ "$g" = ro ]; then scs="ranking passport daily-home"; for su in ranking passport medals leagues profile daily; do for k in list object string; do scs="$scs malformed-$su-$k"; done; done
else scs="profile leagues"; fi
for sc in $scs; do
  QA_VARIANT=$v QA_SHELL=$s QA_SCRIPT=$sc nice -n 5 node run.mjs > ../logs/run-$sc-$v-$s.log 2>&1; echo "$(date +%T) $sc $v $s exit $?" >> ../logs/batch.out
done
