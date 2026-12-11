# 06: 定量 Skill 文档瘦身、旧规退役清扫、跨仓一致性校验与美津浓定量实盘验收

**What to build:** 按 `planning-before-create-skill` 与 `writing-for-agents` 完成 `planners-quanti-box` 文档同步与全链路旧设计退役清扫：更新 `SKILL.md` 与参考文档（彻底退役“三步读图指引”与单向“编码语料”主称谓，对齐 `分析底表（Analysis Dataset）`、观察性短题纪律、`repaired_from` 与克制出版图表规范），全绿通过全部 15 套回归、Skill 静态 lint、库级公开卫生与跨仓共享原语一致性校验，并用既有 1,501 条混合研究实盘数据重编定量报告完成逐图视觉验收。

**Blocked by:** 01: `normalize` 主键统一（`record_id`）、`分析底表` 兼容导入与 `repaired_from` 修复溯源, 02: 定量门禁精准校准（`judgment_title_consistency` 短题放行 + `2K/4K/3D` 规格白名单）, 03: 瑞士纸白渐进折叠版面、左侧轻量目录、图脚轻链与消除 `evidence_refs` 重复渲染, 04: 克制出版图表底座（1:1 `696px` + 10–11.5px + 五阶暖灰/单点朱红）与 10 种高频核心图升级, 05: 其余 12 种进阶图表对齐与全量 22 基线 + 29 边界画廊 Chromium 巡检清零

**Status:** done

- [x] `SKILL.md` 恪守 `OKR / Tools / Playbook` 单源无重复分工，术语与 `GLOSSARY.md` 100% 对齐，彻底清扫退役的“三步读图指引”、单向“编码语料”主称谓与旧饱和色盘说明
- [x] `references/` 同步更新克制出版图表语法、短题判断句规范（严守观察性语域与 `causal_overclaim` 协同）与 `repaired_from` 配置约定
- [x] `node evals/run.mjs`（全部 15 套）、`lint_skill.py`、`validate_library.py --source-only` 与 `_maintenance/test_shared_primitives_parity.mjs` 全部 0 错误通过
- [x] 用既有 1,501 条真实混研项目执行 `render` → `check --stage final` → `visual-smoke --per-chart` 并目检全页与每张单图截图确认零视觉异常
