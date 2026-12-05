# 小牌本 · 打牌记账

简约扁平化的打牌记账微信小程序。产品只做一件事：把打牌过程中的分数收付记清楚，打完统一结算。

- 前端：微信小程序原生（WXML / WXSS / JS），自定义导航、浅色 / 深色 / 跟随系统
- 后端：微信云开发（单网关云函数 `app-api` + 每分钟定时任务 `job-timer` + 云数据库）
- 依据文档（保留在本地 `docs/`，不随公开仓库发布）：PRD V2.5（业务唯一源）、开发文档 V1.6（实现契约）、UI 设计方案 V6.4（视觉基线）

## 1. 已实现范围

| 维度 | 内容 |
| --- | --- |
| 页面 | 12 个路由页：启动 / 用户须知 / 首页 / 房间 / 我的 / 修改资料 / 加入过的房间 / 统计日历 / 当日列表 / 历史详情与只读报表 / 系统设置 / 关于 |
| 组件 | 13 个：`nav-bar` `sheet` `dialog` `room-card` `player-list` `record-list` `record-item` `batch-panel` `amount-input` `calendar` `empty-state` `poster-canvas` `privacy-popup`（微信隐私授权弹窗外壳，无 props/events，由页面 `selectComponent('#privacy-popup').open(resolve)` 驱动） |
| 云函数 action | 36 个标准 action：会话 4、房间 10、记账 8、对账 3、撤回 3、结算 3、统计 2、历史 3；另加 1 个可选 `room.qrcode`（小程序码，失败自动回退房号卡） |
| 定时任务 | J-1~J-19（含 J-9 续期超时、J-11 快照分块清理、J-18 空房兜底、J-19 结算定稿兜底）：批次超时、应用续跑、撤回超时、解散超时/掉线、结算 24h/72h、24h 到期发起续期、到期后 1h 宽限强解（`force_expired`）、快照清理、日志清理、tombstone、快照续跑、撤回续跑、任务锁清理、不变量巡检、空房补关闭、结算定稿兜底（`settlements` 已全票却未定稿 → 补跑 `completeSettlement`） |
| 核心算法 | 整数分金额换算、确定性贪心配平、两阶段应用（批次/撤回）、结算三段式落库、净分守恒断言、最近计分单元判定 |
| 合规 | 三句声明原句、11 章用户须知、逐句展开、强制同意与版本化、海报固定浅色、全站只写「元」 |
| 头像快捷记账 | 点其他玩家头像锁定对象直接记账（默认我支出 / 可切我收取、隐藏不指定、金额自动聚焦）；自己的头像进「我的」，已离场/只读态 Toast 拦截 |
| 撤回影响范围可视化 | 撤回弹窗三段式（对象 / 共 N 笔·合计 X 分·影响 M 人 / 同意进度），发起弹窗与成功 Toast 同源；记录区批次组头第二行 `HH:mm · 状态` 之后追加撤回影响行「撤回待确认 · 影响 N 人 · 合计 X 分 · HH:mm」、行内「我 ±N」；整批撤回后该批**默认整组不渲染**（设置勾选「已撤回」时正常出现，见开发文档 §7.4.4）；行状态优先级「撤回待确认 > 账平」 |
| 设置页两个开关 | 「待办震动提醒」（默认开：5 类待你处理模态首次弹出时轻震一次）、「默认展开来源去向」（默认关＝旧行为）；均入 `KEEP_ON_CLEAR`，清缓存保留 |

## 2. 目录结构

```
scorekeep/
├─ docs/                        # 本地文档（不随公开仓库发布）
├─ SETUP.md                     # 云开发部署清单（公开）
├─ miniprogram/                 # 小程序主体（开发者工具 miniprogramRoot）
│  ├─ app.js / app.json / app.wxss / config.js
│  ├─ pages/                    # 12 个页面
│  ├─ components/               # 13 个组件（含 privacy-popup 隐私授权弹窗外壳）
│  ├─ services/                 # api / watch / room-store / session / theme / presence / privacy
│  ├─ utils/                    # notice / toast / format / confirm / haptics / settings / storage / uuid
│  ├─ styles/                   # tokens / theme-dark / common
│  └─ core/                     # ⚠ 由 scripts/sync-core.js 生成，勿手改
├─ cloudfunctions/
│  ├─ app-api/                  # 单网关云函数（index.js + actions/* + lib/* + core/*）
│  └─ job-timer/                # 定时任务（index.js + tasks/* + lib/* + core/*）
├─ packages/
│  ├─ core/src/                 # 双端共享纯逻辑（唯一源）
│  └─ cloud-lib/                # 云函数共享库（唯一源）
├─ scripts/                     # sync-core / check-core / check-syntax
├─ test/                        # 单元测试（core）+ 集成测试（内存数据库）
├─ project.config.json          # 开发者工具项目配置（miniprogramRoot / cloudfunctionRoot）
└─ README.md
```

