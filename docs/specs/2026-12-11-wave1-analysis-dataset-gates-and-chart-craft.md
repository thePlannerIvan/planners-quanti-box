# Planners Quanti Box Wave 1 Spec: 分析底表主键统一、修复溯源、门禁校准与克制出版级图表视觉升级

- **Status**: ready-for-agent
- **Related Glossary**: [GLOSSARY.md](../../GLOSSARY.md)
- **Related ADRs**: [ADR-0001](../adr/0001-repaired-lineage-dual-report-and-gate-calibration.md), [ADR-0002](../adr/0002-progressive-briefing-and-restrained-editorial-chart-craft.md)

---

## Problem Statement

1. **定量图表丧失出版级专业感**：实盘生成的定量 HTML 报告存在四类直接伤害可信度的视觉缺陷——(a) 较小 `viewBox` 的 SVG 被宽栏位向上等比拉伸，把图内 `12–13px` 刻度与数据标签吹肥成笨拙发呆的 `15px+`；(b) 单张图表混用 3–4 个高饱和色相且缺乏真实明度灰阶，偏离《经济学人》与麦肯锡高度克制的色系传统；(c) 图表顶部摆放显眼边框按钮盒，并强制渲染三栏灰底 `reading_guide` 方框，视觉噪音盖过图表主体；(d) 辅助标注线存在穿越数据标签的风险。
2. **报告正文冗余、缺少左侧轻目录且原音重复渲染**：首屏大面积 `#111` 黑底结论板视觉压迫感强；缺少桌面端常驻的纸白左侧目录跳转部件；同时渲染器将同一批定性 `evidence_refs` 在 `facts` 区与 `sections` 区各全量展开渲染一次，叠加平铺的明细数据，大幅增加阅读疲劳。
3. **跨箱记录主键分裂与脏数据修复溯源缺失**：定量箱在清洗时另行生成 `row_id` 与 `normalized-dataset.jsonl`，未与定性箱统一以 `record_id` 作为双向 `分析底表（Analysis Dataset）` 主键；面对需要脚本清洗的脏导出表格，也缺少合规的 `修复溯源（Repaired Lineage）` 血统登记入口。
4. **机械门禁伤害标题可读性并误报产品型号词**：`judgment_title_consistency` 门禁强迫把 35–45 字带条件与括号的完整判断句一字不差地复制到首屏、结论区与分节标题，使页面标题臃肿难扫读；`unbound_prose_number` 裸数字扫描将常见非度量产品规格词（如 `Speed 2K` 中的 `2`）误判为未绑定统计值。

---

## Solution

面向 `planners-quanti-box` 交付 Wave 1 架构与视觉升级，在不削弱四条硬数据底线（4 向 SHA-256 计算绑定、定性 `evidence_refs` 哈希回源、禁 `unverified_summary` 洗白、MD/HTML 字节级同源）的前提下，全面提升图表克制度、版面可扫读性与跨箱契约一致性：

1. **全面落地 `克制出版图表语法（Restrained Editorial Chart Craft）`**：全套 22 种图表收敛至严格的 **1:1 出版画布（`696px` 上限，禁止向上等比拉伸）**、**`10–11.5px` 实像素字阶**与约 `62%` 紧凑柱宽比；默认色盘锁定经真机原型拍板的 **五阶暖建筑灰阶 + 单点低饱和克制朱红（`#AE3A28`，专标负向/风险/单点焦点）**；将 `查看数据表 / 复制数据 / 下载 CSV / 下载 SVG` 保留并降噪至图脚右下角 `10.5px` 轻灰底线文字链；将强制三栏灰框 `reading_guide` 瘦身为按需出现的 1 行短导读。
2. **瑞士纸白渐进折叠简报流 + 左侧轻量目录跳转 + 消除原音重复渲染**：彻底退役大面积 `#111` 黑底首屏，与定性箱达成 100% 同源的纸白出版家族语言；桌面端配备常驻纸白左侧目录跳转部件（滚动高亮细朱红指示条、窄屏自动折叠）；彻底消除 `evidence_refs` 在 `facts` 与 `sections` 区的重复渲染，将详述事实明细、引证定性原音与完整底层数据表收纳进默认折叠 `<details>`，同源 Markdown 保持 100% 全量展开。
3. **统一 `分析底表（Analysis Dataset）` 主键与 `修复溯源（Repaired Lineage）`**：在 `normalize` 中统一以 `record_id` 为规范行级主键（导入上游 `analysis-dataset.jsonl` 或存量 `coded-corpus.jsonl` 时原样继承 `record_id`，仅保留 `row_id` 只读兼容过渡），对称支持可选的 `repaired_from` 脏数据血统登记与 `repair-log.md` 核验。
4. **门禁精准校准与 Agent 文档清扫**：`judgment_title_consistency` 保留严格的 `judgment_id` 与核心立场/数值锚定，同时放行首屏/结论/分节使用精炼杂志短题（建议 ≤22 字）；`unbound_prose_number` 为 `2K/4K/3D` 类明确非度量规格 token 建立受控白名单；同步清扫 `SKILL.md` 与参考文档中的旧规则（退役“三步读图指引”与单向“编码语料”旧词），内化观察性短题表达并严守 `causal_overclaim` 红线。

