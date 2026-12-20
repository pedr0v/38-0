import json, re, sys, os
EV='/Volumes/SSD/qa-aistudio-2290/ev'
shell=sys.argv[1]; scs=sys.argv[2:] or ['boot-home','boot-deep','boot-lang','boot-restore','auth-lang','checkout-paid','checkout-account','checkout-switch','checkout-wait','career']
def norm_keys(ks): return sorted(k for k in ks if not re.search(r'duel-result|flags:exposure|lswt|posthog|ph_|qa-|^sb-.*-auth-token$|^_', k))
def norm_cnt(d, drop=r'posthog|ingest|/flags|/decide'):
    return {re.sub(r'[0-9a-f]{8}-[0-9a-f-]{27}','<id>',k):v for k,v in (d or {}).items() if not re.search(drop,k)}
def norm_console(c): return sorted(set(re.sub(r'\d+','N',x)[:120] for x in c))
UID=re.compile(r'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}')
def relabel(run):
    seen={}
    def f(x):
        if isinstance(x,str): return UID.sub(lambda mm: seen.setdefault(mm.group(0), 'U%d'%(len(seen)+1)), x)
        if isinstance(x,list): return [f(y) for y in x]
        if isinstance(x,dict): return {f(k):f(v) for k,v in x.items()}
        return x
    return [f(m) for m in run]
def norm(m):
    return dict(url=m['url'], history=m['history'], lang=m['lang'], title=m['title'],
      storage=norm_cnt(m['storageSets'], r'posthog|ph_|lswt|qa-|flags:exposure|duel-result'), rest=norm_cnt(m['rest']), fn=norm_cnt(m['fn']), auth=norm_cnt(m['auth'], r'/health'),
      console=norm_console(m['console']), pageerror=m['pageerror'], official=m['official'], keys=norm_keys(m['keys']))
for sc in scs:
    try:
        a=json.load(open(f'{EV}/{sc}/main-{shell}/result.json')); b=json.load(open(f'{EV}/{sc}/pr-{shell}/result.json'))
    except Exception as e: print(f'## {sc}: missing {e}'); continue
    a=relabel(a); b=relabel(b)
    sa=[m['step'] for m in a]; sb=[m['step'] for m in b]
    diffs=[]
    if sa!=sb: diffs.append(f'steps differ main={sa} pr={sb}')
    for ma,mb in zip(a,b):
        if 'url' not in ma or 'url' not in mb:
            if ma!=mb: diffs.append(f'  [{ma.get("step")}] main={ma} pr={mb}')
            continue
        na,nb=norm(ma),norm(mb)
        for k in na:
            if na[k]!=nb[k]: diffs.append(f'  [{ma["step"]}] {k}: main={json.dumps(na[k])[:400]} | pr={json.dumps(nb[k])[:400]}')
    bm=[m for m in b if 'url' in m]; errs=sum(len(m['pageerror']) for m in bm); off=bm[-1]['official'] if bm else None
    print(f'## {sc} ({shell}): steps={len(sb)} diffs={len(diffs)} pr_pageerrors={errs} pr_official={off}')
    for d in diffs: print(d)
