import sys, re, zstandard as zstd

path = sys.argv[1]
dctx = zstd.ZstdDecompressor()
with open(path, 'rb') as fh:
    data = dctx.stream_reader(fh).read()
text = data.decode('utf8', 'replace')

marker = '本会话绑定的大脑'
hits = [m.start() for m in re.finditer(re.escape(marker), text)]
print('injected-block occurrences:', len(hits))
if hits:
    s = hits[-1]
    start = text.rfind('<brain-identity>', 0, s)
    print('---- excerpt ----')
    print(text[start:start + 900])
