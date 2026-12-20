# Fin Nest

**可以自己部署的个人与家庭账本。** 一个人用来管日常开销，两个人可以各自登录、共用一本家庭账，也能把个人账本分开。手机上随手记，电脑上按人、分类和账户对账。数据保存在你自己的 NAS 或服务器上。

[![Fin Nest · 一张付款截图，补记两笔消费，点击观看 29 秒演示](docs/assets/banner.jpg)](https://qijieinnet.github.io/fin-nest/#demo)

<p align="center">
  <a href="https://qijieinnet.github.io/fin-nest/">浏览项目主页</a> ·
  <a href="https://qijieinnet.github.io/fin-nest/#demo">观看 29 秒演示</a> ·
  <a href="docs/assets/fin-nest.mp4?raw=true">下载 MP4</a> ·
  <a href="#docker-compose-部署">Docker 部署</a> ·
  <a href="#本地开发">本地开发</a>
</p>

## 一张截图里有三笔，只需要记两笔

早上买咖啡花了 18 元，已经记过。晚上把一天的付款截图发给 AI，咖啡、生鲜和地铁都出现在草稿里。Fin Nest 发现当天已有同类型、同金额的交易，把咖啡标成「疑似重复」，默认不勾选。

核对分类、人员和付款账户，点「确认入账 2 笔」。这次只新增 **90.50 元**，全天支出 **108.50 元**。月底看预算时，那杯咖啡只算了一次。

<p align="center">
  <img src="docs/assets/screens/mobile-drafts.png" width="31%" alt="识别出三笔草稿，咖啡疑似重复，仅勾选生鲜和地铁">
  <img src="docs/assets/screens/mobile-bills.png" width="31%" alt="当日支出 108.50 元，本月预算还剩 3,594.30 元">
  <img src="docs/assets/screens/mobile-stats.png" width="31%" alt="按分类查看全家本月支出，居家占 52%">
</p>

> 截图和视频使用演示账本。视频录制自 Fin Nest 前端，接口数据和 AI 回复均为模拟。识图需要配置支持图片的模型，日常记账、统计和家庭协作无需 AI。

## 家里的账，常常要分开算

| 日常问题 | 在 Fin Nest 里怎么记 |
| --- | --- |
| 聚餐刷了 300 元，自己只花了 100 元 | 把帮朋友垫的 200 元关联到「可收回」。银行卡流水保留 300 元，统计、预算和计划只算 100 元。 |
| 我替家人记的账，算谁的？ | 「记账人」和「交易人员」分开记录。既可以找出自己录入的账，也能单独查看某位家人的消费。 |
| 人民币做预算，港币卡怎么对账？ | 支持 [16 种货币](packages/shared/src/currency.ts)。账户保留原币流水，支出折成账本本币。净资产曲线按各时点汇率折算，缺汇率的币种会提示并暂不计入。 |
| 想少点外卖，光看金额不够 | 给餐饮设月预算，再给外卖单独定一个「每周最多 2 次」的计划。点进计划能看到每一笔，进度也能放到 [iPhone 小组件](scripts/scriptable/fin-nest-plan-widget.js)。 |
| 咖啡机买回来，一共花了多少？ | 把咖啡机登记为物品，买滤纸、清洁片时关联这件物品，随时看耗材合计和月均成本。 |
| 会员要续费，家里谁来处理？ | 年付和月付订阅统一折算月均开销。订阅与保单最多设 5 档提醒，先通知自己，临近到期再提醒家人。同一条续订提醒在飞书或手机上处理一次即可。 |

[![桌面端账单，可查看每笔交易的分类、人员、账户和备注](docs/assets/screens/desktop-bills.png)](https://qijieinnet.github.io/fin-nest/#screens)

<details>
<summary>查看更多界面 · 多币种账户、计划、订阅、保险和物品</summary>

![桌面端账户与净资产，家庭储蓄卡、港币旅行金和美元存款分别显示原币余额](docs/assets/screens/desktop-accounts.png)

<p align="center">
  <img src="docs/assets/screens/mobile-budget.png" width="23%" alt="按次数或金额管理计划">
  <img src="docs/assets/screens/mobile-subscriptions.png" width="23%" alt="订阅月均费用和续费日">
  <img src="docs/assets/screens/mobile-insurances.png" width="23%" alt="家庭保单和到期提醒">
  <img src="docs/assets/screens/mobile-items.png" width="23%" alt="物品购入价与使用年限">
</p>

</details>

## 选一种顺手的记账方式

- **手机和电脑** · 支出、收入、转账都能附票据。常用的做成快捷模板，固定房租设成周期规则，到期生成待确认记录。界面支持简体中文和英文。
- **内置 AI** · 说一句「昨天午饭 32 元，微信付的」，核对草稿后入账。也可以保存个人识图偏好，例如「超市小票合成一笔，备注写店名」。想换手机时，可以让它结合[旧机持有成本、近期收支和剩余预算](docs/assets/screens/mobile-ai-2.png)算一算。
- **飞书** · 绑定专用机器人后，私聊里[确认记账](docs/assets/screens/feishu-1.png)或[查上周支出](docs/assets/screens/feishu-2.png)。每位家人可在「更多 → 通知」选择飞书或浏览器推送。
- **外部智能体（MCP）** · 在「更多 → 智能体接入」创建[个人 token](docs/assets/screens/mobile-mcp.png)，选择可访问的账本，默认只读。在账单页右上角「更多 → 智能体待确认」中处理记账草稿和变更申请。支持 Streamable HTTP 的客户端可连接 `https://你的域名/api/mcp`，详见[接入示例与权限说明](docs/MCP_PLAN.md)。

**MCP 按业务分别授权。** 记账草稿、交易修改或删除、余额调整，以及账户、物品、订阅、保险、计划与预算的变更，都要在「账单 → 更多 → 智能体待确认」中确认后才生效。仅记账草稿支持批量确认。智能体可以编辑自己的待确认草稿，或撤回自己的草稿和申请。

## Docker Compose 部署

预构建镜像支持 `linux/amd64` 和 `linux/arm64`。使用内置 PostgreSQL 和 MinIO 时，只需要 Docker Compose 和两个文件。

1. 将 [docker-compose.yml](docker-compose.yml) 和 [.env.docker.example](.env.docker.example) 保存到同一个空目录。进入该目录，执行 `cp .env.docker.example .env.docker`。
2. 编辑 `.env.docker`。把 `POSTGRES_PASSWORD` 和 `DATABASE_URL` 中的密码改为同一个随机值。另设独立的 `MINIO_SECRET_KEY`。将 `WEB_ORIGIN` 设为浏览器实际访问的地址，包含协议和非默认端口。
3. 执行 `docker compose --env-file .env.docker up -d`。Compose 会单独运行迁移服务，再启动应用。

打开 `http://主机地址:4001`。**首位注册用户会成为管理员**，请先注册再开放访问。家人注册后，用邀请码申请加入账本，由账本所有者审批。管理员可以随时关闭新用户注册。

**NAS 或 Portainer** 可直接使用[内置数据库与存储版](docker-compose.inline.yml)或[已有外部数据库与存储版](docker-compose.inline-external.yml)。按文件头的「★ 必改」逐处替换，注意同步修改 `minio-init` 命令里的密钥。

<details>
<summary>可选配置、数据流向与备份</summary>

| 需要的功能 | 如何启用 |
| --- | --- |
| AI 对话和识图 | 配置 `AI_BASE_URL`、`AI_API_KEY`、`AI_MODEL`。识图另填 `AI_VISION_MODEL`，主模型能识图时可填同名。可用兼容接口的本地模型。 |
| 飞书机器人 | 给 Fin Nest 单独创建飞书应用，配置 `FEISHU_APP_ID` 和 `FEISHU_APP_SECRET`，在「更多 → 飞书机器人」绑定。自然语言记账和查询还需启用 AI。 |
| 手机推送 | 配置 HTTPS 和 [VAPID 密钥](scripts/generate-vapid-keys.mjs)。iPhone 用 Safari 添加到主屏幕，从图标打开后在「更多 → 通知」订阅。 |
| 多币种 | Compose 默认从 Frankfurter 获取汇率。只想手填时设 `FX_PROVIDER=none`，在「更多 → 汇率」维护。 |

使用远程模型时，相关对话、账本上下文、查询结果和识别图片会发给模型服务。飞书、联网搜索、推送和外部智能体也会按配置收发相关数据。请按需要启用，并限制智能体能访问的账本和权限。

**带走数据** · 日常对账支持 Excel 导入导出，单个账本可以备份为 JSON。迁移整套服务时，在「更多 → 管理员功能 → 自动备份」下载含数据库、附件和各账本 Excel 的 ZIP。检查缺失附件提示并另存一份到其他设备。恢复会覆盖目标数据。

**升级** · 建议先备份，再在 `.env.docker` 中指定 `FIN_NEST_VERSION`（镜像版本不带 `v`）。执行以下命令更新。

```bash
docker compose --env-file .env.docker pull
docker compose --env-file .env.docker up -d
```

更多说明见 [Docker 部署文档](infra/docker/README.md)和 [nginx 配置示例](infra/nginx/fin-nest.conf.example)。

</details>

## 本地开发

使用 Node.js 24、pnpm 10 和 Docker。前端是 Next.js，NestJS 分别运行 API 和后台 Worker，数据层使用 Prisma 与 PostgreSQL。

```bash
cp .env.example .env
pnpm install
pnpm infra:up
pnpm db:migrate
pnpm dev
```

打开 <http://localhost:4001>，开发环境 API 文档位于 <http://localhost:4000/docs>。要测试定时记账、提醒和自动备份，在另一终端运行 `pnpm dev:worker`。提交前运行 `pnpm typecheck`，后端行为改动另跑 `pnpm e2e:api`。

[项目指南](docs/PROJECT_GUIDE.md) · [协作约定](AGENTS.md) · [多币种](docs/MULTI_CURRENCY_PLAN.md) · [推送通知](docs/NOTIFY_CHANNELS_PLAN.md) · [MCP](docs/MCP_PLAN.md) · [MIT License](LICENSE) © 2026 BreezeJ
