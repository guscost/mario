python3 - <<'PY'
import json, re
d = json.load(open('/tmp/evolve_best3.json'))
genome = d['best']['genome']
print('winner fitness (checkpoint):', d['best']['fitness'])
p = 'src/nmiEstimate.ts'
src = open(p).read()
m = re.search(r'(export const DEFAULT_NMI_ESTIMATE_PARAMS: NmiEstimateParams = \{)(.*?)(\n\})', src, re.S)
assert m, 'defaults block not found'
body = m.group(2)
def repl(mm):
    key, val = mm.group(1), mm.group(2)
    assert key in genome, f'genome missing {key}'
    return f'{key}: {genome[key]}'
new_body, n = re.subn(r'(\w+): (\d+)', repl, body)
assert n == len(genome), f'expected {len(genome)} replacements, got {n}'
open(p, 'w').write(src[:m.start(2)] + new_body + src[m.end(2):])
print(f'wrote {n} values')
PY
git --no-pager diff --stat; git --no-pager diff src/nmiEstimate.ts | head -n 60