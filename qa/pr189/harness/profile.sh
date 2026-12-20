#!/bin/bash
cd /Volumes/SSD/qa-aistudio-2309/h
for s in web webapp; do for v in main pr; do rm -rf ../ev/profile/$v-$s; QA_VARIANT=$v QA_SHELL=$s QA_SCRIPT=profile node run.mjs > ../logs/run-profile2-$v-$s.log 2>&1; echo "$(date +%T) profile2 $v $s exit $?" >> ../logs/batch.out; done; done