---

## User Stories

1. As a decision-maker opening a quantitative HTML report, I want every chart rendered at a locked 1:1 editorial column width (`696px` max) with crisp `10–11.5px` screen typography instead of upscaled `15px+` SVG text, so that every chart looks sharp, balanced, and publication-grade.
2. As an executive reader scanning multiple charts in a quantitative report, I want the default visual grammar to follow a calm 5-step warm architectural grayscale with a single low-chroma vermilion accent strictly for negative values, risks, or primary focal points, so that charts look cohesive with the qualitative briefing and free of garish dashboard rainbow hues.
3. As a reader inspecting diverging bar charts, grouped bars, 100% stacked bars, heatmaps, time-series lines, scatter/quadrant plots, and all other supported chart types, I want non-focal series to recede into light neutral gray tones with aligned decimal tabular numerals and ~62% bar-to-row proportions, so that key contrasts stand out immediately.
4. As a reader studying annotated trend or focal callouts on a chart, I want callout labels placed cleanly in open whitespace with simple vertical leader lines and never crossing over bar value labels, so that numbers remain 100% unobstructed.
5. As an analyst who reuses chart outputs in decks or spreadsheets, I want `查看数据表`, `复制数据`, `下载 CSV`, and `下载 SVG` preserved as quiet bottom-right footer text links instead of heavy boxed header buttons, so that export power stays one click away without visual clutter.
6. As a reader interpreting self-explanatory charts (such as heatmaps or simple ranked bars), I want the forced 3-column grey `reading_guide` box replaced by an optional concise 1-line guide below the subtitle (omitted when self-evident), so that layout chrome never drowns the data.
7. As a reader opening the quantitative HTML report on desktop, I want a Swiss paper-white briefing stream without a glaring `#111` black hero slab and a sticky paper-white left Table-of-Contents rail with scroll-spy vermilion active highlighting, so that I can jump effortlessly across summary, chart views, decision verdicts, and appendices.
8. As a reader opening the quantitative HTML report on a 390px mobile device or printing to PDF, I want the left TOC rail to collapse into a clean top toggle on mobile (zero horizontal overflow) and hide gracefully in print layout, with the attribution watermark never colliding with body copy or footers.
9. As a reader reviewing a mixed-methods quantitative report that cites qualitative `evidence_refs`, I want each cited qualitative verbatim to render only once inside a tidy collapsible `<details>` block rather than being duplicated in full across both `facts` and `sections`, so that reading stays crisp while full provenance remains one click away.
10. As a downstream consumer or auditor reading `analysis-report.md`, I want the single-source Markdown output to remain 100% expanded with all facts, underlying data tables, cited qualitative verbatims, and computation traces intact, while the final `门禁（Gate）` continues enforcing byte-exact single-source SHA-256 parity on both Markdown and HTML.
11. As a quantitative analyst writing report titles, I want concise magazine-style short headlines (up to ~22 characters) in the hero, executive summary, and section headers while keeping the full conditional qualification inside the linked judgment card, so that headlines scan in 3 seconds without failing `judgment_title_consistency`.
12. As an auditor checking report integrity after relaxing literal title equality, I want `judgment_title_consistency` to still enforce valid `judgment_id` linkage, consistent `action_status`, and zero contradiction in direction or bound metrics between short headlines and judgment cards, so that concise phrasing can never distort conclusions.
13. As an analyst studying products whose legitimate names contain compact technical tokens like `Speed 2K`, `4K`, or `3D`, I want `unbound_prose_number` to recognize non-metric specification tokens without false positives while still blocking every unbound statistical number, so that I never have to mangle product names to pass the gate.
14. As a quantitative analyst ingesting dirty raw CSV/TSV/Excel exports that required deterministic repair before normalization, I want `normalize` and `check` to accept `repaired_from` lineage metadata so the untouched raw file remains anchored as `source` with its SHA-256 and `repair-log.md` is verified, without inventing a fourth `Provenance` enum.
15. As a researcher running `Quali → Quanti` handoffs, I want `normalize --from-quali-analysis` to read either the canonical `analysis-dataset.jsonl` or legacy `coded-corpus.jsonl`, preserve upstream `record_id` as the unified primary key without splitting into a conflicting `row_id`, and emit an immutable `analysis-dataset.jsonl` snapshot (while preserving legacy `normalized-dataset.jsonl` compatibility for existing scripts).
16. As an analyst writing quantitative prose, I want skill guidance to reinforce short observational headlines and non-repetitive chart-text pairing while strictly cooperating with `causal_overclaim` to prohibit causal persuasion verbs on observational data.
17. As a maintainer running automated checks, I want `SKILL.md`, reference guides, and chart tests thoroughly swept of retired rules (such as mandatory 3-step reading guides, primary one-way `coded-corpus` naming, and old saturated multi-hue palettes), with regression assertions guarding against backsliding.

