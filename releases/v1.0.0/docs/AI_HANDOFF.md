# AI 接手文档 · 奕旺衡水体字帖生成器

> 目标：一个**没有上下文**的 AI 或开发者，读完这份文档能在 30 分钟内定位入口、改一行代码、重新打包、验证结果。
> 版本：v1.0.0 ｜ 最后更新：2026-12-03

---

## 1. 30 分钟路径

按顺序做完这五步，你就已经完全接管了这个项目。

### 第 1 步（2 分钟）· 确认项目是什么

纯前端工具，**一个 HTML 文件就是全部产品**。没有后端、没有 npm、没有 node_modules、不联网。

```bash
ls dist/     # 奕旺衡水体字帖生成器.html   —— 347 KB，这就是成品
ls src/      # index.html styles.css app.js fonts/  —— 源码
```

双击 `dist/奕旺衡水体字帖生成器.html`，浏览器里能看到左设置栏 + 右纸张预览，就说明环境没问题。

### 第 2 步（3 分钟）· 跑一次构建，确认可复现

```bash
cd <仓库根目录>
python tools/build.py
```

预期输出：

```
built: ...\dist\奕旺衡水体字帖生成器.html
size: 339.4 KB
```

**这条命令是幂等的**：如果 `src/` 没有改动，重建出来的文件与原文件 **SHA-256 完全相同**（`4e311b1686b8fff4…`，347569 字节）。这就是本项目最重要的验证手段 —— 构建是确定性的，所以产物与源码不可能悄悄不一致。

如果重建后 SHA 变了，说明有人改了 `src/` 却没同步说明，或者 `tools/build.py` 被改动过。

### 第 3 步（5 分钟）· 跑自检

```bash
python tests/selfcheck.py
```

六个场景全绿（`6/6 PASS`）才是可交付状态。自检做什么见本文第 6 节。

### 第 4 步（15 分钟）· 读代码地图

按第 3 节的地图定位你要改的地方。**先读 `app.js` 顶部的 13 个章节标题**（`grep -n "^/\* ==" src/app.js`），这份文件的组织非常清晰：

```
1. 常量与状态      14–94      纸张尺寸、字号比例、词性白名单、state 对象
2. 文本实测工具    95–146     measure() 宽度缓存 + calibrateXHeight() 实测 x 高
3. 编辑区          147–432    contenteditable 富文本操作、描红切换、三段式
4. 解析            433–626    段落 → blocks → runs，抽出 *星号释义*，中英文切分
5. 单词释义表      627–641    glossMap 查找
6. 按词换行        642–848    ★ 排版引擎核心，最难的部分
7. 渲染            849–1358   ★ 格线、行、文字、释义定位、分页
8. 打印 / 导出     1359–1551  @page、SVG foreignObject 光栅化、长图拼接
9. 释义浮层        1552–1655  双击预览后弹出的输入框
10. 控件绑定       1656–1864  所有 DOM 事件
11. 控件状态同步   1865–1944  设置面板 ↔ state 双向同步
12. 本地存档       1945–2011  localStorage 读写
13. 启动           2012–2038  初始化
```

### 第 5 步（5 分钟）· 改一行，验证闭环

改 `src/styles.css` 里 `:root` 的 `--accent` 试试，然后 `python tools/build.py`、刷新浏览器、再跑 `python tests/selfcheck.py`。看到 S2（构建可复现）仍然 PASS —— 说明新产物与 `src/` 一致；看到 S5（版本一致）仍 PASS —— 说明你没有忘记升版本号。

---

## 2. 目录地图

