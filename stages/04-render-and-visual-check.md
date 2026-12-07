# 阶段 4：单源编译、终检交接、视觉事实核查与交付后批注回写

## 1. 固定编译与终检命令

```bash
node scripts/quanti.mjs render <RUN_DIRECTORY>
node scripts/quanti.mjs check <RUN_DIRECTORY> --stage final
node scripts/quanti.mjs visual-smoke <RUN_DIRECTORY>
```

- `quanti.mjs render` 是唯一报告编译入口，一次输出内容绝对同源的 `analysis-report.html`（单文件离线、含 `<meta name="artifact-version">` 与标准水印 `阿祖不看 TVC · demyth.info`）与 `analysis-report.md`（完整包含核心 KPI、正文章节表、全部图表底层数据表、业务解读、反证与边界）。
- `quanti.mjs check --stage final` 一次核验全部哈希指纹、离线单文件契约、逐图 `data-render-values-sha256` 与 Markdown 双向数字同步；通过后自动写出 `verified-analysis.json` 并登记回 `source-index.json`（完整继承上游 `provenance` 上限与全部 `blind_spots[]`，供下游提案主线、逐页文案与独立事实核查无缝承接）。Quick 档需交接下游时加 `--register-handoff --provenance primary|secondary|press`。

## 2. 确定性 `visual-smoke` 与一次视觉事实核查

- `quanti.mjs visual-smoke <RUN_DIRECTORY>`（大报告可加 `--per-chart`）在单次无头 Chromium 会话内检查 `1440px` 桌面、`390px` 窄屏与打印三种视口：验证零横向溢出、水印可见、零未解析占位符/长浮点、全图读图指引覆盖以及 SVG 标签零裁切。
- 烟测通过后，用视觉能力查看截图完成**一次有目标的视觉事实核查（Visual Fact-Check）**：
  1. 首屏能否在 20 秒内看清「数据改变了什么判断」与核心边界；
  2. 主图与最复杂图（坡度、小多图、双轴、热力、瀑布/漏斗等）标签、刻度、单位与分母是否清晰无重叠；
  3. 随机核对主图中的两个数值与底层结果及标题主张一致（条长、斜率方向、象限位置与数值严格吻合）。
- 确认无硬伤后，直接用浏览器打开 `analysis-report.html` 交付用户。

## 3. 交付后可选空间批注与返修回写铁律

- CP0 方案协商永久留在对话中，本报告不内嵌审阅桥或表单；成品 HTML 头部自动输出确定性 `<meta name="artifact-version">` 锚点且零 `localStorage` 依赖，兼容交付后由用户按需调用外部 `planners-review-core`（`open-artifact.mjs`）开展空间批注。
- **返修铁律**：收到空间批注或文字修改意见后，必须回写 `report-spec.json`（若涉口径或计算则回写 `plan.json` 与计算脚本）并重新执行 `render` → `check --stage final` → `visual-smoke`，确保 HTML 与 Markdown 始终单源一致，严禁直接手改成品 HTML。