---

## Implementation Decisions

### A. `克制出版图表语法（Restrained Editorial Chart Craft）` Across All 22 Chart Renderers
- Lock the editorial main reading column width (~`760px`) and set the canonical SVG canvas coordinate width to `696px` with `max-width: 696px; width: 100%; height: auto` in CSS so SVGs render strictly at **1:1 on desktop and never upscale** to inflate typography.
- Adopt the verified v2 Chart Craft palette and typographic tokens (extracted directly from the user-approved `chart-craft-v2-prototype` Mode 1):
  ```json
  {
    "canvas": { "paper": "#FAFAF8", "plate": "#FFFFFF", "svgWidth": 696 },
    "typographyPx": { "axisTick": 10, "valueLabel": 10.5, "categoryLabel": 11, "callout": 10.5, "chartTitle": 16.5, "chartSub": 12, "footerLink": 10.5 },
    "ink": { "primary": "#1A1A18", "secondary": "#4A4A45", "muted": "#767670", "grid": "#EFEFE9", "rule": "#E2E2DA" },
    "accent": { "focusVermilion": "#AE3A28", "softVermilion": "#DFB6AE" },
    "grayscaleRamp": {
      "divergingPos": { "focus": "#4A4A45", "soft": "#C6C6BE" },
      "divergingNeg": { "focus": "#AE3A28", "soft": "#DFB6AE" },
      "groupedSeries": ["#D6D6CE", "#8D8D86", "#AE3A28"],
      "stacked4Step": ["#2D2D2A", "#9A9A92", "#DCDCD4", "#AE3A28"],
      "heatmap5Step": ["#F7F7F3", "#E6E6DE", "#C2C2B8", "#75756E", "#2B2B28"]
    }
  }
  ```
- Enforce universal chart craft invariants across the chart rendering module:
  - Maximum 2 hues per chart (warm architectural stone grayscale + single `#AE3A28` low-chroma vermilion strictly for negative/risk/focal highlights).
  - Compact Tufte bar-to-row fill ratio (~`60%–65%`), `font-variant-numeric: tabular-nums`, aligned decimal precision, and clean negative-zero baseline rules.
  - Eliminate any trend/callout line geometry that crosses over bar/point numeric labels; place callouts in open whitespace with crisp vertical pointer hairlines.
- Restructure chart container chrome in the report renderer:
  - Move `查看数据表`, `复制数据`, `下载 CSV`, `下载 SVG` from boxed top-bar controls to subtle `10.5px` muted underlined footer links aligned bottom-right alongside the source note.
  - Replace the mandatory 3-column grey `reading_guide` block with an optional concise 1-line guide (`border-left: 2px solid #E2E2DA`) under the chart subtitle; accept both legacy object `reading_guide` (collapsing cleanly to a single concise line for backward compatibility) and compact string `reading_guide`, omitting the block entirely when absent.

