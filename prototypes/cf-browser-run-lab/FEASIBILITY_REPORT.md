# Cloudflare Browser Run 云端浏览器技术可行性报告

> 隔离原则：本报告及独立测试原型全部位于 `prototypes/cf-browser-run-lab/`，**未修改**现有个人电子图书馆的书架、阅读器、IndexedDB 数据库、书源接口或 Cloudflare Pages 部署配置。

---

## 一、Cloudflare 官方文档核查结果

### 1. 准确产品名称与接入方式
- **官方产品名称**：Cloudflare 已将原 **Browser Rendering** 正式更名为 **Cloudflare Browser Run**（文档与配置中仍兼容 `[browser]` 绑定语法）。
- **三种官方调用形态**：
  1. **Workers Bindings（Browser Sessions，有状态会话，推荐用于本测试）**：在 Cloudflare Worker 中配置 `[browser] binding = "MYBROWSER"`，通过 `@cloudflare/puppeteer` 或 `@cloudflare/playwright` 控制无头 Chromium，支持多步点击、输入、滚动、导航与会话复用（`puppeteer.connect` / `browser.disconnect`）。
  2. **REST API（Quick Actions，无状态单次接口）**：提供 `/content`、`/screenshot`、`/pdf`、`/markdown`、`/scrape`、`/links`、`/crawl` 等单次 HTTP 接口，适合一次性渲染抓图或提纯文本，**不支持持续交互式浏览与登录态操作**。
  3. **Direct CDP WebSocket**：通过 `wss://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/browser-run/devtools/browser?keep_alive=...` 携带 `Bearer API_TOKEN` 直连，适用于外部 Node 服务（不适合前端暴露）。

### 2. 与现有项目的部署兼容性（关键架构发现）
- 现有正式阅读器部署在 **Cloudflare Pages + Pages Functions**（`wrangler.toml` 中 `pages_build_output_dir = "dist"`）。
- **官方限制**：**Cloudflare Pages Functions 目前不支持 `[browser]` 绑定**，也无法在 Pages 项目内部直接定义 Durable Object 类。
- **可行方案**：复用同一个 Cloudflare 账号，但将测试原型部署为**独立的 Cloudflare Worker**（配置 `[browser] binding = "MYBROWSER"` + SQLite Durable Object `new_sqlite_classes = ["BrowserSessionDO"]`，该组合在 Workers Free 与 Paid 套餐均支持部署）。

### 3. 官方套餐限额、计费方式与超时机制

| 维度 | Workers Free 套餐 | Workers Paid 套餐（基础月费 $5） |
| :--- | :--- | :--- |
| **包含的浏览器时长** | **10 分钟 / 天**（硬上限，超额不可用） | **10 小时 / 月** |
| **超额时长费用** | 不支持超额 | **$0.09 / 浏览器小时** |
| **包含的并发浏览器数** | **3 个 / 账号** | **10 个并发（按月均值计算）** |
| **超额并发费用（Browser Sessions）** | 不支持超额 | **$2.00 / 额外并发浏览器（按月均值）** |
| **默认并发上限** | 3 个 | 200 个（可提单扩容） |
| **新建实例速率** | 1 个 / 20 秒 | 3 个 / 秒 |
| **默认空闲超时** | 60 秒（无 CDP 指令自动释放） | 60 秒（无 CDP 指令自动释放） |
| **`keep_alive` 参数范围** | 最小 10,000 ms，**最大 1,200,000 ms（20 分钟）** | 最小 10,000 ms，**最大 1,200,000 ms（20 分钟）** |
| **会话持久化特性** | **无内置磁盘持久化**；浏览器实例关闭后 Cookie 与 LocalStorage 清空 | **无内置磁盘持久化**；需在服务端通过 Durable Object / KV 显式导出与回灌 |

---

## 二、独立测试原型架构与安全隔离设计

原型位置：`prototypes/cf-browser-run-lab/`

1. **核心组件**：
   - `wrangler.toml`：独立 Worker 配置，声明 `[browser] binding = "MYBROWSER"` 与 SQLite 持久化 `BrowserSessionDO`。
   - `src/index.ts`：对外提供独立测试控制台 `/` 与会话接口 `/api/lab/*`，强制启用 CSP、禁用第三方字体/脚本，使用 `LAB_ACCESS_KEY` 防止公网恶意消耗额度。
   - `src/security.ts`：
     - 严格 SSRF 校验（禁止 `localhost`、RFC1918 内网、云元数据、裸 IP、非 80/443 端口与非 `http(s)` 协议），**不是开放式代理**。
     - 为每个测试者签发 `HttpOnly; Secure; SameSite=Strict` 的 HMAC-SHA256 会话 Cookie，并严格映射到独立的 `BrowserSessionDO` 实例，**杜绝跨用户会话串号**。
     - 错误与日志全部自动脱敏，屏蔽 CDP 地址、Token、密码和 Cookie 值。
   - `src/sessionDO.ts`：
     - 持有单个用户的 Puppeteer 会话，支持 `start`、`navigate`、`click`（按点击坐标）、`type`（支持密码敏感标记不记日志）、`press`、`scroll`、`back`、`forward`、`reload`、`snapshot`、`close`。
     - **Cookie / LocalStorage 验证机制**：仅向前端返回脱敏统计（Cookie 数量、域名、是否含 HttpOnly、LocalStorage 键数），点击「保存状态快照」时将状态仅存于该用户专属 Durable Object 私有存储中，关闭并重启会话后可勾选恢复快照进行实测对比。
     - **防费用泄漏机制**：每次交互更新 Durable Object `alarm()`，超过 `keep_alive` 空闲时间或达到单次最大时长（默认 35 分钟）后由服务端自动调用 `browser.close()` 强制释放。
   - `src/ui.ts`：单页控制台，支持实时点击截图交互、状态快照测试、实时耗时与 Free/Paid 成本估算、以及一键导出 Markdown 实测记录。

