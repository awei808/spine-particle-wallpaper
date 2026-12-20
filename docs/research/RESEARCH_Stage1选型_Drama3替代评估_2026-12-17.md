# 调研：Drama-3 是否为 IndexTTS 2.5 前端演播的最佳选择（Stage 1 选型）

> 日期：2026-12-17
> 前置文档：`docs/research/RESEARCH_IndexTTS2.5_Drama3接入评估_2026-12-17.md`、`docs/research/RESEARCH_TTS合成通道接入_2026-10-20.md`
> 背景：网盘中 `soultide_57_loras_voices_guide.zip`（1.6G，2026-11-30 22:06）为 57 套 LoRA + 参考干声 + 指南；UP 工作流为 `Stage1 演播模型 → Stage2 IndexTTS 2.5 S2Mel-VC（CAM++ 锁音色）`。用户判断显存/内存主要花在 Drama-3 上，要求核查是否有更好的 Stage 1；运行时本地/云端服务确认可做，但**另开分支、不合 main、只发布接口、权重由用户自取**。
> 信息口径：2026-12-17 联网核对官方模型卡/技术报告/第三方榜单；未本地实测任何模型。

---

## 0. 结论

1. **Drama-3 不是本引擎场景的最优解，是"质量上限最高但严重过剩"的选项。** 它 35B MoE（3B 激活）的容量主要花在多角色合演（单次最多 16 人）、长剧本续写与编辑、83 语种上；本工作流每次只合成**单角色单句**，音色还由 Stage 2 锁定，Drama-3 的大头能力用不上，却要付 14 GiB（量化+CPU 卸载，UP 口径）到 48 GB（官方 FP8）的显存代价。
2. **同门轻量替代：Fish Audio S2 Pro（4.6B）** —— 同一套标签语法与推理栈（fish-speech / audio.cpp / ggml-org GGUF），日语属 Tier 1，显存约 12 GB 峰值（Q8_0 GGUF 约 4.3GB + mmproj 2.05GB，可压到 8GB 级），是最小改动替换。代价：强情绪表演力弱于 Drama-3（官方口径），副语言公开子项 53.75%。
3. **表演力更优且显存更低的候选：Higgs TTS 3（Boson AI，~4.65B）** —— EmergentTTS-Eval 同基准下总体 53.65%、副语言 **68.57%**、情绪 53.75%，全面高于 S2 Pro（43.80/53.75/53.04）；原生标签含 `crying` / `laughter` / `whispering` / `cough` / `sigh` 等，日语在 WER<5 的 production 档；BF16 权重 9.32GB，推理约 10–12GB。代价：Boson 研究/非商用许可（创作者内容可署名商用，产品嵌入/托管需授权）。
4. **许可证最干净（Apache-2.0）+ 8GB 级：Qwen3-TTS 1.7B / VoxCPM2 2B / Fun-CosyVoice3 0.5B** —— 三者都支持日语、可本地跑，但副语言基本靠自然语言指令（无哭声/笑声专用标签，Qwen3-TTS 副语言子项 44.29% 低于 S2 Pro），属于"表演力降档换许可与显存"。
5. **若接受云端**：ElevenLabs v4（音频标签含 `[crying]`/`[whispers]`/`[laughs]`，第三方日语长文评测居首，约 $50–100/百万字符）或 Fish Drama-3/S2.1 Pro API（$15/百万字符促销价、标价 $50）——按壁纸触发频率，成本可忽略，且彻底免掉本地显存。
6. **不建议**：MOSS-TTS 1.5 主模型（无原生情绪标签，8.49B 显存反而更高）、Breeze TTS 2（无日语）、OmniVoice（权重 CC BY-NC，仅 0.6B 副语言持平）、Step-Audio-EditX（编辑模型，哭泣标签尚在计划表）。
7. **还有一个"零 Stage 1"基线必须测**：IndexTTS 2.5 自带 8 维情绪向量 / 情感参考音频 / `duration_factor`，若单跑 + LoRA 在目标台词上已够用，额外 6–12GB 显存的 Stage 1 可以直接不要。

---

## 1. Drama-3 的资源账本（为何"贵"）

