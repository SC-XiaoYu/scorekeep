# 部署说明（公开仓库版）

> 产品/技术文档保留在本地 `docs/`，不随公开仓库发布；本文件提供部署所需的最小清单。

## 1. 云开发环境

在 `miniprogram/config.js` 填写环境 ID（或按 `ENV_MAP` 区分 develop / trial / release）：

```js
const ENV_ID = 'xiaopaiben-dev-xxxx';
const ENV_MAP = {
  develop: 'xiaopaiben-dev-xxxx',
  trial: 'xiaopaiben-test-xxxx',
  release: 'xiaopaiben-prod-xxxx'
};
```

`app.js` 会按 `envVersion` 自动选择；`ENV_ID` 留空时使用默认环境。

## 2. 集合（15 个）

| 集合 | 说明 |
| --- | --- |
| `users` | 用户资料、须知同意状态（`_id = openid`） |
| `rooms` | 房间主体、状态、`pending` 摘要、生命周期 |
| `room_members` | 成员、净分缓存、离场标记（`_id = roomId_openid`） |
| `room_presence` | 在线心跳（`_id = roomId_openid`） |
| `room_codes` | 6 位房号分配（`_id = 房号`） |
| `records` | 逐笔记账（唯一事实源） |
| `batches` | 对账批次、配平结果、两阶段游标 |
| `revoke_requests` | 撤回请求与确认进度 |
| `settlements` | 结算请求与结果快照 |
| `dissolves` | 解散投票 |
| `history_snapshots` | 结算逐笔快照（7 天） |
| `history_chunks` | 结算快照分块：`roomId`/`settlementId`/`chunkIndex`/`kind`/`items`/`itemCount`/`expireAt`/`createdAt`（记录 200 条/块、批次 20 条/块，7 天） |
| `daily_summaries` | 每日汇总（长期） |
| `op_logs` | 幂等 + 限流 + 审计（7 天） |
| `jobs` | 定时任务瞬时锁 |

> 云数据库不会自动建集合，必须先在控制台创建。

## 3. 索引

> 本表为索引基线**唯一源**（共 37 条）；`docs/小牌本-部署说明.md` 第七章前的索引说明与 `docs/小牌本-索引变更记录.md` 均以本表为准。

| 集合 | 索引字段 | 唯一 |
| --- | --- | --- |
| `rooms` | `code` + `isDeleted` | 否 |
| `rooms` | `isDeleted` + `status` + `expiresAt` | 否 |
| `rooms` | `isDeleted` + `status` + `forceDeleteAt` | 否 |
| `rooms` | `isDeleted` + `status` + `activeCount` | 否 |
| `rooms` | `isDeleted` + `renewState` + `hardExpiresAt` | 否 |
| `rooms` | `isDeleted` + `deletedAt` | 否 |
| `room_members` | `roomId` + `openid` | **是** |
| `room_members` | `roomId` + `state` | 否 |
| `room_members` | `openid` + `state` | 否 |
| `room_presence` | `roomId` + `at` | 否 |
| `room_codes` | `roomId` | 否 |
| `records` | `roomId` + `seq`（降序） | 否 |
| `records` | `roomId` + `status` | 否 |
| `records` | `roomId` + `batchId` | 否 |
| `records` | `roomId` + `effectiveAt` | 否 |
| `batches` | `roomId` + `status` | 否 |
| `batches` | `status` + `deadlineAt` | 否 |
| `revoke_requests` | `roomId` + `status` | 否 |
| `revoke_requests` | `status` + `createdAt` | 否 |
| `revoke_requests` | `status` + `appliedAt` | 否 |
| `settlements` | `roomId` + `status` | 否 |
| `settlements` | `status` + `expiresAt` | 否 |
| `settlements` | `status` + `snapshotAt` | 否 |
| `dissolves` | `roomId` + `status` | 否 |
| `dissolves` | `status` + `deadlineAt` | 否 |
| `history_snapshots` | `roomId` | 否 |
| `history_snapshots` | `roomId` + `settledAt`（降序） | 否 |
| `history_snapshots` | `expireAt` | 否 |
| `history_chunks` | `settlementId` + `kind` + `chunkIndex` | 否 |
| `history_chunks` | `expireAt` | 否 |
| `daily_summaries` | `openid` + `date` + `roomId` | **是** |
| `daily_summaries` | `openid` + `settledAt`（降序） | 否 |
| `daily_summaries` | `openid` + `roomId` | 否 |
| `op_logs` | `openid` + `createdAt` | 否 |
| `op_logs` | `openid` + `action` + `createdAt` | 否 |
| `op_logs` | `createdAt` | 否 |
| `jobs` | `expireAt` | 否 |