```
yiwang-copybook-generator/
├── src/                          ← 源码，改这里
│   ├── index.html   429 行       结构与全部控件（含使用说明弹窗）
│   ├── styles.css  1029 行       全部样式，含设计变量与格线绘制
│   ├── app.js      2038 行       全部逻辑，13 个章节，中文注释
│   └── fonts/                    4 款 ttf，合计 161 KB
├── tools/build.py    80 行       打包：CSS/JS/字体 base64 内联成单文件
├── dist/
│   └── 奕旺衡水体字帖生成器.html   ← 产物，347 KB，不要手改
├── ref/                          上游站点快照，不参与构建
│   ├── original.html 318 KB      TCEE 衡水体字帖生成器 整站快照
│   ├── clean.html    105 KB      同上，base64 已替换为 <<BASE64>>
│   ├── extract.py                从 original.html 提取字体与去 base64 的脚本
│   └── fonts/                    提取出的 4 款字体（与 src/fonts 相同）
├── docs/
│   ├── AI_HANDOFF.md             本文件
│   ├── 开发文档.md               架构、排版引擎、为什么这么写
│   ├── 小程序迁移方案.md          改造为微信小程序的完整施工蓝图
│   ├── 来源与授权.md             代码与字体的出处、授权状态
│   └── 版本总览.md               版本矩阵
├── tests/selfcheck.py            六场景静态自检
└── releases/v1.0.0/              源码与文档快照 + SHA256SUMS
```

**改动的边界**：只有 `src/` 和 `tools/` 是"源"。`dist/` 是生成物，`ref/` 是只读参考，`releases/` 是归档快照。改 `dist/` 会被下一次 build 覆盖，改 `releases/` 会破坏哈希。

---

## 3. 关键约定（改代码前必读）

### 3.1 构建脚本的占位符协议

`build.py` 靠**字符串替换**工作，`src/` 里必须保留这三个标记，否则打包会静默失败：

| 位置 | 必须存在的字符串 | build.py 做什么 |
|---|---|---|
| `index.html` | `<link rel="stylesheet" href="./styles.css">` | 替换成 `<style>…css…</style>` |
| `index.html` | `<script src="./app.js"></script>` | 替换成 `<script>…js…</script>` |
| `styles.css` | `/* @fonts-start */` … `/* @fonts-end */` | 整段替换成 4 个 base64 `@font-face` |

**这三处一处都不能改**（包括引号、空格、路径写法）。改了就变成"构建成功但产物还是引用外部文件"的单文件 —— 双击打开会白屏。

验证方法：跑 `python tools/build.py` 后，在产物里搜 `href="./styles.css"`，搜不到就是对的。

### 3.2 排版尺寸不许随手调

`styles.css` 头部有明确警告：

> `.page` / `.page-content` / `.row` / `.gl` / `.tx` / `.bm` 的尺寸与边距参与排版测量，改动会直接影响分页与贴线，勿随意调整。

原因：分页不是 CSS 自动折行，而是 `app.js` 的 `render()` 用 `currentMetrics()` **实测**行高与可用高度后逐行装排。这些元素的 padding / border / margin 只要变 1px，`rowH` 就变了，每页装几行、页码总数全都会跟着变，但不会报错 —— 只会安静地排错。

### 3.3 字号的锚点是基线，不是行盒

字号从 70% 调到 130% 时，格线位置也要同比例缩放，且**以基线为锚**。`app.js` 里 `gridLines(mode, rowMM, scale)` 的第三个参数就是它。如果只放大字号不缩放格线，字母会跑到格子外面。

同时 `--tx-fix`（基线校准偏移）必须每帧按新字号重算 —— 它是 CSS 变量，由 `calibrateXHeight()` 写入。

### 3.4 版本号在三个地方

没有 `package.json`，版本号是本项目**手工维护**的：

1. `VERSION` 文件（仓库根，内容就一行 `1.0.0`）
2. `CHANGELOG.md` 的最新一节标题
3. `docs/版本总览.md` 的表格首行

自检 S5 会核对这三处一致。发版时还要 `python tests/selfcheck.py --archive X.Y.Z`。

### 3.5 上游快照不要动

`ref/` 里的文件是复刻时的取证材料，用于比对"原站怎么做的"。不要格式化、不要改、不要在里面加东西 —— 它的价值就在于"原样"。`ref/fonts/` 与 `src/fonts/` 的 4 个文件 SHA-256 完全相同，S1 会校验这一点，防止有人只更新了一边。

