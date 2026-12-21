#!/bin/bash
cd "$(dirname "$0")"; s=$1; L=<qa-dir>/logs/reg-$s; mkdir -p $L
run() { n=$1; b=$2; shift 2; if [ $b = webkit ]; then export BR=webkit; else unset BR; fi; timeout 240 node "$@" > $L/$n-$b.txt 2>&1; echo "$n $b $?" >> $L/status; }
for b in webkit chromium; do
run fav-web $b fav220.mjs $s web
run fav-mobile $b fav220.mjs $s mobile
run fde-web $b fde220.mjs $s web visitor
run fde-mobile $b fde220.mjs $s mobile visitor
run fdeP-web $b fde220.mjs $s web P
run nested-web $b nested220.mjs $s web
run nested-mobile $b nested220.mjs $s mobile
run page-web $b page220.mjs $s web
run page-mobile $b page220.mjs $s mobile
done
echo finished >> $L/status
