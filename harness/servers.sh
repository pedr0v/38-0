#!/bin/bash
WT=<worktrees>
H=<qa-dir>/h; L=<qa-dir>/logs
start() { nohup node $H/dev.mjs $WT/qa-38nil-2569-$1 $2 <qa-dir>/cache-$1-$3 $3 > $L/vite-$1-$3.log 2>&1 & echo $! > $L/vite-$1-$3.pid; }
start main 57691 web; start pr 57692 web
