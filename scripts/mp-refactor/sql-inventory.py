#!/usr/bin/env python3
"""Static inventory of SQL objects created by supabase/migrations at a git ref (issue #1).

Usage: python3 scripts/mp-refactor/sql-inventory.py <repo> <ref> <out.json>

Replays the migrations in order: create/replace, drop and rename of functions (identity
argument types), create/drop trigger, cron.schedule/unschedule, create/drop table.
Records the file:line ("NNNN:line") of the last definition. Static text analysis: it
approximates pg_proc and does not replace a query against the real database.
"""
import json, re, subprocess, sys

repo, ref, out = sys.argv[1:4]

def git(*a):
    return subprocess.run(['git', '-C', repo, *a], capture_output=True, text=True, check=True).stdout

files = sorted(f for f in git('ls-tree', '--name-only', ref, 'supabase/migrations/').split() if f.endswith('.sql'))

def strip_comments(sql):
    # remove -- comments but keep line count; keep $$ bodies (we parse defs only at top level heuristically)
    return re.sub(r'--[^\n]*', lambda m: ' ' * len(m.group(0)), sql)

TYPE_FIRST = {'timestamp', 'timestamptz', 'double', 'character', 'time', 'bit', 'interval', 'int', 'integer',
              'bigint', 'smallint', 'text', 'uuid', 'boolean', 'bool', 'numeric', 'date', 'jsonb', 'json',
              'real', 'varchar', 'setof', 'public.', 'bytea'}
MODES = {'in', 'out', 'inout', 'variadic'}

def split_top(s):
    parts, depth, cur = [], 0, ''
    for ch in s:
        if ch == '(':
            depth += 1
        elif ch == ')':
            depth -= 1
        if ch == ',' and depth == 0:
            parts.append(cur); cur = ''
        else:
            cur += ch
    if cur.strip():
        parts.append(cur)
    return parts

def norm_args(argstr):
    sig = []
    for a in split_top(argstr):
        a = re.split(r'\s+default\s+|\s*=\s*', a.strip(), maxsplit=1, flags=re.I)[0].strip().lower()
        a = re.sub(r'\s+', ' ', a)
        if not a:
            continue
        toks = a.split(' ')
        mode = 'in'
        if toks[0] in MODES:
            mode = toks[0]; toks = toks[1:]
        if mode == 'out':
            continue
        if len(toks) > 1 and toks[0] not in TYPE_FIRST and not toks[0].startswith('public.'):
            toks = toks[1:]
        t = ' '.join(toks).replace('public.', '')
        # Normalize the element type and keep the array suffix, so integer[] and int[] match.
        dims_match = re.search(r'(?:\s*\[\s*\d*\s*\])+$', t)
        base = t[:dims_match.start()] if dims_match else t
        dims = '[]' * dims_match.group(0).count('[') if dims_match else ''
        base = {'timestamp with time zone': 'timestamptz', 'integer': 'int', 'int4': 'int', 'int8': 'bigint',
                'boolean': 'bool', 'character varying': 'varchar', 'double precision': 'float8'}.get(base, base)
        sig.append(base + dims)
    return ','.join(sig)

def balanced(s, i):
    # s[i] == '(' ; return index after matching ')'
    depth = 0
    for j in range(i, len(s)):
        if s[j] == '(':
            depth += 1
        elif s[j] == ')':
            depth -= 1
            if depth == 0:
                return j + 1
    return len(s)