## 3. 本地运行

### 3.1 小程序

1. 用微信开发者工具导入本目录（`project.config.json` 已配置 `miniprogramRoot` 与 `cloudfunctionRoot`）。
2. 把 `project.config.json` 的 `appid` 换成自己的小程序 AppID（仓库中的值来自开发者工具，仅作示例）。
3. 开通云开发，创建环境，把环境 ID 填到 `miniprogram/config.js` 的 `ENV_ID`（或按环境分别填 `ENV_MAP`）。
4. 按 `SETUP.md` 建集合、索引与安全规则，上传并部署 `app-api`、`job-timer` 两个云函数（云端安装依赖）。
5. 编译运行；首次进入会先走静默登录 → 用户须知 → 首页。

> 没有真实云环境时，前端可以正常编译，但所有接口会失败；建议先跑通测试与静态检查。

### 3.2 脚本

```bash
npm run sync:core        # 同步 packages/core 与 cloud-lib 到小程序/云函数
npm run check:core       # 校验双端副本与源一致
npm run check:syntax     # JS/JSON/WXML/WXSS 语法 + 页面/组件路径检查（零依赖）
npm test                 # 213 个测试：core 单测 + 云函数集成测试 + 安全/事件回归 + 小程序静态冒烟
npm run check            # 以上全部
```

依赖只有 Node ≥ 18；测试使用 Node 内置 `node:test`，由 `scripts/run-tests.js` 在单进程内加载，无需安装依赖，也不需要额外的 Node 参数。

## 4. 与文档的对应关系

| 文档 | 落地位置 |
| --- | --- |
| PRD 2.3 不变量 | `packages/core/src/score.js`（Σ=0）、`matching.js`（账平才匹配）、`test/integration/*` 逐条验证 |
| PRD 4.6 三种记账 | `actions/record.js` + `pages/room` 记账 sheet |
| PRD 4.7 对账批次 | `packages/core/src/matching.js`、`cloud-lib/reconcile.js`、`actions/batch.js`、`components/batch-panel` |
| PRD 4.8 撤回 | `packages/core/src/revoke.js`、`actions/revoke.js`、`cloud-lib/apply.js` |
| PRD 4.9 结算 | `actions/settle.js`、`cloud-lib/snapshot.js`（三段式） |
| PRD 4.11 生命周期/解散 | `actions/room.js`、`cloud-lib/lifecycle.js`、`job-timer/tasks/lifecycle.js` |
| PRD 14.6 头像快捷记账 | `components/player-list` 的 `playerTap` + `pages/room` 的 `onPlayerTap` / `recordQuick`，服务端复用 `record.pay` / `record.chargeCreate` |
| PRD 4.13 统计/历史/海报 | `actions/stats.js`、`actions/history.js`、`pages/stats`、`pages/history`、`poster-canvas` |
| 开发文档 3 数据模型 | `cloud-lib/*`、`SETUP.md` 的集合与索引清单 |
| 开发文档 5 算法 | `cloud-lib/reconcile.js`、`apply.js`、`snapshot.js`、`packages/core/*` |
| 开发文档 6 实时同步 | `services/watch.js`（4 路 watch）、`services/room-store.js`（快照 + 增量 + 轮询降级） |
| 开发文档 7 UI 基线 | `styles/tokens.wxss`、`theme-dark.wxss`、`components/*`、`pages/*` |
| UI 方案 V6.4 | 12 路由页、内联对账卡片、付款方不可关闭模态、结算结果视图、海报版式 |

## 5. 关键设计说明

