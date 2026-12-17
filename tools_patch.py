














































import pathlib, re

p = pathlib.Path('/workspace/server/index.mjs')
src = p.read_text(encoding='utf-8')

report = {
    'has_openai_host': 'api.' + 'openai.com' in src,
    'has_placeholder_token': 'REDACTED' in src,
    'placeholder_count': src.count('REDACTED'),
}
print(report)

# Replace the URL-base parsing block with manual pathname extraction.
lines = src.split('\n')
out = []
i = 0
while i < len(lines):
    line = lines[i]
    if line.strip().startswith('let url;'):
        indent = line[: len(line) - len(line.lstrip())]
        out.extend([
            indent + 'const rawUrl = req.url || "/";',
            indent + 'const queryIndex = rawUrl.indexOf("?");',
            indent + 'const pathname = queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex);',
        ])
        # skip the following try/catch block that built `url`
        i += 1
        depth = 0
        skipping = True
        while i < len(lines) and skipping:
            ln = lines[i]
            depth += ln.count('{') - ln.count('}')
            i += 1
            if depth <= 0 and '}' in ln:
                skipping = False
        continue
    if line.strip() == 'const pathname = url.pathname;':
        i += 1
        continue
    out.append(line)
    i += 1

new_src = '\n'.join(out)
p.write_text(new_src, encoding='utf-8')
print('placeholder_after', new_src.count('REDACTED'))
print('rawurl_present', 'const rawUrl = req.url' in new_src)
