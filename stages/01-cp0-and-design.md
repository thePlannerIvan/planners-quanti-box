# 阶段 1：数据强体检、证据可用性熔断与 CP0 对话确认

## 1. 数据全景与可用性熔断

先运行 `node scripts/quanti.mjs inspect <原始文件...> --output <runDir>/data-profile.json`（按需加 `--sheet`、`--header-row`、`--outcome`、`--group`、`--entity-key`、`--time-col`）：

- 核对观察单位（一行代表谁/什么、是否存在跨表重复或一对多连接）、时间窗口、数据生成机制（总体、抽样、搜索或榜单）与字段尺度（中文 `万/亿/千/w/k`、显式百分比尺度、货币与日期）。
- 读 `references/relation-discovery.md` 评估数据回答原问题的能力；抽样问卷同时读 `references/survey-quality-gate.md`。
- **证据可用性熔断（Evidence Viability Gate）**：若 `data-profile.json` 的 `viability.status` 为 `fatal`（如结果变量全零/零变异、分组仅单一取值、必需字段缺失），立即在 CP0 建议停止原路径并列出具体补数清单；只有当用户明确批准独立重定义的探索任务时，才可在 `plan.json` 写入 `fatal_override_approved: true` 与具体 `fork_scope`。

## 2. 最小决策语境恢复

优先从用户消息、Brief 与项目材料恢复，只追问会实质改变方法或行动边界的缺口：

- 谁使用结论（决策者）、要做的具体决定（继续/停止/选择/调整）；
- 当前做法或事先假设、关键约束（时间/预算/渠道/样本）与有业务意义的变化标准。

## 3. CP0 纯对话确认界面

按 `methods/decision-recipe-registry.md`、`methods/method-registry.md` 单开主 Playbook（最多一个有增益辅 Playbook），用自然语言简洁呈现以下 7 项，随后**停止并等待用户明确批准或修改**：

1. **数据结构与证据能力**：观察单位、样本范围、字段尺度风险与 `viability` 状态（`ok` / `warning` / `fatal`）。
2. **决策语境理解**：当前理解的决策目标、约束与未确认缺口。
3. **推荐分档与方法**：`Quick` / `Standard` / `Deep`、主方法（及必要辅方法）与取舍理由。
4. **关系视图规划（`planned_views[]`）**：拟检验的 3–6 个核心变量关系与边界（先定关系、后选图表）。
5. **去重与指标口径（`dedup_policy` & `metric_contracts`）**：实体主键、去重口径、分母定义、允许与禁止用途。
6. **预期获得**：最终能回答的决策信息与交付形式（离线 HTML + 完整 Markdown）。
7. **不能回答与边界**：样本、测量、因果与外推限制，请求用户确认或调整。

## 4. 落盘轻量 `plan.json` 与设计门禁

获得用户明确批准后：

- 写出 `<runDir>/plan.json`（符合 `contracts/plan.schema.json`），把**确认范围**（批准了什么、未批准什么）写成一句话写入 `confirmation_scope`（编译时自动落入报告方法章）；不创建机器确认记录文件。
- 运行 `node scripts/quanti.mjs check <runDir> --stage design`，退出码 `0` 方可进入阶段 2。