| 项 | 数值 | 来源 |
|---|---|---|
| 参数 | **35B MoE / 3B 激活**（视频页写 30B-A3B 有误） | HF `fishaudio/drama-3`、arXiv:2610.18010 |
| 官方推理 | NVIDIA GPU **FP8 ≥48GB**（实测约 44–45GB）；不支持 CPU/MPS/ROCm | HF 模型卡 / fish-speech install 文档 |
| 社区量化 | audio.cpp GGUF Q4_K_S 22.9GiB（全 CUDA 峰值 ~27GB）；Q2_K 15.9GiB；RTX 5090 Laptop 24GB 用 CPU 专家卸载后峰值 10.5GB 但 RTF 1.44（慢于实时），常驻 RAM ~17.7GB | audio.cpp docs / 社区实测 |
| 32GB 卡全载 | W4A16 版峰值 30.7 GiB，需 headless | 社区 `drama-3-w4a16-32gb` |
| UP 口径 | `cache=128` 约 14.1 GiB（未注明量化档位），Stage 2 约 5 GiB，两段串行 | 视频 0:30 页 |
| 磁盘 | 15.9–24.6GB（GGUF）/ 41.5GB（原版） | 同上 |

结论：UP 能在 3090 24GB 上跑，靠的是**量化 + CPU 专家卸载 + 缩短上下文 + 两段串行卸载**，代价是内存（32GB 起）与速度。对本项目"离线批量生成台词"可以忍，但作为**用户自备的运行时本地服务**门槛过高。

---

## 2. 评估维度（本引擎场景特化）

Stage 2（S2Mel-VC）负责**音色锚定与 22.05kHz 重渲染**，Stage 1 只需交付：

| 维度 | 权重 | 说明 |
|---|---|---|
| 副语言/强情绪表演 | ★★★ | 哭声、憋笑、冷笑、哈欠、喘息、耳语——这是引入 Stage 1 的唯一理由 |
| 日语发音准确度 | ★★★ | 台词以日语为主；Stage 2 不修字，Stage 1 错字会原样保留 |
| 显存/内存 | ★★★ | 本地服务场景下要能和游戏共存，12GB 显存是舒适线，24GB 是上限 |
| 标签可控性/可复现 | ★★ | 行内标签优于纯自然语言指令；固定标签利于批量脚本化 |
| 许可 | ★★ | 用户已定：不发布权重、只发接口、权重用户自取 ⇒ 许可证只影响"用户是否合法使用/接口是否需注明" |
| 速度 | ★ | 离线批量生成，单句数秒即可接受 |
| 采样率/音质 | ★ | Stage 1 仅提供语义与韵律特征（W2V-BERT 16kHz 特征），24kHz 足够 |

---

## 3. 候选对照（本地可自备权重）

