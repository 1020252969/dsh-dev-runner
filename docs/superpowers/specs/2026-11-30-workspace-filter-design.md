# 工作区过滤与服务分组 — 设计文档

日期：2026-11-30 · 版本目标：0.4.0 · 方案：A（纯客户端视图层 + bulk 路由接受显式 `ids`）

## 1. 问题

同时跑多个项目时（前端 + 后端 + 中间件），插件把整张表平铺出来，10 几个服务混在一起：

| 现状 | 位置 | 后果 |
| --- | --- | --- |
| 全局只有一张表，无分组概念 | `lib/store.js:221` `ProjectStore` | 所有项目的服务挤在同一个列表 |
| 面板 `runner.projects.map(...)` 直接渲染全部 | `lib/client.js:2362` | 没有任何筛选入口 |
| 顶栏药丸计数是全局 `running/total` | `lib/client.js:2618` | 「8/15」不代表当前项目，数字失去意义 |
| `/start-all`、`/stop-all` 作用于整张表 | `lib/index.js:1499`、`lib/index.js:1502` | 点一次把**所有**项目拉起来 |

`role` 字段（backend / frontend / service / infra）自 `lib/store.js:140` 起就存在，面板只是没拿它做筛选——本次不需要为它新增数据。

## 2. 已确认的前提

三条决策来自与用户的问答：

1. **工作区语义**：自动跟随 + 可手动覆盖 + 保留「全部」档。
2. **过滤维度**：工作区 + 角色 + 状态 三组多选，组间取交集，外加关键词搜索框。（框架/自定义标签不做——需要新字段、改编辑器、动 store 版本，收益不抵成本，YAGNI。）
3. **切换工作区时**：只换视图，不动进程。绝不因为切了标签就悄悄杀掉别的工作区的 dev server。

## 3. 关键技术事实（读本机安装版本源码核实，非推测）

### 3.1 归属判定只能在客户端做

宿主的工作区/会话信息只投影到浏览器侧：

- `@deepseek-ai/dsh-api-workspace-controller/src/types.ts:18` — `WorkspaceView { workspaceId, path, title, sessionIds, createdAt, updatedAt }`
- `@deepseek-ai/dsh-api-session-controller/src/client/sessions/service.ts:27` — `SessionSummary { id, displayTitle, cwd?, blank, running, ... }`
- `@deepseek-ai/dsh-client-ui-workspace/src/client/navigation.ts` 用 `ctx.workspaces.list.getSnapshot().items` 与 `summary.cwd === workspace.path` 做同样的匹配，即本设计采用的模式

Node 侧（`lib/index.js` 的 Runner）**拿不到**「当前会话属于哪个工作区」。所以视图层必须在 `lib/client.js`，服务端只提供全量数据与按 id 操作的能力。

### 3.2 `inject` 是硬依赖闸门

`lib/client.js:16-20` 的注释已记录：client `inject` 数组里一个宿主不服务的条目，会让 `apply` **完全不执行**。因此 `workspaces`、`sessions` **不得**加入 `inject`（`lib/client.js:33` 保持四个服务不变），一律走 `typeof ctx.get === 'function' ? ctx.get('workspaces') : undefined` + try/catch，与本文件 `openPanel()`（`lib/client.js:2709`）已有的围栏写法一致。

### 3.3 `sessionId` 是现成的锚点

`lib/client.js:2727` 的 `inject: (sessionId) => ({ t, sessionId, ...(injected ?? {}) })` 已经把框架的会话 id 传给每个座，面板与药丸都能拿到，无需新机制。

### 3.4 文档与测试数字互相绑定

`test/check-docs.mjs` 数出各套件声明的 `test(` / `check(` 条数，再与文档里声称的数字逐一对比：分套件计数每个文档取**首次匹配**，总数则 README 中英各查一处（`Six suites — **N checks**` / `六个测试套件——**N 项检查**`），RELEASE.md 查 `npm test <空格> N checks: M discovery` 这种**单行、无 `#` 前缀**的格式（现有 `RELEASE.md:10`）。新增测试必须同步更新这四份文档并保持各自格式，否则 `npm test` 失败。

同一份检查器还断言**套件数量**：`SUITES` 有 6 项，README 的措辞必须是「六/Six」。所以本次新增的检查一律进现有三个 spec 文件，**不新建套件文件**。

## 4. 设计

### 4.1 当前工作区的解析

优先级从高到低：

1. `sessions.list.getSnapshot().byId[sessionId].cwd` — 会话自己的目录，最准确。
2. 取不到时 `workspaces.list.getSnapshot().items` 中 `sessionIds.includes(sessionId)` 的那一项的 `path`。
3. 两者都取不到（宿主版本变化、无会话、面板开在引导页）→ 自动档降级为「全部」，并在筛选条上写明降级原因，不静默假装过滤生效。

两个 list 都 `subscribe`，卸载时 dispose：切换工作区由宿主推送触发，不依赖轮询。快照 `phase === 'pending'`（首帧未到）时先按「全部」渲染，到货后重算，避免闪空列表。

### 4.2 项目归属：最深祖先匹配

