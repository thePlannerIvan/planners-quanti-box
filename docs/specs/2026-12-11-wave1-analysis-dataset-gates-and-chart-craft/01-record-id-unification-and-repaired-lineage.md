# 01: `normalize` 主键统一（`record_id`）、`分析底表` 兼容导入与 `repaired_from` 修复溯源

**What to build:** 在定量清洗与跨箱接力深模块中统一以跨箱 `record_id` 作为规范行级主键（导入上游 `analysis-dataset.jsonl` 或存量 `coded-corpus.jsonl` 时原样继承 `record_id`，原始表无 `record_id` 时确定性生成并仅保留 `row_id` 作为兼容镜像过渡），并对称支持可选的 `repaired_from` 脏数据修复血统登记与终检核验（保持未改动原件在 `origin` 为 `source` + SHA-256，绝不标 `excluded`，校验脚本哈希与 `repair-log.md`）。

**Blocked by:** None (can start immediately)

**Status:** done

- [x] `normalize` 默认赋予规范 `record_id` 主键并在 `dataset-manifest.json` 登记；通过 `--from-quali-analysis` 导入上游目录时优先读取 `analysis-dataset.jsonl` 并透明兼容存量 `coded-corpus.jsonl`，原样保留上游 `record_id` 且不破坏 `row_id` 既有兼容消费者
- [x] `normalize --inputs-config` 支持可选 `repaired_from: { path, script, log, summary }`，将未改动脏原件锁定在 `origin`（`provenance: "source"` + 原件 SHA-256）并在 `audit_layer` 记录修复脚本与 `repair-log.md` 哈希，不新增第四级 `来源等级（Provenance）`
- [x] `check` 强制校验 `repaired_from` 完整性：缺失原件、缺失修复脚本或日志、哈希漂移，或误将脏原件标为 `excluded`/`unread` 时均阻断报错
- [x] 在现有入库、跨箱混研与加固黑盒回归测试中补齐正反例测试并全部通过
