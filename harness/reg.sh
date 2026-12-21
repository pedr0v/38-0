#!/bin/bash
# #212 regression lane: reg.sh <main|pr>
cd "$(dirname "$0")"; s=$1; L=<qa-dir>/logs/reg-$s
mkdir -p $L
run() { n=$1; shift; timeout 180 node "$@" > $L/$n.out 2> $L/$n.err; echo "$n exit=$?" >> $L/status; }
run onb-intro-390 onboarding.mjs $s-native intro 390
run onb-invite-390 onboarding.mjs $s-native invite 390
run onb-intro-360 onboarding.mjs $s-native intro 360
run fav-web favorite.mjs $s-web web
run fav-mobile favorite.mjs $s-web mobile
run nested nested.mjs $s-web
run dialog-web dialog.mjs $s-web web
run dialog-mobile dialog.mjs $s-web mobile
run backdrop-web backdrop.mjs $s-web web
echo finished >> $L/status