---

## 4. 怎么跑

### 4.1 直接使用（最终用户）

双击 `dist/奕旺衡水体字帖生成器.html`。不需要服务器 —— 因为 CSS、JS、字体全部内联，`file://` 协议下没有跨域问题，PNG 导出也能正常读 CSSOM。

### 4.2 开发时用分离模式（改一行刷新即见）

单文件模式下每次改动都要重新 build，太慢。开发时直接用 `src/`：

```bash
cd src
python -m http.server 8000
# 浏览器打开 http://127.0.0.1:8000/
```

`src/index.html` 里引用的是 `./styles.css`、`./app.js`、`./fonts/*.ttf`，分离文件在 HTTP 下工作正常。

**注意**：`file://` 直接打开 `src/index.html` 会因为字体跨域而回退到系统字体，排版会错位 —— 这是浏览器安全策略，不是 bug。必须走 `http://`。

改完确认没问题，再 `python tools/build.py` 生成单文件成品。

### 4.3 测试

```bash
python tests/selfcheck.py          # 六场景
python tests/selfcheck.py -v       # 逐条打印检查项
python tests/selfcheck.py --archive 1.0.1   # 归档新版本（目录已存在则拒绝）
```

---

## 5. 输出产物与交互契约

### 5.1 打印 / 存 PDF

`doPrint()` 注入 `@page { size: <当前纸型> <方向>; margin: 4mm }`，然后 `window.print()`。页边留 4mm 是安全余量，防止部分打印机裁掉内容。

### 5.2 导出 PNG

两条路径，都靠 SVG `foreignObject` 把 DOM 光栅化：

- **逐页**：每页单独一个 SVG，`scale` 2× 或 4×，按内容高度自动裁切
- **长图**：全部页竖拼，页间 24px 白边，总高超过 `LONGPAGE_MAX_PX = 16000` 直接拒绝并提示

导出前会把 `el.sheet.style.zoom` 临时置为 `1`，导出后还原 —— 导出必须是 1:1 毫米尺寸，不能带预览缩放。

文件名格式：`奕旺衡水体字帖-YYYYMMDD-HHMM-p1.png`、`…-长图.png`。

### 5.3 存档

`localStorage` 单 key `hs-copybook-v1`，结构见 `docs/开发文档.md` 第 5 节。正文存的是**段落 HTML**（因为编辑器就是 `contenteditable`），释义与整行注释是两个 map，`cfg` 是全部版面设置。刷新页面自动恢复。

### 5.4 快捷键

`Ctrl/⌘ + P` 打印、`Ctrl/⌘ + S` 导出、`Ctrl/⌘ + Shift + K` 清空。绑定在 `document` 上，见 `app.js` 第 10 章末尾。

---

## 6. 自检做什么

`tests/selfcheck.py` 六个场景，全部是**真实执行**而非形式检查：

| 场景 | 检查内容 | 怎么做的 |
|---|---|---|
| **S1 结构完整** | 必需文件齐全、字体 4 款在位、`ref/fonts` 与 `src/fonts` SHA 相同 | 逐个 `os.stat` + `hashlib.sha256` |
| **S2 构建可复现** | 重新构建一次，产物与 `dist/` 逐字节相同 | 复制 `src/` 到临时目录、跑 `build.py`、比 SHA-256 |
| **S3 引用可达** | HTML 引用的 CSS/JS/字体都在；JS 里 `getElementById('x')` 的每个 x 在 HTML 里都存在 | 正则抽取 + 集合比对 |
| **S4 敏感排除** | 无绝对路径、无 IP、无凭据；`ref/` 有来源声明 | 逐行正则扫描 |
| **S5 版本一致** | `VERSION` / `CHANGELOG` / `版本总览` 三处版本号相同 | 文本解析比对 |
| **S6 归档完整** | `releases/vX.Y.Z` 存在，`SHA256SUMS.txt` 每行都能校验通过 | 重算哈希逐行核对 |

