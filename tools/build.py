"""把 src/ 下的 index.html + styles.css + app.js + 字体打包成单文件 HTML。

目录约定：
    项目根/
      src/                            <- index.html / styles.css / app.js / fonts/
      tools/build.py                  <- 本脚本
      dist/奕旺衡水体字帖生成器.html    <- 本脚本的产物

单文件的好处：双击本地打开即可用（file:// 下不受跨域限制）、
PNG 导出能读到 CSSOM、直接丢到任意静态托管就能上线。

用法： python tools/build.py

历史：原脚本在 .source/src + .source/tools 的隐藏目录结构下工作，
      只改了这三行路径常量（TOOLS / SRC / OUT），其余逻辑一字未动，
      重建产物与原文件逐字节相同（见 tests/selfcheck.py 的 S2 场景）。
"""
import base64
import pathlib
import re

TOOLS = pathlib.Path(__file__).resolve().parent      # tools/
ROOT = TOOLS.parent                                 # 项目根目录
SRC = ROOT / "src"
OUT = ROOT / "dist" / "奕旺衡水体字帖生成器.html"

FONTS = [
    ("HengshuiTi", "HengshuiTi.ttf"),
    ("HengshuiTiUp", "HengshuiTiUp.ttf"),
    ("IstokTi", "IstokTi.ttf"),
    ("VarelaRound", "VarelaRound.ttf"),
]


def font_face_block() -> str:
    lines = ["/* 4 款字体 base64 内嵌：离线双击可用，不依赖外部文件 */"]
    for family, filename in FONTS:
        raw = (SRC / "fonts" / filename).read_bytes()
        b64 = base64.b64encode(raw).decode("ascii")
        lines.append(
            "@font-face { font-family: '%s'; "
            "src: url(data:font/truetype;charset=utf-8;base64,%s) format('truetype'); "
            "font-display: block; }" % (family, b64)
        )
    return "\n".join(lines)


def main() -> None:
    html = (SRC / "index.html").read_text(encoding="utf-8")
    css = (SRC / "styles.css").read_text(encoding="utf-8")
    js = (SRC / "app.js").read_text(encoding="utf-8")

    css = re.sub(
        r"/\* @fonts-start \*/.*?/\* @fonts-end \*/",
        font_face_block(),
        css,
        flags=re.S,
    )

    html = html.replace(
        '<link rel="stylesheet" href="./styles.css">',
        "<style>\n" + css + "\n</style>",
    )
    html = html.replace(
        '<script src="./app.js"></script>',
        "<script>\n" + js + "\n</script>",
    )

    html = html.replace(
        "<!DOCTYPE html>",
        "<!DOCTYPE html>\n<!-- 由 .source/tools/build.py 从 .source/src 生成的单文件版本，请勿直接改动 -->",
        1,
    )

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(html, encoding="utf-8")
    print("built:", OUT)
    print("size: %.1f KB" % (OUT.stat().st_size / 1024))


if __name__ == "__main__":
    main()
