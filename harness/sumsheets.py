import json, glob, os, sys
d = sys.argv[1] if len(sys.argv) > 1 else '<qa-dir>/out/sheets'
def w(x):
    return x and f"ok={x['ok']} n={len(x['visited'])} leaks={sorted(set(x['leaks']))[:3]}"
def a(x):
    return x and {k: (v['el'] if isinstance(v, dict) and 'el' in v else v) for k, v in x.items()}
for f in sorted(glob.glob(d + '/*.json')):
    r = json.load(open(f))['res']
    print('##', os.path.basename(f)[:-5])
    for k in ['open', 'confirm', 'intro', 'opener']:
        if k in r:
            v = r[k]
            print('  ', k, a(v) if isinstance(v, dict) else v)
    for k in ['tab', 'stab', 'drawerTab']:
        if r.get(k): print('  ', k, w(r[k]), r[k]['visited'][:8])
    for k in ['heardTab', 'heardEsc']:
        if k in r: print('  ', k, r[k])
    for k in ['afterEsc', 'afterEsc2', 'after']:
        if k in r: print('  ', k, a(r[k]))
    print('   errors', r.get('errors'))
