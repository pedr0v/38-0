#!/bin/zsh
set -a; . /Volumes/SSD/qa-aistudio-2324/run/sb.env; set +a
export VITE_SUPABASE_URL=$API_URL VITE_SUPABASE_ANON_KEY=$ANON_KEY VITE_POSTHOG_KEY=phc_qa2324localonlyfake VITE_MP_API_URL=http://127.0.0.1:9
for d in main pr; do
  cd /Users/villaca/projetos/38-0/.worktrees/qa-aistudio-2324-$d
  echo "== $d $(git rev-parse HEAD) $(date)"
  nice -n 10 npm run build:graph > /Volumes/SSD/qa-aistudio-2324/logs/build-$d.log 2>&1; echo "exit $d $?"
done
echo done