一个项目属于「路径是它 `cwd` 祖先、且最长」的那个工作区。

比较前先归一路径，否则同一目录的两种拼法会被当成两个工作区：

- 分隔符统一为 `/`；
- 去掉尾部多余分隔符；
- Windows 下大小写折叠（`d:\Workspace\A` 与 `D:\workspace\a` 视为同一个）。

祖先判定要求整段匹配，不能只做前缀字符串比较——`D:\work` 不是 `D:\workspace\a` 的祖先。

取最深而不是第一个匹配，是为了 `D:\workspace`（仓库堆放处）与 `D:\workspace\a`（正在干的项目）同时注册时，服务归到真正在用的那个。

`cwd` 不落在任何工作区之下的项目归入虚拟档「其他」：它是下拉里的**一个可选项**，并始终出现在「全部」里，但**永远不会**被「自动」解析命中（自动档只解析真实工作区路径）。段头与空态都要写明有 N 个服务未归属任何工作区。**绝不静默丢弃。**

### 4.3 工作区档位

| 档位 | 列表显示谁 |
| --- | --- |
| 自动（默认） | 跟随当前会话的工作区 |
| 具体工作区 ×N | 该工作区下的项目 |
| 全部 | 整张表，即今天的行为 |
| 其他 | 不属于任何工作区的项目；作为下拉里的独立一档可手动选中，「自动」永不解析到它 |

自动档下当前工作区命中 0 个项目时，空态文案必须点名工作区（`此工作区暂无服务（工作区：D:\workspace\b）`），并给两个出口：切「全部」，或直接开扫描——扫描的默认根目录此时取**当前工作区路径**，比现有的「第一个项目的父目录」（`lib/client.js:2140`）更准。

### 4.4 过滤规则

组内取并集，组间取交集：

```
visible(p) = inWorkspace(p)
          && (选中角色为空 || 角色集合含 p.role)
          && (选中状态为空 || 状态集合含 p.state)
          && (查询为空 || matchQuery(p, query))
```

搜索匹配 `name`、`id`、`command`、`cwd` 四个字段；`command` 与 `cwd` 先过 `stripAnsi`（`lib/client.js:437`）再比，大小写折叠。

每个筛选 chip 上显示计数，且计数按**其余条件已生效**计算：选中「后端」后，state chips 显示的是后端范围内的运行中/失败数。未选中且计数为 0 的 chip 变灰但保留——它说明「这类确实没有」，而不是筛选器坏了。

「重置」清空角色/状态/查询，工作区档保留（另一层语义）。

### 4.5 API 契约（向后兼容）

`POST /start-all`、`POST /stop-all` 接受**可选** body `{ "ids": [...] }`。

- 不带 `ids`：作用于整张表，与今天完全一致，外部脚本无需改动。
- 带 `ids`：按下面的作用域规则操作。
- 其中某个 id 不存在：**400** 并在错误里列出全部未知 id。按钮声称停了五个、实际没看见其中一个，比报错更糟。

`GET /status` 与 `GET /projects` 保持全量返回，不引入服务端过滤参数。视图只有一个真相源：`lib/client.js` 里的纯函数，面板与药丸共用同一份实现。

### 4.6 核心不对称：启动可以越界，停止绝不可以

| 操作 | 视图外的关联项 | 理由 |
| --- | --- | --- |
| 启动本视图 | 传递依赖若在视图外且未运行，**一并拉起** | 不拉就必然 `blocked`（`lib/index.js:1165` 的依赖检查），按钮成为摆设；拉起无害 |
| 停止本视图 | 被它依赖的项目**绝不连带停** | Eureka / Nacos 之类注册中心可能同时伺候多个项目，切个标签就把它停掉，另外几个当场断连 |

启动的有效集合 = `ids ∪ 传递依赖(ids)`，再交给现有的 `topologicalOrder`（`lib/index.js:419`）保证依赖先起。返回里为依赖而被启动的项标注 `scope: "dependency"`，面板如实写明「为依赖额外启动了 2 个」，不假装它们本来就在视图里。

停止严格按给定 `ids` 的逆拓扑序（沿用 `lib/index.js:1236` 的做法），随后回报 `dependentsAtRisk`：视图外有项目依赖刚被停掉的东西时，提示条点名是哪几个。

与 in-flight start-all 的冲突处理：现在 `stopAll()` 无条件调用 `cancelStartAll()`（`lib/index.js:1235`）。收窄作用域后，停「前端组」不该打断别人正在跑的「整栈启动」。改为运行时记下本次 run 的 id 集合，只有作用域**有交集**才取消。

视图内出现指向视图外的 `dependsOn` 时，行上打 `↗` 角标，点开仍是那个项目的日志——边存在但此刻被筛掉，这件事要让用户看见。

### 4.7 界面

筛选条插在现有 toolbar 下方、source 行上方（`lib/client.js:2341` 附近）：

```
工作区 ▾ 自动 · dsh-dev-runner              [重置] [+]
[后端 3] [前端 2] [服务 1] [基础设施 2]
[运行中 2] [启动中 1] [已停止 5] [失败 1] [已完成 1]
🔍 搜索名称 / 命令 / 目录…                                        ✕
```

