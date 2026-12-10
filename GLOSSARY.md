# Planners Quanti Box

面向结构化表格与`编码语料（coded-corpus）`的定量决策分析与出版级报告工具箱：以可计算量为证据单位，经`数据体检`、`数据可行性检查（Fail-fast viability check）`与`方案确认（Plan Sign-off）`后，完成规范清洗、可复现计算、事实与判断分离以及`单源编译（Single-source render）`交付。

## Language

**数据体检**:
分析启动前对原始表格结构、中文字段量级、百分比尺度、缺失、重复记录与多表连接风险执行的系统诊断。
_Avoid_: 跳过清洗直接分析、数据可行性检查

**数据可行性检查（Fail-fast viability check）**:
在方法确认前对现有数据能否回答目标问题作出的前置硬判定；当出现结果变量零变异、缺少有效对照分组或关键字段结构性缺失等致命缺口（`fatal`）时，立即中止原分析路径并列出补数清单。
_Avoid_: 普通体检提示、软警告、带病出图

**方案确认（Plan Sign-off）**:
在`数据体检`与`数据可行性检查（Fail-fast viability check）`完成后，于对话中向用户提交分析分档、主方法、拟检`候选视图（planned_views）`、`规范去重口径（dedup_policy）`、`指标定义（Metric Contract）`、样本边界与预期产出并取得人工确认的前置对齐节点。
_Avoid_: 跳过确认直接执行、交互表单确认

**规范去重口径（dedup_policy）**:
在清洗与多表合并前由人机共同确认的实体主键、去重边界与跨表连接规则，涵盖 `none`、`keep-first`、`keep-last`、`keep-all-tagged`、`error-on-duplicate` 与 `group-entity`（按 `source_group + entity_key` 分组内去重），用于消除同组重复记录混算，同时保留跨品牌或跨批次的独立观测。
_Avoid_: 自动全行去重、隐式合并、未声明过滤

**来源台账（Source Index）**:
记录当次分析所依赖全部数据文件路径、`来源等级（Provenance）`、`已读范围（read_scope）`、`未读缺口（gap_scope）`与`可继承的分析结果（verified_analysis）`交接关系的唯一权威证据清单（`source-index.json`）。
_Avoid_: 资料目录、引用清单、核查底稿、数据表

**指标定义（Metric Contract）**:
关于一项定量指标的定义规范，涵盖计算公式、分子分母口径、单位尺度、允许用途与推断边界；它只定义口径与边界，与具体算出的数值结果严格分离。
_Avoid_: 指标结果值、结果绑定、口径备注

**计算轨迹（computation_trace）**:
将定量计算结果绑定到具体输入快照、转换版本与执行逻辑的可复现溯源记录，确保报告中的数值源自确定性计算而非人工抄写；与表征材料证据血统与可引用上限的`来源等级（Provenance）`严格分离。
_Avoid_: `provenance`、人工口径说明、一次性草稿记录

**候选视图（planned_views）**:
正式计算前围绕核心业务关系规划的最小分析视图集合，逐一明确拟检验的变量关系、取舍状态与预期回答的问题，保障分析「关系先行」且保留视图完整闭环呈现。
_Avoid_: 事后补图清单、图表美化列表、孤立单指标堆砌

**探索性降级（exploratory）**:
当定量分析涉及文本打标、便利样本或弱识别设计且未通过完整复核或对照门槛时，对相关判断标注的受限证据状态；处于该状态的判断仅作假设线索，待进一步验证后再决定行动。
_Avoid_: 正式结论、高置信度判断、直接行动建议

**看图核对数据**:
图表渲染完成后的一次有目标目检动作，逐点核对图形长度、斜率、面积、坐标轴尺度、标签排布与标题主张及底层计算结果一致，排查裁切、重叠、轴压扁与视觉误导。
_Avoid_: 纯排版美化检查、无数据对照看图、多轮无目标复查

**事实与判断分离（Fact vs. Judgment Separation）**:
将可复算的客观观测结果（事实）与结合业务语境、反证、局限及`行动建议分级（action_status）`形成的策略推论（判断）显式区分的论证结构，每条判断须明确锚定上游事实与结果证据。
_Avoid_: 结论与数据混写、无据观点

**行动建议分级（action_status）**:
根据证据强度与识别边界对每条决策判断赋予的四级行动资格：`direct`（可直接行动）、`test-first`（先小步验证）、`data-needed`（补数后再定）与 `no-action`（维持观察或不建议动作）。
_Avoid_: 统一落地建议、空泛行动项

**行级抽样复核（Row-Level Sampling Audit）**:
在定量箱内执行轻量封闭文本打标时，针对具体观测行开展的多轮独立抽样检查与纠偏记录，用以衡量规则打标误差并判定相关结论是否须标记为`探索性降级（exploratory）`。
_Avoid_: 凭感觉抽看、只写总体准确率估算

**单源编译（Single-source render）**:
由单一结构化报告规格（`report-spec.json`）一次编译生成内容 100% 一致的 Markdown 与单文件离线 HTML 报告的交付方式。
_Avoid_: 手工双写报告、直接热修 HTML

**可继承的分析结果（verified_analysis）**:
经`门禁（Gate）`校验通过后登记回`来源台账（Source Index）`（`source-index/3.0.0`）的结构化定量结果与证据集合，签发血统等级 `verified_derived`（若上游混入 `unverified_summary` 则按最差兜底降级为 `unverified_summary`，绝不混源洗白，严禁包含 `unread`/`excluded` 上游），显式绑定可读上游 `source_id` 并跨多层递归继承全部未读盲区，供下游提案与逐页核查直接承接。
_Avoid_: 无原件摘要（`unverified_summary`）、旧枚举 `primary`/`secondary`/`press`/`summary`、孤立中间稿

**门禁（Gate）**:
在方案设计、渲染前与交付前执行的确定性阻断检查，全部通过后才放行进入下一步或交付。
_Avoid_: 守卫、建议检查、软警告

**网页批注（Artifact Annotation）**:
交付后按需通过外部网页批注能力附着于静态 HTML 报告的直接批注；收到修改意见后须回写结构化报告源（或上游分析规格）并重新执行`单源编译（Single-source render）`。
_Avoid_: 专用审阅面、工作台批注