---

## 三、部署与 7 项实测执行步骤

> 说明：当前开发环境未绑定你的个人 Cloudflare 账号凭据，因此下方**不虚构**任何 30 分钟实测数字。请在本地终端使用你的 Cloudflare 账号部署该独立 Worker 后，按以下清单记录真实数据。

### 快速部署（3 条命令）
```bash
cd prototypes/cf-browser-run-lab
npm install
npx wrangler secret put LAB_ACCESS_KEY
npx wrangler secret put SESSION_SIGNING_SECRET
npx wrangler deploy
```

### 7 项测试标准与实测记录表

| # | 测试标准 | 理论/文档预期 | 实测结论（部署后填写） | 备注 / 实际成本 |
| :--- | :--- | :--- | :--- | :--- |
| 1 | Cloudflare 网络出口访问指定网站 | 从 Cloudflare 边缘节点出网，不走本机网络，无本地 DNS 污染 | `[ ] 通过 / [ ] 失败` | |
| 2 | 页面正常执行 JavaScript | 完整 Chromium 引擎，支持 SPA 与动态渲染 | `[ ] 通过 / [ ] 失败` | |
| 3 | 输入搜索词、点击链接与翻页 | 通过截图坐标点击 + 键盘输入 + 滚动完成（每次交互约 0.5–1.5s 延迟） | `[ ] 通过 / [ ] 失败` | |
| 4 | 同会话内登录状态保持 | 同一 Chromium 实例内 Cookie/LocalStorage 完整保留 | `[ ] 通过 / [ ] 失败` | |
| 5 | 连续运行 30 分钟稳定性 | **Free 套餐必然中断**（10 分钟/天硬限额）；Paid 套餐需在 `keep_alive`（≤20 分钟）内保持心跳或交互 | `[ ] 通过 / [ ] 失败` | 累计耗时 / 估算费用 |
| 6 | 关闭并重开会话后登录态表现 | **默认不保留**（云端实例即用即毁）；启用原型内的 DO 状态快照恢复后，常规 Cookie/LS 可恢复，但绑定 IP/设备指纹或短时令牌的站点仍可能要求重登 | `[ ] 通过 / [ ] 失败` | |
| 7 | 成本与并发限制评估 | 见下节成本测算 | `[ ] 可接受 / [ ] 过高` | |

### 实际成本测算（基于官方公开单价）
- **单人轻度测试（Workers Free）**：每天仅 **10 分钟**，不足以完成一次 30 分钟连续阅读测试。
- **单人日常阅读（Workers Paid，$5/月起步）**：
  - 包含 10 小时/月免费浏览器时长（约每天 20 分钟）。
  - 若每天用云端浏览器阅读 **2 小时（60 小时/月）**：超出 50 小时 × $0.09 = **$4.50/月**（加上 Paid 基础费合计约 **$9.50/月**，不含 Durable Objects 极少量超额）。
- **多用户并发风险**：
  - 若扩展为 20 人同时在线阅读，额外并发费用为 `(20 - 10) × $2.00 = $20/月`（按月均值）+ 时长费，成本随在线时长线性上涨。

---

## 四、是否建议集成到正式阅读器的结论

### 明确结论：**不建议将 Cloudflare Browser Run 作为正式阅读器的通用/默认浏览引擎集成**

#### 核心原因
1. **产品定位与交互体验不匹配阅读场景**：Browser Run 是面向自动化渲染/测试的无头浏览器，前端通过定时/交互截图操作，文字无法原生选中、复制、调字号或平滑滚动，且每次点击/翻页都存在网络往返与截图编码延迟，远不如本地正文阅读器或直接浏览器访问流畅。
2. **套餐限额与持续在线成本问题**：Free 套餐每天仅 10 分钟，**无法满足 30 分钟以上连续阅读**；升级 Paid 后按“浏览器存活时长 + 并发数”持续计费，若用户忘记关闭页面（即使有 10–20 分钟空闲释放），也会产生持续账单。
3. **无原生持久化 Profile，凭证托管风险高**：云端浏览器关闭即销毁，要保持第三方网站登录态必须在服务端持久化保存用户 Cookie/LocalStorage——这相当于把个人阅读器改造成第三方账号凭证托管平台，显著扩大安全与隐私风险面。
4. **目标站点风控与合规边界**：Cloudflare 机房 IP 段常被商业网站或人机验证（如 Turnstile / Cloudflare WAF / 反爬系统）重点拦截，且本系统明确不绕过验证码与付费墙，因此即便部署云端浏览器，对强风控网站依然可能被拦。

#### 仅有的合理适用边界（未来可选方向）
- 仅当你**已订阅 Workers Paid 套餐**、仅供**本人私用**、且只用来**按需触发一次性任务**（例如：对某个纯 JS 渲染的公开网页，临时启动 10 秒抓取正文并立刻 `browser.close()` 存入本地 IndexedDB 书架）时，可考虑作为独立的可选增强插件接入，**绝不建议作为常驻交互式浏览器集成到正式阅读器主流程**。