funcs, triggers, crons, tables = {}, {}, {}, {}
events = []
for f in files:
    raw = git('show', f'{ref}:{f}')
    sql = strip_comments(raw)
    mig = f.split('/')[-1][:4]
    def line_of(pos):
        return sql.count('\n', 0, pos) + 1
    ops = []
    for m in re.finditer(r'create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?"?([a-z0-9_]+)"?\s*\(', sql, re.I):
        end = balanced(sql, m.end() - 1)
        ops.append((m.start(), 'cf', m.group(1).lower(), norm_args(sql[m.end():end - 1])))
    for m in re.finditer(r'drop\s+function\s+(?:if\s+exists\s+)?(?:public\.)?"?([a-z0-9_]+)"?\s*(\()?', sql, re.I):
        args = None
        if m.group(2):
            end = balanced(sql, m.end() - 1)
            args = norm_args(sql[m.end():end - 1])
        ops.append((m.start(), 'df', m.group(1).lower(), args))
    # ALTER FUNCTION name(args) RENAME TO new_name (0101 and 0105 do this inside DO blocks).
    for m in re.finditer(r'alter\s+function\s+(?:public\.)?"?([a-z0-9_]+)"?\s*\(', sql, re.I):
        end = balanced(sql, m.end() - 1)
        rn = re.match(r'\s*rename\s+to\s+"?([a-z0-9_]+)"?', sql[end:], re.I)
        if rn:
            ops.append((m.start(), 'rf', m.group(1).lower(), (norm_args(sql[m.end():end - 1]), rn.group(1).lower())))
    for m in re.finditer(r'create\s+(?:or\s+replace\s+)?(?:constraint\s+)?trigger\s+"?([a-z0-9_]+)"?.*?\bon\s+(?:public\.|realtime\.|auth\.)?"?([a-z0-9_]+)"?.*?execute\s+(?:function|procedure)\s+(?:public\.)?([a-z0-9_]+)', sql, re.I | re.S):
        ops.append((m.start(), 'ct', f'{m.group(2).lower()}.{m.group(1).lower()}', m.group(3).lower()))
    for m in re.finditer(r'drop\s+trigger\s+(?:if\s+exists\s+)?"?([a-z0-9_]+)"?\s+on\s+(?:public\.|realtime\.|auth\.)?"?([a-z0-9_]+)', sql, re.I):
        ops.append((m.start(), 'dt', f'{m.group(2).lower()}.{m.group(1).lower()}', None))
    for m in re.finditer(r"cron\.schedule\s*\(\s*'([^']+)'\s*,\s*'([^']+)'\s*,([^;]{0,300})", sql, re.I | re.S):
        ops.append((m.start(), 'cc', m.group(1), (m.group(2), re.sub(r'\s+', ' ', m.group(3))[:160])))
    for m in re.finditer(r"cron\.unschedule\s*\(\s*'([^']+)'", sql, re.I):
        ops.append((m.start(), 'dc', m.group(1), None))
    for m in re.finditer(r'create\s+(?:unlogged\s+)?table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?([a-z0-9_]+)"?', sql, re.I):
        ops.append((m.start(), 'ctab', m.group(1).lower(), None))
    for m in re.finditer(r'drop\s+table\s+(?:if\s+exists\s+)?(?:public\.)?"?([a-z0-9_]+)"?', sql, re.I):
        ops.append((m.start(), 'dtab', m.group(1).lower(), None))
    for pos, kind, name, extra in sorted(ops):
        loc = f'{mig}:{line_of(pos)}'
        if kind == 'cf':
            key = f'{name}({extra})'
            funcs[key] = {'name': name, 'args': extra, 'loc': loc, 'first': funcs.get(key, {}).get('first', loc)}
        elif kind == 'df':
            if extra is None:
                for k in [k for k in funcs if funcs[k]['name'] == name]:
                    del funcs[k]
            else:
                funcs.pop(f'{name}({extra})', None)
        elif kind == 'rf':
            args, new_name = extra
            old = funcs.pop(f'{name}({args})', None)
            if old is not None:
                funcs[f'{new_name}({args})'] = {**old, 'name': new_name, 'renamed_at': loc}
        elif kind == 'ct':
            triggers[name] = {'fn': extra, 'loc': loc}
        elif kind == 'dt':
            triggers.pop(name, None)
        elif kind == 'cc':
            crons[name] = {'schedule': extra[0], 'cmd': extra[1], 'loc': loc}
        elif kind == 'dc':
            crons.pop(name, None)
        elif kind == 'ctab':
            tables.setdefault(name, {'loc': loc})
        elif kind == 'dtab':
            tables.pop(name, None)

json.dump({'ref': ref, 'files': len(files), 'functions': funcs, 'triggers': triggers, 'crons': crons, 'tables': tables},
          open(out, 'w'), indent=1, sort_keys=True)
print(ref, 'files', len(files), 'functions', len(funcs), 'triggers', len(triggers), 'crons', len(crons), 'tables', len(tables))