**S3 值得单独说**：它抓的是"JS 里绑了一个 HTML 里不存在的 id"这类静默故障 —— 事件绑不上不会报错，只会在用户点按钮时毫无反应。本项目有 60+ 个 `getElementById`，靠人眼是查不完的。

**S2 是这套自检里最有价值的一条**：它把"产物是否与源码同步"从人工纪律变成了机器可验证的事实。

---

## 7. 改代码前必须知道的五个坑

### 7.1 改 `src/` 后忘了 build

`dist/` 里的成品会停留在旧版本，而自检 S2 会立刻失败。这是设计好的 —— S2 就是用来抓这个的。

### 7.2 字体没加载完就测量 → 整页错位

`measure()` 走的是 canvas `measureText`，测的是**当前实际生效的字体**。如果字体还没加载完就渲染，测到的是回退字体宽度，整页排版会按错误的宽度算，而且不会报错。

所以 `app.js` 第 13 章启动流程里，首次渲染必须等 `document.fonts.ready`。改启动逻辑时**不要把这个 awaits/回调删掉**。

### 7.3 `execCommand` 是废弃 API，但这里离不开它

加粗、倾斜、缩进、居中全靠 `document.execCommand`。它在规范里已标记废弃，Chrome 至今仍完整支持，Firefox 部分支持。

如果将来要换掉它：`app.js` 第 3 章的 `bindCommand()` / `setTraceOnRange()` / `toggleTrace()` 需要整体重写，且要自己实现 Range 操作与撤销栈。这不是小改动。

### 7.4 描红是"包裹 span"而不是"改颜色"

描红通过 `<span class="tr">` 包裹文字实现（`traceWrapperOf` / `setTraceOnRange`），不是给文字设个灰色。因为编辑器内与字帖上的描红要**同一份 DOM 结构**，渲染时才能正确识别哪些是描红。再点一次是**解包**，不是恢复颜色。

### 7.5 双击释义有三层优先级

同一行下方自上而下的顺序是固定的：**单词释义 → 句尾翻译 → 整行注释**。行距按层数自动撑开。同一个词既有星号释义又有双击释义时，**星号优先**（`extractStarGlosses` 先跑，`glossMap` 只在没有星号时才生效）。

改这块要注意：`layoutGlosses()` 的分栏算法是"以相邻释义中心的中点分栏"，不是等分 —— 等分会让短释义之间出现大片空白。

---

## 8. 已知未验证项（不要当成已验证）

以下几项在本机无法验证，`docs/版本总览.md` 与 `releases/v1.0.0/功能说明.md` 里也都标了"待确认"：

| 项 | 为什么没验 | 怎么验 |
|---|---|---|
| Firefox / Safari 下的 PNG 导出 | 只在 Chromium 验证过 | 分别在两个浏览器里导出 2× 与长图，检查是否有空白或错位 |
| 移动端编辑体验 | 未在真机验证 | iOS Safari / Android Chrome 各测一遍加粗与描红 |
| 4K 屏下的贴线精度 | 只在 100% 缩放下肉眼确认 | 150% 系统缩放下检查墨迹底边是否仍在基线描边内 |
| 打印结果 | 未接实体打印机 | 打一张，用尺量行高是否等于设定值 |
| A3 / Letter 纸型的实际打印 | 只验证了版面计算 | 有 A3 设备时打一张 |

本机环境：Windows 11 + Python 3.13。构建与自检只依赖 Python 标准库，无需 `pip install`。

---

## 9. 想改造成小程序？

读 [`小程序迁移方案.md`](小程序迁移方案.md)。那份文档把功能基线（7 大块）、排版引擎的 6 条算法、必须改造的 6 个点、13 条验收清单都列好了，是直接可以照着施工的蓝图。

一句话总结难点：**小程序没有 DOM，整套渲染要从 CSS 布局改成 Canvas 2D 自绘**，排版引擎的测量与换行要重写，但换行算法本身（第 6 章）的逻辑是可以 1:1 搬过去的。
