#!/bin/bash
WT=<home>/projetos/38-0/.worktrees
H=<qa-dir>/h; L=<qa-dir>/logs
start() { nohup node $H/dev.mjs $WT/qa-38nil-2518-$1 $2 <qa-dir>/cache-$1-$3 $3 > $L/vite-$1-$3.log 2>&1 & echo $! > $L/vite-$1-$3.pid; }
start main 57511 web; start pr 57512 web; start main 57513 native; start pr 57514 native
