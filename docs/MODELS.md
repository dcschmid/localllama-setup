# Models

One production model since 2026-12-08: **Qwen4 Unbound – Research & Creative Writing**
(Qwen4-35B-A3B-Unbound, Q4_K_M, two GGUF shards), pinned by revision and SHA-256 in
`packages/models.tsv`. Details, measurements and rollback: `docs/QWEN4-UNBOUND.md`. Downloads only happen with
`--download-models`, resume via `.partial`, verify before rename, and never replace a valid local file.
No automatic upgrade to newer revisions.

| Display | Role | HF repo / revision | Files | Quant | Ctx | Tools |
|---|---|---|---|---|---|---|
| Qwen4 Unbound – Research & Creative Writing | everything: chat, research, planning, writing, audit, coding aliases | nokeepai/Qwen4-35B-A3B-Unbound-GGUF @ 9d7d7a9d (v1.3) | Qwen4-35B-A3B-Unbound-v1.3-Q4_K_M-00001-of-00002.gguf (23.2 GB) + -00002-of-00002.gguf (14.1 GB, PLE/Engram table) | Q4_K_M (PLE Q5_0) | 262,144 | yes |

Licence: apache-2.0 plus an attribution term in the model's NOTICE (`docs/licenses/Qwen4-35B-A3B-Unbound.NOTICE`,
`docs/MODEL-LICENSES.md`). The publisher states that the model follows harmful instructions.

The router has one preset, `qwen4-unbound`, at the fixed 262144 window (`fit off`, KV q8_0, MoE experts in RAM, the PLE
table read lazily). `research-code`, `research`, `deep-research`, `story`, `creative-writing`, `human-writing`,
`human-rewrite`, `human-audit` and the former coding names are **aliases** of it, so a role change never reloads anything.
No productive profile below 256K exists or may be added.

Retired (files stay on disk, not registered, not loadable by name): HauhauCS, Gemory, Vain, Vesper, Orion and the coding
candidates. Inventory: `packages/models-retired.tsv`, `packages/models-retired-coding.tsv`; the previous router presets are
`config/rollback/models.ini.gemma4.in`. Delete them only after `docs/MODEL-CLEANUP-MANIFEST.md` allows it.

Updating a model is deliberate: change the rows in `packages/models.tsv` (repo, revision, size, sha256, path), run
`./setup.sh`, which downloads with the gate and reloads the router.