- **唯一事实源**：`records` 是记账事实，`room_members.netScore` 是物化缓存；所有改净分的路径都在事务内并做守恒断言。
- **两阶段应用**：对账与撤回先落结果与游标（阶段 1），再按 ≤10 条切片幂等推进（阶段 2），由 `job-timer` 续跑，避免 50 人批次超出事务上限。
- **结算三段式**：加锁 → 写历史快照与每日汇总 → 定稿，任一段失败可重放。
- **快照分块落库（CR-12）**：`history_snapshots` 只存摘要与计数（`schemaVersion=2`、`recordsCount`/`batchCount`/`chunkCount`），逐笔明细按记录 200 条/块、批次 20 条/块写入 `history_chunks`（`_id = settlementId + r|b + 3 位序号`，幂等键 `settlementId + chunkIndex`）；**先写块、后写摘要**（摘要是读端提交点），J-15 重跑幂等并清理高序号残留块；读端拼回并校验连续性，缺块降级为摘要、不抛 500；v1 旧内联格式仍可读，`history.detail` 响应键不变。
- **房间状态只存 5 个真状态**：`对账中 / 解散冷却中 / 已解散` 等标签由 `core/label.js` 派生，避免双写冲突。
- **房间生命周期（24h + 1h 宽限）**：房间默认 24h 有效；每次续期通过都**从续期时刻重新计时 24h**（可反复续期，`expiresAt = 续期时刻 + 24h`、`renewState` 复位 `none`）；到期后进入 **1h 宽限**（`hardExpiresAt = expiresAt + 1h`），宽限结束仍未通过续期 → `closed(force_expired)` 清空实时数据。到期时无人在线**不立即解散**（宽限期内有人上线仍可发起续期）。已离场成员再次进入进行中房间时自动重新加入（客户端 `maybeRejoin`，失败按 `ERR_ROOM_LOCKED` 保持只读 / `ERR_ROOM_NOT_FOUND` 回首页）。
- **客户端只读**：所有写入走云函数，数据权限收紧到「成员可读 4 个集合、其余禁止」。
- **空房判定不依赖事务内 where（J-18）**：微信云开发事务只支持单记录操作、**不支持 `where` 批量查询**（官方限制），因此 `closeRoom` 的 `requireEmpty` = 事务外 active 成员预检 + 事务内 `activeCount` 复核；`activeCount` 向下漂移的极端场景由 J-14 `[STATE_DRIFT]` 告警兜底，J-18 不承诺覆盖漂移。
- **「撤回待确认」是派生展示态**：不写记录状态，只由 `rooms.pending.revoke.targetIds` 命中，避免批量回写。
- **撤回确认对象 = 净分变动者**：`packages/core/src/revoke.js` 的 `affectedPlayers`（回退量 `delta≠0`）是唯一口径，`requiredOpenids` 由其派生；零影响玩家（申报无输赢 / 本批无记录）既不需要确认，离场也不阻塞撤回入口。与 PRD 4.8.3「付款方+收款方 / 所有净分受影响（有金额）的参与者」等价。生效记录非空时断言 `Σdelta=0` 且 `Σ|delta|>0`，不满足抛 `ERR_STATE_DRIFT`（`reason` = `revoke_unit_zero_impact` / `revoke_unit_not_conserved` / `revoke_unit_in_batch`）；豁免仅限「单条不指定收付且记录无 `batchId`」的自报单元。
- **撤回金额口径 = `max(Σ正回退量, Σ|负回退量|)`**：账平批次与指定收付两者相等（= 批次 `creditTotal`），单笔自报取单侧，避免 credit 自报恒为 0；`pending.revoke.unitAmount`、`revoke.request` 响应体、发起弹窗、成功 Toast、对方弹窗五处同口径。
- **记录行三类统一（R1/R2）**：指定收付 / 不指定收付 / 批次组头共用一套结构 —— 标题行（`titlePrefix` + 金额 + 标签）+ 第二行 `metaText`（`HH:mm · 已生效`），标题 26rpx/行高 1.4、第二行 21rpx；指定收付无「对账」标签，不指定收付带「对账」+ 批次态（账平/待对账/撤回待确认）。
- **批次组头人称规则**：我在该批净变化 ≠ 0 → 「我 支付/收到 X 分」；我在该批无记录/净变化 0 且发起者不是我 → 显示**该批发起者昵称**；我无变化且发起者是我 → 「我 无变化」（不带金额）。净变化优先 `batches.matchings`、回退 `entries`（`label.batchPersonMeta`）。
- **批次默认收起、撤回操作在展开区**：进入页面批次不展开，点组头切换；「撤回本批」在批次展开区底部（仅最近计分单元可撤），单笔「撤回 / 处理 / 取消」在行展开区；收起态右侧只有 ▸/▾ 箭头，不记忆展开状态。
- **整批已撤回不渲染**：整批撤回后该批整组不再输出（不再有「仅组头壳」与「记录已按设置隐藏」提示）；单笔已撤回仍按设置显示/隐藏，划线只作用于标题与金额。
- **字号令牌**：`styles/tokens.wxss` 的 11 个 `--fs-*`（68~21rpx）只挂 `page` 选择器（不随主题变化）；设置页已零硬编码字号，全部 `var(--fs-*)`，行样式统一为 `.menu-row`（行高 108rpx、箭头贴右）。

