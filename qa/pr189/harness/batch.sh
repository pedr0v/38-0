#!/bin/bash
cd /Volumes/SSD/qa-aistudio-2309/run
: > ../logs/batch.out
( ./all.sh main web rw; ./all.sh pr web rw; ./all.sh main webapp rw; ./all.sh pr webapp rw ) &
./all.sh main web ro & ./all.sh pr web ro & wait
./all.sh main webapp ro & ./all.sh pr webapp ro & wait
echo ALLDONE >> ../logs/batch.out
