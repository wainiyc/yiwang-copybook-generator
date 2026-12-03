import base64, re, pathlib

src = pathlib.Path("original.html").read_text(encoding="utf-8", errors="replace")

# extract @font-face blocks
blocks = re.findall(r"@font-face\s*\{(.*?)\}", src, re.S)
out = pathlib.Path("fonts")
out.mkdir(exist_ok=True)
meta = []
for b in blocks:
    fam = re.search(r"font-family:\s*'([^']+)'", b)
    data = re.search(r"base64,([A-Za-z0-9+/=\s]+?)\)", b, re.S)
    if not fam or not data:
        continue
    name = fam.group(1)
    raw = base64.b64decode("".join(data.group(1).split()))
    p = out / f"{name}.ttf"
    p.write_bytes(raw)
    meta.append((name, len(raw)))

# clean copy: replace base64 payloads
clean = re.sub(r"(base64,)[A-Za-z0-9+/=\s]{200,}?(\))", r"\1<<BASE64>>\2", src, flags=re.S)
pathlib.Path("clean.html").write_text(clean, encoding="utf-8")

for n, s in meta:
    print(n, f"{s/1024:.1f} KB")
print("clean.html bytes:", len(clean))