> 若已按旧版 `openid + date` 建过唯一索引，请删除并重建为 `openid + date + roomId`，否则同一天第二个房间结算会写入失败（见归档《[代码检查报告-2026-12-05](docs/_archive/2026-12-05/小牌本-代码检查报告-2026-12-05.md)》P0-5）。
>
> 变更步骤、验证与回滚见 [docs/小牌本-索引变更记录.md](docs/小牌本-索引变更记录.md)。

## 4. 安全规则

只允许客户端 watch 4 个集合，且仅房间成员可读；写入一律禁止。

`rooms`：

```json
{
  "read": "auth != null && auth.openid in doc.memberOpenids",
  "write": false
}
```

`room_members` / `records` / `batches`：

```json
{
  "read": "auth != null && get(`database.rooms.${doc.roomId}`).memberOpenids.includes(auth.openid)",
  "write": false
}
```

其余集合：

```json
{ "read": false, "write": false }
```

若当前基础库不支持跨文档 `get()`：把 `miniprogram/config.js` 的 `SYNC_MODE` 改为 `'poll'`，4 个集合读权限可设为 `false`，业务代码不变。

## 5. 云函数

1. 分别上传并部署 `app-api`、`job-timer`（云端安装依赖 `wx-server-sdk`）。
2. 为 `app-api` 配置环境变量 `SHARE_SECRET`（≥16 字符，建议 32 字节随机串，用于结算分享 token 的 HMAC 签名）。正式环境必须配置；**未配置时分享 token 不下发/不校验，分享报表功能自动关闭**（不会回退到固定默认密钥）。
3. `job-timer/config.json` 已声明每分钟触发器，上传后在控制台确认已启用。
4. 可选权限：
   - 昵称内容安全调用 `security.msgSecCheck`，未开通时自动降级为本地词表。
   - `room.qrcode` 调用 `cloud.openapi.wxacode.getUnlimited` 生成小程序码；未发布 / 无权限时返回 `available:false`，前端回退房号卡。

## 6. 小程序配置

1. `project.config.json` 的 `appid` 换成真实 AppID（仓库中的值来自开发者工具，仅作示例）。
2. 已声明相册权限说明（保存海报）。
3. 微信后台「用户隐私保护指引」声明收集：头像、昵称、相册（保存海报）；不收集位置、通讯录、手机号。完整声明项与错误对照见 `docs/小牌本-部署说明.md` 第七章。
4. 提审类目建议：工具 → 效率 / 记账。

## 7. 初始化验证

- [ ] 15 个集合已创建
- [ ] 索引全部创建（尤其 `records.roomId+seq`、`daily_summaries.openid+date+roomId`）
- [ ] 4 个 watch 集合「成员可读、禁止写」，其余全禁
- [ ] 两个云函数部署成功，`SHARE_SECRET` 已配置
- [ ] `job-timer` 每分钟触发器生效
- [ ] 两台真机：A 建房、B 加入，A 记账后 B 端实时刷新
- [ ] 断网重连提示与恢复
- [ ] 结算结果金额两位小数、应收合计 = 应付合计、MVP 并列
- [ ] 保存海报、分享卡片（实名/匿名、7 天失效）可用
