#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""奕旺衡水体字帖生成器 · 六场景自检

用法：
    python tests/selfcheck.py                # 全部检查
    python tests/selfcheck.py -v             # 逐条打印每项结果
    python tests/selfcheck.py --archive 1.0.1  # 归档当前版本（目录已存在则拒绝）

六个场景：
    S1 结构完整      必需文件齐全、4 款字体在位、ref/fonts 与 src/fonts 同源
    S2 构建可复现    重新构建一次，产物与 dist/ 逐字节相同（本项目最有价值的一条）
    S3 引用可达      HTML 引用的资源存在；JS 里 $('x') 的每个 x 在 HTML 中都存在
    S4 敏感排除      无绝对路径、无真实 IP、无凭据
    S5 版本一致      VERSION / CHANGELOG / docs/版本总览.md 三处相同
    S6 归档完整      releases/vX.Y.Z 存在、快照与实时一致、SHA256SUMS 可校验

只依赖 Python 标准库，无需 pip install。
"""
import hashlib
import io
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "src")
DIST = os.path.join(ROOT, "dist")
TOOLS = os.path.join(ROOT, "tools")
DOCS = os.path.join(ROOT, "docs")
REF = os.path.join(ROOT, "ref")
TESTS = os.path.join(ROOT, "tests")
RELEASES = os.path.join(ROOT, "releases")

SINGLE = os.path.join(DIST, "奕旺衡水体字帖生成器.html")
FONTS = ["HengshuiTi.ttf", "HengshuiTiUp.ttf", "IstokTi.ttf", "VarelaRound.ttf"]

_verbose = "-v" in sys.argv
_fails = []
_checks = 0
_section = ""


def rel(p):
    return os.path.relpath(p, ROOT).replace("\\", "/")


def read(p):
    with io.open(p, encoding="utf-8", errors="replace") as f:
        return f.read()


def sha(p):
    with open(p, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def check(ok, title, detail=""):
    global _checks
    _checks += 1
    if ok:
        if _verbose:
            print("  PASS  " + title)
    else:
        _fails.append((_section, title, detail))
        print("  FAIL  " + title + (("  <- " + detail) if detail else ""))
    return ok


def section(name):
    global _section
    _section = name
    print("\n[%s]" % name)


def walk(base, skip=()):
    out = []
    for dp, dn, fn in os.walk(base):
        dn[:] = sorted(d for d in dn if d not in skip and not d.startswith("__pycache__"))
        for f in sorted(fn):
            out.append(os.path.join(dp, f))
    return out


# ---------------------------------------------------------------- S1
def s1_structure():
    section("S1 结构完整")

    required = [
        ("src/index.html", "源码结构"),
        ("src/styles.css", "全部样式"),
        ("src/app.js", "全部逻辑"),
        ("tools/build.py", "构建脚本"),
        ("dist/奕旺衡水体字帖生成器.html", "单文件产物"),
        ("README.md", "仓库门面"),
        ("CHANGELOG.md", "变更记录"),
        ("VERSION", "版本号"),
        ("docs/AI_HANDOFF.md", "接手文档"),
        ("docs/开发文档.md", "开发文档"),
        ("docs/小程序迁移方案.md", "迁移蓝图"),
        ("docs/来源与授权.md", "授权说明"),
        ("docs/版本总览.md", "版本矩阵"),
        ("tests/selfcheck.py", "本脚本"),
        (".gitattributes", "行尾锁定"),
    ]
    missing = [p for p, _ in required if not os.path.isfile(os.path.join(ROOT, p))]
    check(not missing, "必需文件齐全（%d 项）" % len(required), "缺: " + ", ".join(missing))

    absent = [f for f in FONTS if not os.path.isfile(os.path.join(SRC, "fonts", f))]
    check(not absent, "src/fonts 4 款字体齐全", "缺: " + ", ".join(absent))

    # ref/fonts 与 src/fonts 必须同源（防止只更新一边）
    same, diff = 0, []
    for f in FONTS:
        a = os.path.join(SRC, "fonts", f)
        b = os.path.join(REF, "fonts", f)
        if os.path.isfile(a) and os.path.isfile(b):
            if sha(a) == sha(b):
                same += 1
            else:
                diff.append(f)
    check(same == len(FONTS), "ref/fonts 与 src/fonts 同源（%d/%d）" % (same, len(FONTS)),
          "内容不同: " + ", ".join(diff))

    check(os.path.isfile(os.path.join(REF, "original.html")), "ref/ 保留上游快照")

    size = os.path.getsize(SINGLE) if os.path.isfile(SINGLE) else 0
    check(200 * 1024 < size < 600 * 1024, "产物体积在合理区间（%d KB）" % (size // 1024))


# ---------------------------------------------------------------- S2
def s2_reproducible():
    section("S2 构建可复现")

    if not os.path.isfile(SINGLE):
        check(False, "dist/ 产物存在", "先跑 python tools/build.py")
        return

    tmp = tempfile.mkdtemp(prefix="copybook_check_")
    try:
        shutil.copytree(SRC, os.path.join(tmp, "src"))
        shutil.copytree(TOOLS, os.path.join(tmp, "tools"),
                        ignore=shutil.ignore_patterns("__pycache__"))
        p = subprocess.run([sys.executable, os.path.join(tmp, "tools", "build.py")],
                           capture_output=True, text=True,
                           encoding="utf-8", errors="replace")
        built = os.path.join(tmp, "dist", "奕旺衡水体字帖生成器.html")
        if not os.path.isfile(built):
            check(False, "临时目录能构建出产物", (p.stdout + p.stderr)[-300:])
            return

        a, b = sha(SINGLE), sha(built)
        check(a == b, "重建产物与 dist/ 逐字节一致",
              "dist=%s 重建=%s" % (a[:16], b[:16]))
        check(os.path.getsize(SINGLE) == os.path.getsize(built),
              "体积一致（%d 字节）" % os.path.getsize(built))

        # 占位符必须真的被替换掉，否则单文件打开会白屏
        html = read(SINGLE)
        check('<link rel="stylesheet" href="./styles.css">' not in html,
              "CSS 已内联（无残留外链）")
        check('<script src="./app.js"></script>' not in html,
              "JS 已内联（无残留外链）")
        check("base64," in html and html.count("@font-face") >= 4,
              "字体已内联（%d 个 @font-face）" % html.count("@font-face"))
        check("@fonts-start" not in html,
              "字体占位符已替换")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


# ---------------------------------------------------------------- S3
def s3_references():
    section("S3 引用可达")

    html = read(os.path.join(SRC, "index.html"))
    js = read(os.path.join(SRC, "app.js"))
    css = read(os.path.join(SRC, "styles.css"))

    # 1) HTML 引用的本地资源
    refs = re.findall(r'(?:href|src)="(\./[^"]+)"', html)
    bad = [r for r in refs if not os.path.isfile(os.path.join(SRC, r[2:]))]
    check(not bad, "HTML 引用的 %d 个本地资源都存在" % len(refs), "缺: " + ", ".join(bad))

    # 2) CSS 里 url() 引用的字体
    urls = [u for u in re.findall(r"url\('(\./[^']+)'\)", css)]
    bad_css = [u for u in urls if not os.path.isfile(os.path.join(SRC, u[2:]))]
    check(not bad_css, "CSS 引用的 %d 个字体文件都存在" % len(urls), "缺: " + ", ".join(bad_css))

    # 3) 构建占位符协议（改了会导致打包静默失效）
    check('<link rel="stylesheet" href="./styles.css">' in html,
          "index.html 保留 CSS 占位符（build.py 依赖）")
    check('<script src="./app.js"></script>' in html,
          "index.html 保留 JS 占位符（build.py 依赖）")
    check("/* @fonts-start */" in css and "/* @fonts-end */" in css,
          "styles.css 保留字体区间标记（build.py 依赖）")

    # 4) ★ JS 里 $('id') 的每个 id 都必须在 HTML 里存在
    defined = set(re.findall(r'id="([a-zA-Z0-9_-]+)"', html))
    used = set(re.findall(r"\$\('([a-zA-Z0-9_-]+)'\)", js))
    missing = sorted(used - defined)
    check(not missing, "JS 引用的 %d 个 id 在 HTML 中全部存在" % len(used),
          "HTML 里没有: " + ", ".join(missing))

    # 5) 存档 key 一致
    keys = set(re.findall(r"hs-copybook-v\d+", js))
    check(keys == {"hs-copybook-v1"}, "存档 key 唯一且为 v1（%s）" % ", ".join(sorted(keys)))


# ---------------------------------------------------------------- S4
def s4_sensitive():
    section("S4 敏感排除")

    targets = walk(SRC) + walk(TOOLS)
    text_ext = (".html", ".css", ".js", ".py", ".md", ".json", ".txt")

    pats = [
        ("绝对路径", re.compile(r"\b[A-Za-z]:[\\/](?!\*)")),
        ("真实 IP", re.compile(r"\b(?!127\.|0\.0\.0\.|192\.168\.|10\.|255\.)\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b")),
        ("凭据", re.compile(r"(?i)(api[_-]?key|secret|passwd|password|token)\s*[:=]\s*['\"][^'\"]{6,}")),
        ("内网地址", re.compile(r"https?://(?:localhost|127\.0\.0\.1):\d+")),
    ]
    hits = []
    for p in targets:
        if not p.lower().endswith(text_ext):
            continue
        for i, line in enumerate(read(p).split("\n"), 1):
            for label, rx in pats:
                if rx.search(line) and "example.com" not in line:
                    hits.append("%s:%d %s" % (rel(p), i, label))
    check(not hits, "源码与构建脚本无绝对路径 / IP / 凭据", "; ".join(hits[:5]))

    # 完全离线：不应有任何网络请求
    js = read(os.path.join(SRC, "app.js"))
    net = re.findall(r"\b(?:fetch|XMLHttpRequest|navigator\.sendBeacon)\s*\(", js)
    check(not net, "无网络请求调用（完全离线）", "发现 %d 处" % len(net))

    # 来源声明必须存在（ref/ 是第三方快照）
    lic = os.path.join(DOCS, "来源与授权.md")
    ok = os.path.isfile(lic) and "HengshuiTi" in read(lic) and "SIL" in read(lic)
    check(ok, "docs/来源与授权.md 存在且记录了字体授权状态")

    readme = read(os.path.join(ROOT, "README.md"))
    check("来源与授权" in readme, "README 指向授权说明")


# ---------------------------------------------------------------- S5
def s5_version():
    section("S5 版本一致")

    vp = os.path.join(ROOT, "VERSION")
    if not os.path.isfile(vp):
        check(False, "VERSION 文件存在")
        return None
    ver = read(vp).strip()
    check(re.fullmatch(r"\d+\.\d+\.\d+", ver) is not None,
          "VERSION 格式合法（%s）" % ver)

    log = read(os.path.join(ROOT, "CHANGELOG.md"))
    m = re.search(r"^##\s*\[(\d+\.\d+\.\d+)\]", log, re.M)
    top = m.group(1) if m else ""
    check(top == ver, "CHANGELOG 首节版本与 VERSION 一致", "CHANGELOG=%s VERSION=%s" % (top, ver))

    ov = read(os.path.join(DOCS, "版本总览.md"))
    m2 = re.search(r"当前版本：\*\*(\d+\.\d+\.\d+)\*\*", ov)
    cur = m2.group(1) if m2 else ""
    check(cur == ver, "版本总览的当前版本与 VERSION 一致", "总览=%s VERSION=%s" % (cur, ver))

    check(("| **%s** |" % ver) in ov, "版本矩阵含 %s 行" % ver)

    # 小程序迁移方案里的路径映射表必须与新结构相符
    plan = read(os.path.join(DOCS, "小程序迁移方案.md"))
    check("src/app.js" in plan and "tools/build.py" in plan,
          "小程序迁移方案已附新路径映射")
    return ver


# ---------------------------------------------------------------- S6
def _snapshot_map(base, skip=()):
    out = {}
    for p in walk(base, skip):
        out[os.path.relpath(p, base).replace("\\", "/")] = sha(p)
    return out


def s6_archive(ver):
    section("S6 归档完整")

    if not ver:
        check(False, "跳过：无版本号")
        return
    d = os.path.join(RELEASES, "v" + ver)
    if not os.path.isdir(d):
        check(False, "releases/v%s/ 存在" % ver,
              "先跑 python tests/selfcheck.py --archive %s" % ver)
        return

    for sub in ("source", "docs"):
        check(os.path.isdir(os.path.join(d, sub)), "releases/v%s/%s/ 存在" % (ver, sub))
    check(os.path.isfile(os.path.join(d, "功能说明.md")), "归档含 功能说明.md")
    check(os.path.isfile(os.path.join(d, "CHANGELOG.md")), "归档含 CHANGELOG 快照")

    # source 快照 = src/ + tools/；docs 快照 = docs/
    live_src = _snapshot_map(SRC)
    live_src.update({"tools/" + k: v for k, v in _snapshot_map(TOOLS).items()})
    snap_src = _snapshot_map(os.path.join(d, "source"))
    check(live_src == snap_src, "归档源码与 src/+tools/ 逐字节一致（%d 文件）" % len(snap_src),
          "差异: " + ", ".join(sorted(set(live_src) ^ set(snap_src))[:5]))

    live_docs = _snapshot_map(DOCS)
    snap_docs = _snapshot_map(os.path.join(d, "docs"))
    check(live_docs == snap_docs, "归档文档与 docs/ 逐字节一致（%d 文件）" % len(snap_docs),
          "差异: " + ", ".join(sorted(set(live_docs) ^ set(snap_docs))[:5]))

    # SHA256SUMS 逐行复核
    sums = os.path.join(d, "SHA256SUMS.txt")
    if not check(os.path.isfile(sums), "SHA256SUMS.txt 存在"):
        return
    bad, n = [], 0
    for line in read(sums).splitlines():
        line = line.strip()
        if not line:
            continue
        m = re.match(r"^([0-9a-f]{64})\s+\*?(.+)$", line)
        if not m:
            bad.append("格式错: " + line[:40])
            continue
        want, target = m.group(1), os.path.join(d, m.group(2).strip())
        n += 1
        if not os.path.isfile(target):
            bad.append("缺文件: " + m.group(2))
        elif sha(target) != want:
            bad.append("哈希不符: " + m.group(2))
    check(n > 0 and not bad, "SHA256SUMS 全部可校验（%d 条）" % n, "; ".join(bad[:5]))


# ---------------------------------------------------------------- archive
def do_archive(ver):
    if not re.fullmatch(r"\d+\.\d+\.\d+", ver):
        print("版本号格式错误：%s" % ver)
        return 1
    d = os.path.join(RELEASES, "v" + ver)
    # 幂等判据：SHA256SUMS.txt 存在即视为"已归档"，拒绝覆盖。
    # 只存在 功能说明.md 的目录视为"尚未归档"（说明是先前手写的，允许补齐快照）。
    if os.path.isfile(os.path.join(d, "SHA256SUMS.txt")):
        print("拒绝归档：releases/v%s/ 已归档（SHA256SUMS.txt 已存在），不覆盖历史快照。" % ver)
        return 1

    cur = read(os.path.join(ROOT, "VERSION")).strip()
    if cur != ver:
        print("拒绝归档：VERSION 是 %s，与要归档的 %s 不一致。" % (cur, ver))
        return 1

    os.makedirs(os.path.join(d, "source"), exist_ok=True)
    os.makedirs(os.path.join(d, "docs"), exist_ok=True)

    def copy_tree(src, dst):
        for dp, dn, fn in os.walk(src):
            dn[:] = [x for x in dn if not x.startswith("__pycache__")]
            for f in fn:
                if f.endswith(".pyc"):
                    continue
                a = os.path.join(dp, f)
                b = os.path.join(dst, os.path.relpath(a, src))
                os.makedirs(os.path.dirname(b), exist_ok=True)
                shutil.copy2(a, b)

    copy_tree(SRC, os.path.join(d, "source"))
    copy_tree(TOOLS, os.path.join(d, "source", "tools"))
    copy_tree(DOCS, os.path.join(d, "docs"))
    shutil.copy2(os.path.join(ROOT, "CHANGELOG.md"), os.path.join(d, "CHANGELOG.md"))
    shutil.copy2(SINGLE, os.path.join(d, "奕旺衡水体字帖生成器.html"))

    if not os.path.isfile(os.path.join(d, "功能说明.md")):
        print("提示：未找到 releases/v%s/功能说明.md，请先手工编写。" % ver)

    rows = []
    for p in walk(d):
        if os.path.basename(p) == "SHA256SUMS.txt":
            continue
        rows.append((sha(p), os.path.relpath(p, d).replace("\\", "/")))
    rows.sort(key=lambda r: r[1])
    with io.open(os.path.join(d, "SHA256SUMS.txt"), "w", encoding="utf-8", newline="\n") as f:
        for h, name in rows:
            f.write("%s  %s\n" % (h, name))

    print("已归档 releases/v%s/：%d 个文件，SHA256SUMS 已生成。" % (ver, len(rows)))
    return 0


# ---------------------------------------------------------------- main
def main():
    if "--archive" in sys.argv:
        i = sys.argv.index("--archive")
        if i + 1 >= len(sys.argv):
            print("用法：python tests/selfcheck.py --archive X.Y.Z")
            return 2
        return do_archive(sys.argv[i + 1])

    print("奕旺衡水体字帖生成器 · 六场景自检")
    print("仓库：%s" % ROOT)

    s1_structure()
    s2_reproducible()
    s3_references()
    s4_sensitive()
    ver = s5_version()
    s6_archive(ver)

    print("\n" + "-" * 56)
    if _fails:
        print("结果：%d 项检查，%d 项失败" % (_checks, len(_fails)))
        for sec, title, detail in _fails:
            print("  [%s] %s%s" % (sec, title, ("  <- " + detail) if detail else ""))
        return 1
    print("结果：%d 项检查全部通过（6/6 场景 PASS）" % _checks)
    return 0


if __name__ == "__main__":
    sys.exit(main())
