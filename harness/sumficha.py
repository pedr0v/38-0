import json,sys,glob
for f in sorted(glob.glob('<qa-dir>/out/ficha/*.json')):
    r=json.load(open(f))['res']
    print(f.split('/')[-1], 'err',len(r['errors']))
    for x in r['runs']:
        print('  ',x['tag'],'init=',x['initial']['el'][:30],'more',x['moreOpen'],'tab',x['tab']['ok'],len(x['tab']['visited']),x['tab']['leaks'][:3],'stab',x['stab']['ok'],x['stab']['leaks'][:3],'more2',x['moreOpen2'],'tab2',x['tab2']['ok'],len(x['tab2']['visited']),x['tab2']['leaks'][:3],'closed',x['closed'],'back',x['focusBack'],'after',x['after']['el'][:25],'heard',x['heardTab'][:4],x['heardEsc'])