| 模型 | 参数 | 推理显存/内存 | 日语 | 情绪/副语言控制 | 许可 | 对 Stage 1 的适配判断 |
|---|---|---|---|---|---|---|
| **Fish Audio Drama-3** | 35B MoE (3B act) | FP8 ≥48GB；量化+卸载 14–27GB，RAM 18GB+ | ✅ 83 语种 | 方括号导演指令 + 作用域标签，最强副语言，AA 发音鲁棒性 93.2% 第一 | Community License（营收 <$50 万免费；做 TTS 服务需授权） | 质量天花板，显存/内存最重；多角色能力在本场景浪费 |
| **Fish Audio S2 Pro** | 4.6B（4B+400M 双 AR） | BF16 峰值约 11.8–12GB（建议 24GB 卡）；GGUF Q8_0 4.0–4.3GB + mmproj 2.05GB ≈ 8GB 级 | ✅ Tier 1（日/英/中为最高质量档） | 自由文本 `[tag]` 15000+，含 `[laughing] [whispering] [sigh] [panting] [clearing throat]` 等 | Fish Audio Research License（非商用；商用需授权） | **同门最小改动替换**：标签语法/推理栈与 Drama-3 一致，显存降至 1/4–1/2 |
| **Higgs TTS 3**（Boson AI，2026-06） | ~4.65B | BF16 权重 9.32GB，推理约 10–12GB；INT8 约 5.1GB；INT4 约 2.5GB | ✅ 日语在 WER<5 的 85 个 production 语种内 | `<\|emotion:...\|>` 21 情绪 + `<\|prosody:...\|>` 10 种（含 whispering/shouting）+ `<\|sfx:laughter/crying/cough/sigh\|>` 9 音效 | Boson 研究/非商用（数字化创作者内容可署名免费商用；产品嵌入/托管需商业授权） | **公开副语言子项最高**（68.57% vs S2 Pro 53.75%），情绪子项 53.75% 持平；显存友好 |
| Qwen3-TTS 1.7B（2026-01） | 1.7B（另有 0.6B） | 约 5.6–8GB（第三方实测峰值 8.13GB） | ✅ 10 语种含日语 | 自然语言指令控制情绪/风格；无哭声/笑声固定标签 | **Apache-2.0** | 许可最干净、部署最易；副语言公开子项 44.29%，弱于 S2 Pro |
| VoxCPM2（2026-04） | 2B | ~8GB 级 | ✅ 30 语种 | 文本指令控制风格/情绪；无音效标签 | **Apache-2.0** | 输出 48kHz，重韵律；副语言无公开优势 |
| Fun-CosyVoice3 0.5B | 0.5B | 约 4–8GB（第三方测得中位峰值 3.96GB） | ✅ 9 语种含日语 | instruct 控制情绪/语速/方言；副语言弱 | **Apache-2.0** | 最轻、最快；情绪靠指令，强表演不足 |
| MOSS-TTS 1.5 | 8.49B（Local 4.55B） | BF16 ~20GB（Local ~10GB） | ✅ 31 语种 | 主模型仅 `[pause]`，无原生情绪标签；Voice Acting 社区版另有 40 情绪 | Apache-2.0 | 情绪子项强（60.54%）但副语言一般、体量大 |
| Step-Audio-EditX | 3B | 约 12GB | ✅ | 30+ 情绪/风格 + 10+ 副语言（呼吸/笑/叹/清嗓…）；**Crying 截至 2026-01 仍在计划表** | Apache-2.0 | 定位是"对已有台词改情绪/插副语言"的编辑模型，不是新台词 TTS |
| OmniVoice | 0.6B | 2–3GB | ✅ | `[laughter]/[sigh]/[breath]` | 代码 Apache-2.0 / **权重 CC BY-NC** | 最轻，副语言 52.68% 与 S2 Pro 持平；无哭泣标签 |
| Breeze TTS 2 | 3.48B | 7.7–14.4GB | ❌ 仅中英 | `(laugh)/(cough)/(sigh)` | 权重非商用 | 日语不支持，直接出局 |

### 云端 API（给运行时服务分支的"云端档"）

| 服务 | 日语 | 标签/情绪 | 价格（官方页/榜单口径） | 备注 |
|---|---|---|---|---|
| ElevenLabs Eleven v4 / v3 | ✅（Hume 第三方日语长文评测 v4 居首） | 音频标签 `[crying] [whispers] [laughs] [sighs] [clears throat]`，v4 Turbo 亦支持 | 约 $50–100/百万字符；免费额度约 1 万字符/月 | 表演力与日语口碑最好；闭源 |
| Fish Audio Drama-3 / S2.1 Pro API | ✅ | 同本地标签体系 | Drama-3 $15/百万字符（促销，标价 $50） | 与本地 S2 Pro 可共用一套提示词；无需显存 |
| MiniMax Speech 2.6 / 2.8 | ✅ | 行内语气词 `(laughs)/(coughs)/(sighs)`；2.8 无 whisper、未列 crying | HD $100 / Turbo $60 每百万字符 | 中文强；风格参数档位多 |

> 价格与榜单为 2026-12-17 查询口径，采购前以官网为准。Higgs/Breeze/S2 Pro 等"厂商自报或第三方单次评测"的数字只能当排序参考，最终以自己台本盲听为准。

---

## 4. 分档推荐

| 场景 | 推荐 | 理由 |
|---|---|---|
| **离线批量生成（当前主力用途）** | ① 先测"零 Stage 1"基线 → ② **Higgs TTS 3**（表演优先）或 **S2 Pro**（同门省事）→ ③ Drama-3 仅作 A/B 上限参照 | Higgs 副语言公开第一、~12GB；S2 Pro 与 UP 管线标签/框架同源、~12GB（GGUF 8GB 级）；Drama-3 没有必要常驻 |
| **运行时本地服务**（分支功能） | 默认对接 **S2 Pro / Higgs TTS 3** 的 OpenAI 兼容 `/v1/audio/speech`；Qwen3-TTS 兜底 | 用户自备权重与 12GB 级显卡即可；不改提示词语法 |
| **运行时云端服务** | ElevenLabs v4 或 Fish Audio API | 零显存门槛；按壁纸低频触发，成本可接受 |
| 许可最保守 | Qwen3-TTS 1.7B 或 VoxCPM2（Apache-2.0） | 可商用、可再分发接口；表演降一档 |

