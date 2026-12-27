# Quanti Box 技术说明

[返回使用指南](README.md)

## 权威接口、任务分档与方案确认（Plan Sign-off）

- **四件核心产物 + 轻量 `plan.json`**：`source-index.json`（Standard/Deep 必选，`source-index/4.0.0`，支持 `repaired_from` `修复溯源（Repaired Lineage）`与跨箱`分析底表（Analysis Dataset）`导入）→ `dataset-manifest.json`（统一 `record_id` 主键）→ `analysis-results.json`（脚本直出并绑定`计算轨迹（computation_trace）`哈希）→ 统一 `report-spec.json`（显式落实`事实与判断分离（Fact vs. Judgment Separation）`与观察性短题锚定），经`单源编译（Single-source render）`一次生成 100% 全展开 Markdown 与瑞士纸白`渐进折叠（Progressive Disclosure）`离线 HTML（22 种 1:1 `696px` 内联 SVG 图表、左侧轻目录、图脚轻链与去重折叠定性原音）。
- **任务分档**：`Quick`（单表低风险描述/比较）、`Standard`（多维跨表规范化 + `来源台账（Source Index）` + 正式 HTML）、`Deep`（分类、推断、驱动、因果或预测，加载专项门禁）。
- **`方案确认（Plan Sign-off）`**：先跑 `quanti.mjs inspect` 完成`数据体检`与`数据可行性检查（Fail-fast viability check）`，对话确认后写 `plan.json`（含一句话确认范围 `confirmation_scope`）并运行 `node scripts/quanti.mjs check <RUN_DIRECTORY> --stage design`。
- **公共模组解析（`scripts/lib/planners-modules.mjs`）**：本 Skill 仅解析并消费 `planners-fact-check`（负责 `source-index/4.0.0` 数据快照登记与`可继承的分析结果（verified_analysis）`交接），按以下顺序查找（只解析、不自动克隆）：
  1. `$PLANNERS_MODULES_HOME/planners-fact-check`
  2. 祖先目录下的平铺兄弟 `<skills-root>/planners-fact-check` 或 monorepo 分类目录
  3. `$PLANNERS_MODULES_INSTALL_DIR/planners-fact-check` 或 `~/.planners-modules/planners-fact-check`

```bash
# 查看主 CLI 与全部子命令帮助
node scripts/quanti.mjs --help

# 检查 planners-fact-check 模组解析是否就绪
node scripts/lib/planners-modules.mjs --check

# 标准校验、单源渲染与无头 Chromium 烟测
node scripts/quanti.mjs check <RUN_DIRECTORY> --stage design
node scripts/quanti.mjs check <RUN_DIRECTORY> --stage preflight
node scripts/quanti.mjs render <RUN_DIRECTORY>
node scripts/quanti.mjs check <RUN_DIRECTORY> --stage final
node scripts/quanti.mjs visual-smoke <RUN_DIRECTORY>
```

## 目录结构

```text
planners-quanti-box/
├── SKILL.md
├── GLOSSARY.md          # 领域词表与禁用同义词
├── agents/openai.yaml
├── assets/report-shell.html
├── contracts/           # data-profile / plan / dataset-manifest / analysis-results / report-spec / classification-audit
├── docs/adr/            # 架构决策记录（0001–0004）
├── evals/               # 唯一回归入口 run.mjs、fixtures 与场景评测清单
├── references/          # 分析罗盘（analytical-compass.md）、阶段细则（stages.md）、9 套统计算子、3 张避坑卡、22 图表选型与判断合成
└── scripts/             # 主 CLI (quanti.mjs) 与 lib/ (charts/inspect/normalize/compute/check/render/visual-smoke)
```

## 回归测试

```bash
node evals/run.mjs       # 唯一回归总入口（涵盖全部 17 套确定性回归测试）
```

## 兼容入口

已有逐页撰写流程可继续使用 [Bypage](https://github.com/thePlannerIvan/planners-bypage)。

## English Summary

Planners Quanti Box turns structured spreadsheets and tables into reproducible quantitative decisions. It inspects data viability, requires explicit approval of an analysis brief before computing, prevents unwarranted causal claims, keeps results, findings, and judgments separately traceable, and renders an offline single-file HTML report.
