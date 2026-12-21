#!/bin/bash
cd "$(dirname "$0")"; s=$1; L=<qa>/logs
for x in "web ficha" "mobile ficha" "web drawer" "mobile drawer" "web confirm" "mobile confirm" "mobile legal"; do set -- $x; timeout 200 node sheetsbd.mjs $s $1 $2 > $L/sh-$s-$1-$2.txt 2>&1; echo "$1 $2 $?" >> $L/sh-$s.status; done; echo finished >> $L/sh-$s.status
