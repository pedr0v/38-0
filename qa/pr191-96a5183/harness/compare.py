#!/usr/bin/env python3
# Compare main vs PR results per scenario and shell: visible account state, errors, auth warnings.
import json, os, re, sys
OUT = '/Volumes/SSD/qa-aistudio-2332/out'
def load(sc, side, sh):
    p = f'{OUT}/{sc}-{side}-{sh}/result.json'
    return json.load(open(p)) if os.path.exists(p) else None
def norm(t):
    t = re.sub(r'\d{1,2}:\d{2}(:\d{2})?', 'HH:MM', t or '')
    t = re.sub(r'\d+ (dias?|horas?|min)', 'N \\1', t)
    return t
def view(r):
    v = {'error': r.get('error'), 'errors': [e['text'][:160] for e in r.get('errors', [])],
         'unhandled': (r.get('qa') or {}).get('unhandled'),
         'blocked': sorted(set(b for b in r.get('blocked', []) if 'googlesyndication' not in b)),
         'authWarn': sorted(set(re.sub(r'\s+', ' ', l['text'])[:120] for l in r.get('log', []) if '[auth]' in l['text'])),
         'nickMsg': r.get('nickMsg'), 'nickValue': r.get('nickValue'), 'reviewForm': norm(r.get('reviewForm'))[:300] if r.get('reviewForm') else None,
         'states': []}
    for s in r.get('states', []):
        v['states'].append({k: (norm(s.get(k)) if isinstance(s.get(k), str) else s.get(k)) for k in ['label', 'hasA', 'hasB', 'hasR', 'member', 'drawer', 'perfil', 'playerInputs', 'chrome']})
    v['fnCalls'] = [f['fn'] + ('' if 'mode' not in f else ':' + f['mode']) for f in r.get('fn', []) if f['fn'] in ('profile-name', 'review-login', 'delete-account')]
    v['profiles'] = [p['k'] + ':' + p['mode'] + ':' + p['m'] for p in r.get('profiles', [])]
    return v
scs = sorted(set(d.rsplit('-', 2)[0] for d in os.listdir(OUT) if os.path.isdir(f'{OUT}/{d}')))
for sc in scs:
    for sh in ('web', 'webapp'):
        m, p = load(sc, 'main', sh), load(sc, 'pr', sh)
        if not m or not p: print(f'## {sc} {sh}: missing', 'main' if not m else '', 'pr' if not p else ''); continue
        vm, vp = view(m), view(p)
        diffs = []
        for k in vm:
            if k == 'states':
                for a, b in zip(vm['states'], vp['states']):
                    for kk in a:
                        if a[kk] != b[kk]: diffs.append(f"  state {a['label']}.{kk}:\n    main={str(a[kk])[:400]}\n    pr  ={str(b[kk])[:400]}")
                if len(vm['states']) != len(vp['states']): diffs.append(f"  states count {len(vm['states'])} vs {len(vp['states'])}")
            elif vm[k] != vp[k]: diffs.append(f'  {k}:\n    main={str(vm[k])[:400]}\n    pr  ={str(vp[k])[:400]}')
        print(f'## {sc} {sh}: ' + ('IDENTICAL' if not diffs else f'{len(diffs)} diffs'))
        print(f"  pr: error={vp['error']} errors={len(vp['errors'])} unhandled={vp['unhandled']} blocked={vp['blocked']} authWarn={vp['authWarn']} profiles={vp['profiles']} fn={vp['fnCalls']}")
        print(f"  pr states: " + '; '.join(f"{s['label']} A={s['hasA']} B={s['hasB']} R={s['hasR']} member={s['member']}" for s in vp['states']))
        if vp['nickMsg'] is not None: print(f"  pr nickMsg={vp['nickMsg']} value={vp['nickValue']}")
        for d in diffs: print(d)
