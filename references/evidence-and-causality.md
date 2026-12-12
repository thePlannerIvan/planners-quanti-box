# 证据、解释与因果边界

## 四层表达

| 类型 | 定义 | 语气 |
|---|---|---|
| 事实 | 按已声明口径直接计算 | “数据显示” |
| 解释 | 最能解释事实的当前理解 | “这更像/可能与…相关” |
| 假设 | 数据不能单独裁决的可验证原因 | “一个待验证假设是” |
| 建议 | 基于事实、风险和用户目标的行动 | 说明适用条件和验证方式 |

## Finding 置信度

不使用全局固定行数门槛。综合判断：

- 样本覆盖与分母。
- 效应大小和不确定性。
- 多口径、多期间或多来源是否一致。
- 是否被极端值、缺失、选择偏差或后验挑选驱动。
- 是否存在同样合理的替代解释。

报告每个重要 finding 说明置信度的理由，而不只放一个颜色标签。

## 因果检查与实质诊断凭证（`causal_diagnostics`）

在正文、判断卡、首屏/分节展示短题及图标题中使用“导致/影响/促进/抑制/驱动/带来”或标记 `evidence_level: "causal"` 前逐项核验：

1. 处置/暴露和结果是什么？
2. 选择进入各组的机制是什么？
3. 有哪些共同原因同时影响暴露和结果？
4. 识别来自随机化、准实验还是可辩护假设？
5. 是否存在前趋势、配比失衡、干扰或溢出？

**实质化因果诊断`门禁（Gate）`**：仅在 `plan.json` 自报 `causal_design`（如 `"ab-test"` / `"rct"` / `"did"` / `"rdd"` / `"iv"` / `"quasi-experimental"`）**不会**放行因果断言。必须先由计算脚本将对应`因果诊断凭证（Causal Diagnostic Evidence）`落盘至 `analysis-results.json`（如随机实验的样本配比失衡 `srm-p-value`（$p \ge 0.05$）与协变量平衡度 `balance-smd`（$|\text{SMD}| \le 0.1$），准实验的 `did-pretrend-check` / `placebo` / `sensitivity`），并在 `plan.json` 的 `causal_diagnostics` 中绑定 `result_ids[]` 且检验通过（`verified: true`）。缺少或未通过诊断凭证时，`quanti.mjs check` 强制触发 `causal_diagnostics_missing` 与 `causal_overclaim` 拦截，报告须降级为描述或关联语气（如“呈现/高于/伴随/共现”）并给出 A/B、准实验或分层补证方案。
