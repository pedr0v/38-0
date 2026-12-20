#!/bin/bash
cd /Volumes/SSD/qa-aistudio-2309/h
one() { for s in web webapp; do for sc in malformed-medals-list malformed-medals-object malformed-medals-string; do QA_VARIANT=$1 QA_SHELL=$s QA_SCRIPT=$sc node run.mjs > ../logs/run-$sc-$1-$s.log 2>&1; done; done; QA_VARIANT=$1 QA_SHELL=web QA_SCRIPT=malformed-ranking-object node run.mjs > ../logs/run-mro-$1-web.log 2>&1; }
one main & one pr & wait; echo "$(date +%T) RERUNDONE" >> ../logs/batch.out