## 6. 待真机 / 真实环境验证

以下事项依赖真实云环境或真机，代码已按契约实现并提供降级路径，但本仓库未执行实测：

1. **数据库安全规则**：4 个 watch 集合的 `get()` 跨文档规则需在控制台按当前语法验证；不通过时把 `miniprogram/config.js` 的 `SYNC_MODE` 改为 `'poll'`（5 秒轮询，业务代码不变）。
2. **小程序码**：邀请弹窗优先调用 `room.qrcode`（`cloud.openapi.wxacode.getUnlimited`）生成并缓存到云存储；未发布 / 无 openapi 权限（如游客 AppID）时自动回退为「房号 + 复制 + 分享卡片」。普通二维码无法直接打开小程序，故不做客户端二维码生成。
3. **昵称内容安全**：优先调用 `security.msgSecCheck`，未开通时降级为本地词表 + 字符集校验。
4. **海报 canvas 2d**：需 iOS / Android 真机验证 DPR、导出与相册授权；组件内已按 §7.9 版式硬编码浅色。
5. **定时触发器**：`job-timer/config.json` 为每分钟触发；需在云开发控制台确认触发器已生效。
6. **大房间性能**：50 人批次、>100 条记录、>2000 条记录的分页与快照策略已按文档实现，未做压测。
7. **`history_chunks` 集合与索引**：云开发不会自动建集合，须在控制台新建 `history_chunks` 并建 `(settlementId, kind, chunkIndex)` 与 `(expireAt)` 索引；单文档约 1MB 字节上限（分块按条数固定，未按字节实测）待真实环境验证。
8. **待办震动强度**：「待办震动提醒」用 `wx.vibrateShort({type:'light'})`，实际体感与是否被系统「触感反馈」关闭需 iOS/Android 真机确认；关闭开关后应完全静默。
9. **设置页字号与行样式**：`--fs-*` 令牌在设置页的观感（分组标题/菜单标签/箭头位置、深浅色切换）需真机走查；「同卡片箭头两种位置」已由统一 `.menu-row` 修复，待逐页比对截图。
10. **批次组头与展开态**：批次组头人称标题（我 / 发起者昵称 / 无变化）与第二行「HH:mm · 已生效」在长昵称、深色主题下的换行与截断；批次默认收起 / 点组头展开的交互；四按钮房号卡（复制 / 二维码 / 分享 │ 退出）在 375 宽下的挤压需真机确认。
11. **深色主题下 `--fs-*` 生效**：令牌挂 `page`，深色块不重复定义；需在深色/跟随系统切换后确认字号不丢失、无回退到默认字号的文本。

## 7. 与文档的已知差异

1. `poster-canvas` 的入参为 `payload`（开发文档 §7.10 已按实际组件接口同步），其余组件 props 以 §7.10 为准。
2. 新增可选 action `room.qrcode`（小程序码）：实际注册 **37**（36 标准 + 1 可选 `room.qrcode`），36 个标准 action 的契约未改动，失败时前端回退房号卡。
3. 分享报表（`history.share`）未单独做 30 次/分钟限流；网关对读接口不做限流，写接口仍按 120/60/10 次每分钟执行。
4. 单房记录数 5000 为软上限；分块快照已实现（见 §5），超出后的提示文案仍未接入（不做硬拦）。
5. 分享 token 依赖 `SHARE_SECRET`（至少 16 字符）；未配置时不下发 token，结算结果页自动回退为房间邀请卡片。

## 8. 明确不做

- 任何支付、充值、提现、转账、代扣能力；全站不出现 ¥ / $
- 牌局、玩法、算分规则、撮合、抽成
- 修改计分（等价「撤回最近一笔 + 重新提交」）
- 历史列表深链（仅结算结果 token 报表）
- 深色海报、跨设备同步 / 备份

## 9. 数据与隐私

仅使用微信 OpenID 识别用户，保存用户主动填写的头像与昵称；不收集通讯录、位置、手机号。逐笔明细保留 7 天、每日汇总长期保留、房间解散后实时数据清空且历史快照保留 7 天。海报与分享会把结果带出小程序，分享报表已脱敏（无 openid、无逐笔、无头像），7 天失效。
