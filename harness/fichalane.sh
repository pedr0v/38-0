#!/bin/bash
cd "$(dirname "$0")"; s=$1; L=<qa-dir>/logs/ficha; mkdir -p $L
for br in chromium webkit; do for sh in web mobile; do for who in P visitor; do
  if [ $br = webkit ]; then export BR=webkit; else unset BR; fi
  timeout 220 node ficha220.mjs $s $sh $who > $L/$s-$sh-$who-$br.txt 2>&1; echo "$s $sh $who $br $?" >> $L/status-$s
done; done; done; echo finished >> $L/status-$s