### B. Swiss Paper-White Progressive Briefing, Left Sticky TOC Rail, and Evidence Deduplication
- Retire the `#111` giant black hero slab and align the HTML shell 1:1 with `planners-quali-box`'s Swiss paper-white editorial design tokens and safe non-overlapping watermark placement (`阿祖不看 TVC · demyth.info`).
- Add a **Sticky Left TOC Rail** matching `planners-quali-box`: fixed/sticky quiet paper-white left navigation on desktop (`>=1120px`) covering top conclusions, each planned view/section, decision verdicts, and appendices, with scroll-spy active highlighting (`2px` `#AE3A28` left bar), auto-collapsing into a top toggle on mobile (`390px`), and hidden in print media.
- Fix duplicate `evidence_refs` rendering: render each section's cited qualitative verbatims exactly once inside a collapsed native `<details>` block (never repeating the same verbatim card across both `facts` and `sections`).
- Fold detailed supporting fact lists, cited qualitative verbatims, full underlying numeric data tables, and technical computation/provenance ledgers into native `<details>` blocks in HTML while preserving 100% expanded content in single-source `analysis-report.md`.

### C. Unified `分析底表（Analysis Dataset）` Primary Key (`record_id`) & `repaired_from` Lineage
- Standardize `record_id` as the canonical row primary key in `normalize` and `dataset-manifest`:
  - When ingesting an upstream `分析底表` (supporting both `analysis-dataset.jsonl` and legacy `coded-corpus.jsonl` under `--from-quali-analysis`), preserve the upstream `record_id` verbatim without minting a competing identifier.
  - When ingesting raw tables without `record_id`, mint deterministic `record_id` values; retain `row_id` only as a deprecated mirrored compatibility field during Wave 1 so existing downstream scripts and tests transition without silent breakage.
  - Emit the immutable normalized snapshot cleanly while keeping path compatibility with `dataset-manifest.json`.
- Support optional `repaired_from: { path, script, log, summary }` in `normalize` (`--inputs-config`) symmetrically with `planners-quali-box`: anchor the untouched dirty raw file in `origin` as `source` with its SHA-256 (never `excluded`), record script/log hashes in `audit_layer`, and verify them inside `check`.

### D. Gate Calibration & Spec-Token Whitelist
- **Unchanged hard integrity rails**: keep 100% enforcement of 4-way SHA-256 `computation_trace` verification, `evidence_refs` hash/provenance verification, `fail-fast viability` blocking, `causal_overclaim` blocking, and byte-exact single-source MD/HTML SHA-256 verification.
- **Calibrate `judgment_title_consistency`**: enforce that every hero conclusion, executive summary bullet, and section claim explicitly binds a valid `judgment_id` (preserving `action_status` and metric binding alignment), while allowing concise scannable headlines (recommended ≤22 chars) instead of requiring verbatim character-for-character duplication of long conditional judgment sentences.
- **Refine `unbound_prose_number`**: whitelist tightly bounded non-metric technical/product specification tokens where digits are immediately bonded to standard specification suffixes (`2K`, `4K`, `8K`, `3D`, `5G`, etc., case-insensitive word-bounded) while keeping full bare-number scanning active on all standalone counts, percentages, ratios, and scores.

### E. Skill Documentation Hygiene (`planning-before-create-skill` & `writing-for-agents`) & Deprecation Sweep
- Update `SKILL.md` preserving tight `OKR / Tools / Playbook` single-source discipline:
  - Replace primary `编码语料（coded-corpus）` wording with `分析底表（Analysis Dataset）` aligned to `GLOSSARY.md`.
  - Remove the retired mandatory "配三步读图指引" instruction from Playbook Step 4, updating it to optional 1-line guide + short observational headlines.
  - Update `references/chart-selection.md`, `references/judgment-synthesis.md`, and `references/stages.md` to document the 1:1 `696px` 5-step warm architectural grayscale + single `#AE3A28` vermilion craft spec, short-headline discipline (isolating causal persuasion verbs), and `repaired_from` config.