列表在过滤后按角色分段：后端 / 前端 / 服务 / 基础设施。段头显示 `运行中/总数`，段内按 `dependsOn` 拓扑序（后端先于前端，与启动顺序一致）。**只有一段有内容时不渲染段头**，两个前端的项目不该顶着一堆空标题。

顶栏药丸（`lib/client.js:2588` `HeaderControl`）改为视图作用域：

- 计数 `running/total` 只算当前视图；
- tooltip 补一行「另有 3 个在其他工作区运行中」；
- 整栈按钮文案随作用域变——自动/具体档时写「启动本工作区 / 停止本工作区」，「全部」档时仍是「启动全部 / 停止全部」。按钮说什么就干什么。

药丸里**不放**筛选器：24px 高的位置只做计数与一键操作。

Tab 标题 chip（`lib/client.js:2567` `DevRunnerTitle`）追加当前工作区短名：`Dev services · dsh-dev-runner`，让「我现在看的是哪个项目的服务」在切会话时一眼可辨。

筛选状态存 `localStorage` 一个键，形如 `{ workspace, roles, states, query }`，默认 `workspace: "auto"`。取不到 `localStorage` 时退回内存状态，刷新回到默认档，不抛错。

新增中英文案全部同时写进 `locale/zh.json` 与 `locale/en.json`——`test/client.spec.mjs` 有词条一致性检查，漏一边直接红。

### 4.8 状态标签的取值

状态筛选复用面板已有的 `stateLabel` / `dotColor`（`lib/client.js:710`、`lib/client.js:720`）所依据的运行时状态集合：`running`、`starting`、`stopped`、`failed`、`done`。其中 `done` 是 `oneShot` 项目正常退出的终态（`lib/store.js:152`），必须能被单独筛出来——刚跑完的迁移和生成器要能从「运行中」的视线里分开。

## 5. 明确不做

- 不在 store 里新增 `workspaces` 实体，不动 `STORE_VERSION`（`lib/store.js:24` 保持 1），因此**无需数据迁移**：旧 `projects.json` 与旧 `cordis.patch.yml` 的 `projects` 数组照常工作。
- 不做框架/标签维度筛选，不做跨工作区自动停止，不做「专注模式」。
- 不给服务端加过滤参数：`/status` 与 `/projects` 的响应形状不变，只增字段不删字段。

## 6. 实施边界与文件落点

| 文件 | 改动 |
| --- | --- |
| `lib/client.js` | 新增纯函数 `resolveWorkspace`、`normalizePath`、`projectWorkspace`、`applyFilters`、`filterCounts`、`transitiveDeps`；筛选条与分段列表组件；药丸改视图作用域；扫描默认根目录（`lib/client.js:2140`）在自动档命中工作区时改取该工作区路径；`testing` 导出补这些纯函数与组件 |
| `lib/index.js` | `startAll(ids)` / `stopAll(ids)` 接受可选 id 集合；`startScoped` 做依赖闭包与 `scope` 标注；`stopScoped` 回报 `dependentsAtRisk`；`cancelStartAll` 改为交集判断；Config 不动 |
| `locale/zh.json`、`locale/en.json` | 新增词条，双语同步 |
| `test/client.spec.mjs` | +8：工作区解析、路径归一与最深祖先、无匹配落「其他」、过滤交集与 chip 计数、依赖闭包含环保护、localStorage 缺失降级、词条一致性 |
| `test/render.spec.mjs` | +8：筛选条渲染、选中角色后行数变化、0 结果空态点名工作区、药丸视图计数与 tooltip、`↗` 越界依赖角标、段头单段不渲染、降级提示、重置按钮 |
| `test/host.spec.mjs` | +6：带 `ids` 的 start-all 含传递依赖且拓扑序正确、未知 id 返 400 并列名、不带 `ids` 行为不变、带 `ids` 的 stop-all 不停视图外被依赖项且回报 `dependentsAtRisk`、作用域无交集不取消 in-flight run、`/status` 响应形状向后兼容 |
| `README.md`（中英两处）、`docs-zh-CN.md`、`RELEASE.md` | 功能条目、路由表的 `ids` 语义、侧栏一节补筛选条；测试数字按 `npm test` 实际输出刷新并通过 `check-docs.mjs` |

## 7. 验收

1. `npm test` 全绿，`test/check-docs.mjs` 报出的分套件数与四份文档一致。
2. 在装有多个工作区的宿主上：切到一个新项目的工作区，面板列表与药丸计数在**不重启宿主、不手动点筛选**的前提下随之改变。
3. 视图内点「停止本工作区」，其他工作区正在跑的服务**状态不变**（用 `/status` 核对）。
4. 只启动视图内前端时，其视图外后端依赖被自动拉起，并在返回里标注 `scope: "dependency"`。
5. 宿主不服务 `workspaces`/`sessions` 时面板仍可用（自动档降级为「全部」，筛选条写明原因），四个座照常注册。
6. 不带 `ids` 调用 `/start-all`、`/stop-all`，响应与行为与 0.3.2 一致。