**提示词/接口层建议**：在引擎侧定义抽象"演播指令"（emotion / paralinguistic tag / intensity），由各后端适配成 S2 的 `[tag]`、Higgs 的 `<|category:value|>`、ElevenLabs 的 `[tag]` —— 避免把某一家标签语法写死进台词数据（`events.jsonc` 保持纯台词 + 可选 `emotion` 元字段）。

---

## 5. 选型实测方案（落地前必做，1 天足够）

- **台本**：从 `events.jsonc` 挑 10–20 条含强情绪的日文台词 + 3–5 条新增测试句（哭腔、冷笑、耳语、哈欠、喘息）。
- **对照组**（同一 Stage 2 转换与同一参考干声下）：
  A. IndexTTS 2.5 + 角色 LoRA 直出（无 Stage 1）
  B. S2 Pro → Stage 2
  C. Higgs TTS 3 → Stage 2
  D. Drama-3 → Stage 2（上限参照）
- **指标**：① 日文发音错误数（ASR 回听 + 人工）；② 副语言是否保留到 Stage 2 输出（盲听）；③ 显存峰值、单句耗时、内存；④ 与游戏原 CV 的 A/B 盲听偏好。
- **通过线**：C 或 B 在副语言保留与字准上 ≥ D 的 90% 且显存 ≤ 16GB，即可用其替换 Drama-3 作为默认后端。

---

## 6. 运行时本地/云端服务分支（设计约束，暂不动手）

- **分支**：从 `main` 切 `feat/runtime-tts-service`（或按仓库习惯命名），**永不合并回 main**；文档标明实验性。
- **分发边界**：仓库只含客户端接口/配置/适配层，**不含任何权重、不写死下载源**；配置项由用户自填端点（`http://127.0.0.1:8000/v1/audio/speech` 等）与模型名。
- **引擎侧改动点**（沿用 2026-10-20 调研 §6 的 8 个坑）：`voicePlayer` 绝对 URL/Blob 通道、异步就绪与 `suspended` 总闸、`generation` 防串台、字幕跟随音频真实时长、失败静默回退到本地预合成 ogg。
- **后端兼容**：OpenAI `/v1/audio/speech` 是 S2 Pro（SGLang-Omni）、Higgs TTS 3（SGLang-Omni / vLLM-Omni）、Qwen3-TTS、vLLM/VoxCPM 系共同形态，优先只实现这一种协议 + 一层薄适配。
- **待确认**：UP 网盘 zip 内的 `guide` 是否把 Stage 2（S2Mel-VC）封装成"喂任意 wav 即可"的独立脚本——这决定替换 Stage 1 是否零改造；需用户提供 zip 或其中 `guide` 文件后核对。

---

## 7. 一句话总结

**Drama-3 是"上限最高"而不是"最佳"**：单角色、单句、音色后锁的本项目里，Higgs TTS 3（副语言公开分最高、~12GB）和同门 S2 Pro（标签与栈同源、~12GB / GGUF 8GB 级）是更合适的默认 Stage 1，Apache-2.0 的 Qwen3-TTS 1.7B 作许可兜底；云端档用 ElevenLabs v4 或 Fish API。运行时服务另开分支只发接口，不随仓库分发权重。

---

*核验来源：HF `fishaudio/drama-3` / `fishaudio/s2-pro` / `bosonai/higgs-tts-3-4b` / `FunAudioLLM/Fun-CosyVoice3-0.5B-2512` 模型卡；fish-speech install/inference 文档；audio.cpp `fish_drama3.md`；Boson AI EmergentTTS-Eval 对照表；Hume Voice Replication Leaderboard；Open TTS Leaderboard（2026-09-09）；Step-Audio-EditX、MOSS-TTS、VoxCPM2、Qwen3-TTS、OmniVoice、Breeze TTS 2 公开报道与榜单；ElevenLabs 音频标签帮助页。*
