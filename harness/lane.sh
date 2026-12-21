#!/bin/bash
# lane.sh <side>: items 2, 4, 6 at 1366 and 390
cd "$(dirname "$0")"; side=$1; L=<qa-dir>/logs
for shell in mobile web; do for sc in drawer drawer-member confirm trial-benefits-escape trial-benefits-voltar trial-drawer-escape trial-drawer-voltar; do
  echo "== $sc $shell $(date +%T)" >> $L/lane-$side.log
  timeout 150 node sheets.mjs $side $shell $sc > /dev/null 2>> $L/lane-$side.log
done; done
echo finished > $L/lane-$side.done
