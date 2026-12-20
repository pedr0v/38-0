import json, re, sys, os, difflib, glob
EV='/Volumes/SSD/qa-aistudio-2309/ev'
UID=re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
def nt(t):
    t=UID.sub('<id>',t)
    t=re.sub(r'\b\d{1,2}:\d{2}(:\d{2})?\b','<hh:mm>',t)
    t=re.sub(r'\b\d+\s*(d|h|m|s|min)\b','<n>\\1',t)
    t=re.sub(r'QA (League|2309 bio) (main|pr) (web|webapp)',r'QA \1 <v> <s>',t)
    t=re.sub(r'/liga/[A-Z0-9]{6,}','/liga/<key>',t)
    return [l for l in t.split('\n') if l.strip()]
def load(sc,v,s):
    f=f'{EV}/{sc}/{v}-{s}/marks.json'
    return json.load(open(f)) if os.path.exists(f) else None
scs=sorted(os.listdir(EV)); total=0
for sc in scs:
  for s in ['web','webapp']:
    a=load(sc,'main',s); b=load(sc,'pr',s)
    if not a or not b: print(f'## {sc} {s}: missing main={bool(a)} pr={bool(b)}'); continue
    ma,mb=a['marks'],b['marks']; diffs=[]
    if [m['step'] for m in ma]!=[m['step'] for m in mb]: diffs.append(f'steps main={[m["step"] for m in ma]} pr={[m["step"] for m in mb]}')
    for x,y in zip(ma,mb):
        if x['step']!=y['step']: continue
        if re.sub(r'/liga/[A-Z0-9]+','/liga/K',x.get('url','')) != re.sub(r'/liga/[A-Z0-9]+','/liga/K',y.get('url','')): diffs.append(f'[{x["step"]}] url {x.get("url")} | {y.get("url")}')
        if sorted(x.get('rpc',[]))!=sorted(y.get('rpc',[])): diffs.append(f'[{x["step"]}] rpc main={sorted(x.get("rpc",[]))} pr={sorted(y.get("rpc",[]))}')
        tx,ty=nt(x['text']),nt(y['text'])
        if tx!=ty: diffs.append(f'[{x["step"]}] text:\n    '+'\n    '.join(l for l in difflib.unified_diff(tx,ty,'main','pr',n=0,lineterm='') if not l.startswith(('---','+++','@@')))[:1500])
        if x.get('pageerror')!=y.get('pageerror'): diffs.append(f'[{x["step"]}] pageerror main={x.get("pageerror")} pr={y.get("pageerror")}')
        cx=sorted(set(re.sub(r'\d+','N',c)[:140] for c in x.get('console',[]))); cy=sorted(set(re.sub(r'\d+','N',c)[:140] for c in y.get('console',[])))
        if cx!=cy: diffs.append(f'[{x["step"]}] console main={cx} pr={cy}')
    pe=sorted(set(e for m in mb for e in m.get('pageerror',[]))); off=max([m.get('official',0) for m in ma+mb] or [0])
    total+=len(diffs)
    print(f'## {sc} {s}: steps={len(mb)} fixtureHits main={a["fixtureHits"]} pr={b["fixtureHits"]} diffs={len(diffs)} pr_pageerrors={pe[:3]} official={off}')
    for d in diffs: print('  '+d)
print('TOTAL DIFFS',total)
