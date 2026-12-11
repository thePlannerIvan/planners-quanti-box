# 02: 定量门禁精准校准（`judgment_title_consistency` 短题放行 + `2K/4K/3D` 规格白名单）

**What to build:** 校准定量门禁中两处伤版面与误报的机械检查：在 `judgment_title_consistency` 中保留严格的 `judgment_id`、`action_status` 与数值/方向锚定，放行首屏、结论条与分节标题使用精炼杂志短题（建议 ≤22 字）而不再强迫逐字复写冗长条件句；在 `unbound_prose_number` 扫描器中为 `2K`、`4K`、`8K`、`3D`、`5G` 类受控非度量产品规格词建立精确白名单，同时保持所有独立统计数值 100% 绑定校验。

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `check --stage preflight|final` 允许首屏结论、执行摘要与分节标题使用精炼短题（如 ≤22 字），只要显式绑定合法 `judgment_id` 且与对应判断卡的 `action_status`、方向和已绑定指标不矛盾即放行
- [x] 悬空 `judgment_id`、缺失 `judgment_id` 锚定或与判断卡方向/状态冲突的标题依然被 `judgment_title_consistency` 严格阻断
- [x] `unbound_prose_number` 放行词边界受控的产品技术规格 token（如 `Speed 2K`、`4K`、`8K`、`3D`、`5G`），同时对任意未绑定独立统计数字、百分比与分数保持 100% 严格拦截
- [x] 在现有门禁与性质测试套件中补齐正反例回归测试并全绿通过
