#!/bin/zsh
# usage: all.sh <main|pr> <web|webapp> <runtag>
cd /Volumes/SSD/qa-aistudio-2290/h
for sc in boot-home boot-deep boot-lang boot-restore auth-lang checkout-paid checkout-account checkout-switch checkout-wait career; do
  rm -rf ../ev/$sc/$1-$2
  QA_VARIANT=$1 QA_SHELL=$2 QA_SCRIPT=$sc QA_RUN=$3 timeout 600 node run.mjs > ../logs/run-$3-$1-$2-$sc.log 2>&1; echo "$1 $2 $sc exit=$?"
done