- Perform a full **Deprecation Sweep** across renderer CSS/HTML, chart palette constants, references, and visual tests so no retired saturated palettes, boxed top export bars, mandatory 3-column grey reading-guide boxes, or giant `#111` hero slabs linger.

---

## Testing Decisions

We test **observable external behavior at three existing high-level seams** without introducing new test frameworks or asserting private internal helper implementation details:

1. **Seam 1 · Unified CLI & Black-Box Regression Runner** (prior art: existing `quanti_ingest_compute`, `quanti_check_and_handoff`, `mixed_handoff`, `report_pipeline`, `quanti_hardening`, and `quanti_properties` suites orchestrated by `evals/run.mjs`):
   - Exercise `normalize` + `check` for `repaired_from` lineage (passing valid raw+script+log bundles, blocking missing logs / drifted hashes / `excluded` raw origins) and unified `record_id` preservation when importing `analysis-dataset.jsonl` or legacy `coded-corpus.jsonl`.
   - Exercise `check --stage preflight|final` to confirm (a) concise ≤22-char headlines anchored via `judgment_id` pass while dangling/mismatched `judgment_id` or contradictory `action_status` still fail loudly, and (b) specification tokens (`Speed 2K`, `4K`, `3D`) pass `unbound_prose_number` while genuine unbound statistics still fail.
   - Exercise `render` + `check --stage final` to assert each cited `evidence_ref` renders once inside collapsed `<details>` in HTML (zero `facts`/`sections` duplication), Markdown stays 100% expanded, and any post-render HTML/MD tampering fails SHA-256 parity.
2. **Seam 2 · Headless Chromium Visual Smoke & 22-Chart Gallery Seam** (prior art: existing `test_chart_types`, `test_swiss_editorial_and_primitives`, and `test_visual_smoke_blindspots` driving `quanti.mjs visual-smoke --per-chart` across 22 baseline charts + 29 edge-case gallery):
   - Assert in real Chromium geometry across all 22 chart types + 29 edge cases that rendered SVG width never exceeds `696px` (zero upscaling), actual computed label font sizes stay within the compact editorial range, retired saturated multi-hue palette tokens do not appear, export links sit quietly in the footer (zero boxed top toolbar), optional 1-line guide renders cleanly (and omits cleanly when absent), and zero annotation lines collide with text bounding boxes.
   - Assert report shell geometry: zero `#111` giant hero slab, sticky paper-white left TOC rail visible and interactive on `1440px` desktop without obscuring the main column, collapsed on `390px` mobile with zero overflow, watermark clear of all text, and zero console errors.
   - Re-render the existing 1,501-record real-world mixed-methods quantitative report and visually inspect fresh screenshots.
3. **Seam 3 · Skill Engineering, Shared-Primitive Parity & Library Gate Seam** (prior art: `lint_skill.py`, `validate_library.py`, and library-level `_maintenance/test_shared_primitives_parity.mjs`):
   - Confirm clean skill lint, public-repo hygiene, zero retired phrasing ("三步读图指引", primary one-way `编码语料`), and cross-repo shared primitive parity.

---

## Out of Scope

- **Wave 2 `Quanti → Quali` Reverse Dataset Write-Back**: `quanti.mjs compute` writing appended row-level derived feature/segment columns back to `analysis-dataset.jsonl` with origin-immutability verification and `verified-analysis.json` hash binding (scheduled for Wave 2 alongside `planners-quali-box`'s `--from-quanti-analysis` intake and validated on a real mixed metrics+text dataset).
- Merging qualitative and quantitative deliverables into a single combined report (`ADR-0001` keeps dual independent reports as default).
- Adding external npm dependencies, client-side charting libraries, or a fourth `来源等级（Provenance）` enum.
- Refreshing public README showcase screenshots, syncing local runtimes (`publish_skills.py`), or pushing to GitHub (gated on post-implementation visual verification and explicit sign-off).

---

## Further Notes

- Implementation will keep a baseline copy of the current 1,501-record quantitative HTML report for direct before/after visual verification, inspect real headless Chromium per-chart and full-page screenshots after the full `Deprecation Sweep`, and open both upgraded reports in Chrome for final user sign-off before publication.
