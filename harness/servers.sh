#!/bin/bash
WT=<worktrees>
H=<qa>/h; L=<qa>/logs
start() { nohup node $H/dev.mjs $WT/qa-38nil-2539-$1 $2 <qa>/cache-$1-$3 $3 > $L/vite-$1-$3.log 2>&1 & echo $! > $L/vite-$1-$3.pid; }
start main 57521 web; start pr 57522 web; start main 57523 native; start pr 57524 native
