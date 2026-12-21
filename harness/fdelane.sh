#!/bin/bash
cd "$(dirname "$0")"; s=$1; L=<qa>/logs
for sh in web mobile; do for who in visitor P; do timeout 220 node fde.mjs $s $sh $who > $L/fde-$s-$sh-$who.txt 2>&1; echo "$sh $who $?" >> $L/fde-$s.status; done; done; echo finished >> $L/fde-$s.status
