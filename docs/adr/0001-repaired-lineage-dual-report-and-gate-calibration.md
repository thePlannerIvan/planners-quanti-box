---
status: accepted
date: 2026-12-11
---

# 双箱独立报告边界、双向分析底表契约、脏数据溯源与判定标题门禁校准

## Context

首轮「定性编码 → 定量统计建模」跨箱完整实盘验证了 `--from-quali-analysis` 原生交接与定性 `evidence_refs` 哈希回源的高可靠价值，同时也暴露出四类流程边界、双向载体与门禁摩擦：

1. **混合研究交付形态取舍**：当用户对同一批素材先后运行定性与定量分析箱时，存在「合并产出单一巨型报告」与「保持双箱各自独立交付报告、靠结构化底座串联」两条路线。
2. **双箱记录载体不对称与主键分裂**：定量箱目前自行生成 `row_id` 与 `normalized-dataset.jsonl`，且 `compute_analysis.py` 算出的行级分群、分箱与异常标记（如爆文层级、NPS 流失群、字长四分位）仅停留在内存汇总后丢弃，未回写到可继承的记录底表，导致「先定量分层找异常 → 后交定性深挖 Why」（`Quanti → Quali`）与多轮往返钻取路径断裂。
3. **脏原始表格清洗血统缺口**：定量箱接手外部脏导出表格时，需要在不新增第四级 `来源等级（Provenance）`、也不把未改动原件标为 `excluded` 的前提下，记录可复现修复脚本与日志。
4. **机械门禁伤害版面可读性与误报型号词**：
   - `judgment_title_consistency` 门禁强制要求判断卡的完整条件句（常达 35–45 字含样本条件与边界括号）一字不差地原样复制到首屏摘要、结论区与分节标题，导致页面标题臃肿难扫读；
   - `unbound_prose_number` 裸数字扫描将常见产品规格词（如 `Speed 2K` 中的 `2`）误报为未绑定统计数值。

## Decision

1. **维持「双箱各自独立报告 + 双向 `分析底表（Analysis Dataset）` 快照链」为默认形态（不新增第三箱）**：
   - 不强行把 `quali/report.html` 与 `quanti/analysis-report.html` 拼成单一超长报告；两箱保持职责清晰，各自交付独立静态报告。
   - **统一 `record_id` 主键与不可变快照链**：定量箱逐步以跨箱统一的 `record_id` 取代独立的 `row_id` 分裂（兼容存量 `row_id` 读取）；每次运行在各自目录产出不可变宽表快照 `analysis-dataset.jsonl`（兼容读取定性 `analysis-dataset.jsonl` 与存量 `coded-corpus.jsonl`），导入上游底表时必须原样继承 `record_id` 与全部原始列及上游派生列，只追加不覆盖，不原地覆写上游文件以保全前轮 `SHA-256` 审计。
   - **支持 `compute` 可选回写行级衍生列（Wave 2 落地代码）**：`quanti.mjs compute` 规划支持可选将脚本产出的行级分群、分箱、异常标记与衍生指标列以只增不毁方式写回本轮 `analysis-dataset.jsonl`，由确定性校验核实原始列与 `record_id` 零篡改，并将底表 SHA-256 绑定进 `analysis-results.json` 与 `verified-analysis.json`，供定性箱执行 `Quanti → Quali` 解释性深挖与往返钻取。
2. **在 `normalize` 中对称支持 `repaired_from` 声明实现 `修复溯源（Repaired Lineage）`**：
   - 复用 `source-index/3.0.0` 三值 `来源等级（Provenance）`，不设第四级枚举；`normalize` 接收可选 `repaired_from: { path, script, log, summary }`，将未改动原始文件锁定在 `origin`（保持 `source` 等级与原件 SHA-256），在 `audit_layer` 记录可复现修复脚本摘要与 `repair-log.md`。
3. **校准两项机械门禁并保持数据底线零松动**：
   - **坚守四条硬底线**：报告数字 100% 绑定确定性 `analysis-results.json`（4 向 SHA-256 校验）、定性 `evidence_refs` 逐条哈希回源、严禁 `unverified_summary` 洗白与盲区丢失、Markdown/HTML 字节级单源一致。
   - **校准 `judgment_title_consistency`**：保留严格的 `judgment_id` 锚定与 `action_status` / 证据引用一致性校验，但允许首屏、结论条与分节标题使用精炼杂志短题（建议 ≤22 字），将完整条件句与样本边界保留在对应判断卡中，不再强制多处逐字复写同一长句。
   - **修复型号规格词误报**：在 `unbound_prose_number` 扫描器中对明确的非度量型号规格 token（如 `2K`、`4K`、`3D` 等字母紧邻规格模式）建立受控白名单，消除被迫改写型号名的绕路。
4. **内化可扫读短题表达，隔离说服性因果动词**：
   - 不在定量报告写作阶段直接调用 `slide-copy`；仅吸收其短标题结论链、3 秒扫读层级与文字不复读图表的结构纪律，严格与现有 `causal_overclaim` 门禁协同，维持观察性关联语域。

## Considered Options

- **新增合并命令把定性与定量输出拼接成一份超级报告，或拆出独立第三箱做数据清洗底座（否决）**：硬拼报告会导致阅读节奏错乱且耦合两套模板；拆出第三箱违背独立开源开箱即用原则且增加单箱使用摩擦。
- **两箱共用项目根目录同一份底表原地覆写（否决）**：第二箱写盘会立即破坏第一箱 `compute --verify` 与 `verified-analysis.json` 的输入哈希验真；采用每轮运行目录不可变宽表快照链可彻底避免审计破坏。
- **彻底取消 `judgment_title_consistency` 检查（否决）**：完全取消会导致结论区与正文判断脱节或私自改写判断倾向；保留 `judgment_id` 强绑定与关键数值绑定、仅放开标题字面等长要求，既守住事实一致又解放标题可读性。

## Consequences

- **分两波实施落地**：
  - **Wave 1（契约与现有路径升级，随千条级真实评论实盘验收）**：落地 `normalize` 的 `record_id` 主键统一、`analysis-dataset.jsonl` 兼容读取、`repaired_from` 血统登记与校验，以及 `judgment_title_consistency` 短题校准与 `2K/4K` 型号白名单。
  - **Wave 2（反向闭环，配合真实「指标+正文」混合表实盘验收）**：落地 `compute` 可选回写行级衍生列至 `analysis-dataset.jsonl`、原列只增不毁校验与 `verified-analysis.json` 哈希绑定，贯通 `Quanti → Quali` 与多轮往返钻取。
