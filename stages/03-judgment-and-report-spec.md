# 阶段 3：五步决策判断合成与统一 `report-spec.json` 设计

## 1. 事实与判断显式分离（单一 `report-spec.json`）

在 `<runDir>/report-spec.json` 顶层显式分设 `facts[]`、`judgments[]`、`hero` 与 `sections[]`（不再维护分离的 findings/judgment/relation/views 壳文件），每条声明字段都会 100% 真实编译进 HTML 与 Markdown：

- **`facts[]` 与 `sections[]`**：只记录可复算的客观观测或受控解释，显式锚定 `result_refs`、`source`（读者可读描述，不写内部文件名或脚本路径）与 `limitations`；`robustness_status: "failed"` 的事实留档审计，严禁被判断或章节引用。混合研究可在 `facts[].evidence_refs` 或 `sections[].evidence_refs` 中引用已导入 `source-index.json` 的定性 `evidence_id`，由 `check` 自动核验回源与非 `summary` 等级，并在 HTML 与 Markdown 证据区同源渲染原音节选。
- **`judgments[]`**（严格落实五步决策推理链）：
  1. **结论标题（`title`）**：可反驳、带主语与业务含义的陈述句；剔除“高地、错位、公式、抓手、赋能”等空洞包装词。
  2. **业务解读（`interpretation`）**：结合 CP0 业务语境解释事实为什么重要。
  3. **决策改变（`decision_change`）**：说明相对当前做法或事先假设改变了什么。
  4. **反证与局限（`counterevidence[]` & `limitation`）**：至少写出一条具体竞争解释、混杂因素或失效边界（复杂反证参考 `references/judgment-synthesis.md`）。
  5. **四级行动分层（`action_status` & `action`）**：`direct`（可直接行动）、`test-first`（先小步验证）、`data-needed`（补数后再定）、`no-action`（维持观察）；前三种必须写出具体 `action`，`exploratory` 判断严禁使用 `direct`；无因果识别设计时严禁使用无条件因果断言。

## 2. 首屏合同与单源数字绑定

- **首屏（`hero`）**：一条主判断（`judgment_id`）、一句直给答案（`answer`）、1–3 条单事实依据（`evidence`）、0–4 个绑定 `metric` 的核心 KPI、1–3 条指向章节的结论导航（`conclusions`），自动继承对应判断的行动状态与重要边界。
- **零手写裸数字**：标题、正文、判断与 KPI 统一用 `{{metric:<id>}}` 引用 `metrics` 中绑定的 `scalar` 结果；百分比指标必须显式声明 `format: "percent"` 与 `input_scale: "fraction"|"percent"`，严禁在占位符后重复手写单位。

## 3. 22 种图表选型与视图闭环

- 读 `references/chart-selection.md` 从关系选图（共 22 种出版级内联 SVG 图型，含瀑布桥接、转化漏斗、双轴组合与分组柱图）。
- 每张图必须以 `view_id` 闭环对应 `plan.json` 的 `planned_views[]`（所有 `status: "keep"` 视图必须成图或写明 `omission_reason`，禁止渲染 `rejected` 视图），并以 `data_ref` 绑定唯一 `series` 结果。
- 每张图写明三步短句 `reading_guide`：`focus`（先看哪里）→ `comparison`（共同尺度比什么）→ `signal`（什么视觉信号支持结论）。

## 4. 渲染前一次过检

运行 `node scripts/quanti.mjs check <runDir> --stage preflight`，退出码 `0` 表示全部 schema、引用、裸数、视图、分类与因果门禁清零，方可进入编译。
