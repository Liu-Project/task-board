<div align="center">

# 任务看板 · Task Board

**让每件事都有归属** — 轻量级团队任务协作看板

任务/阶段指派 · 多级子阶段与进度 · Excel 导入导出 · 串行依赖与阻塞派生 · 超期原因闭环 · 工作台/看板/日历/甘特/月度统计 · SSE 实时同步

![Version](https://img.shields.io/badge/version-1.3.0-blue)
![CI](https://github.com/Liu-Project/task-board/actions/workflows/ci.yml/badge.svg)
![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522-339933?logo=nodedotjs&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?logo=sqlite&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-blue)

[功能特性](#-功能特性) · [界面预览](#-界面预览) · [快速开始](#-快速开始) · [架构](#-架构) · [文档](#-文档) · [贡献](CONTRIBUTING.md)

</div>

## 为什么是任务看板

- **把「等前序」说清楚**：任务级/阶段级串行依赖，前序未完成且超期时后继自动派生「阻塞」（橙色），与「超期」（红色）明确区分
- **责任到阶段**：一个任务可拆多个阶段，每个阶段独立指派参与人与截止时间，任务/阶段/个人三层状态联动；支持多级子阶段与进度工时汇总
- **计划可流转**：甘特图直接导出 Excel，也能从 Excel 批量导入任务/阶段（兼容 WBS 多级与甘特计划表），月度统计跟踪完成与按期情况
- **零运维**：单进程 + 单文件 SQLite（WAL），无需额外数据库；`npm start` 即用
- **实时**：SSE 推送，状态变更秒级同步到所有相关人
- **数据与应用分离**：数据库默认存放在用户数据目录，升级/迁移应用不影响数据

## 界面预览

<div align="center">

![界面预览：工作台 → 看板 → 日历 → 甘特图 → 任务详情](docs/screenshots/preview.gif)

<sub>工作台 → 看板 → 日历 → 甘特图 → 任务详情（自动轮播）</sub>

</div>

<details>
<summary><b>查看静态大图</b></summary>

**工作台**

![工作台](docs/screenshots/dashboard.png)

**看板**

![看板](docs/screenshots/board.png)

**日历**

![日历](docs/screenshots/calendar.png)

**甘特图**

![甘特图](docs/screenshots/gantt.png)

**任务详情**

![任务详情](docs/screenshots/task-detail.png)

</details>

## 功能特性

### 任务与阶段

- 发布任务：标题、描述、优先级（低/中/高/紧急）、开始/截止时间
- 任务可拆多个阶段，每个阶段独立开始/截止时间、备注与参与人；支持父子阶段与全程参与者/阶段参与者
- 发布者、管理员、任务参与人（含全程跟踪人）与阶段参与人均可在任务或子阶段下继续创建子阶段
- 发布者编辑任务，保留历史记录与成员状态，不重置进度
- 进度百分比（0-100%）：无阶段任务直接维护；含阶段任务按各阶段进度与工期加权汇总，状态变更自动联动进度
- 进度调整权限：进行中的任务（无阶段）或进行中的叶子阶段，管理员、任务发布者、该任务/阶段参与人与任务全程跟踪人均可修改进度比例；有阶段的任务需调整阶段进度
- 阶段工期按「阶段开始 → 阶段截止」工作日计算（未设置开始时依次回退到前置阶段截止次日、任务开始日），工时 = 工作日 × 8 小时
- 进度同时给出「已完成/总估算 · 百分比」（如 `51.2/592 · 9%`），甘特图任务行直接展示分子、分母与百分比

### Excel 导入导出

- 甘特图工具栏支持导出任务为 Excel，并可从 Excel 批量导入任务与阶段
- 导入格式：ID、WBS、任务、开始日期、结束日期、工期、进度、负责人、备注；WBS 顶层行为任务、子行为阶段；进度列可缺省（按 0 处理）
- 阶段备注、开始时间与层级随导入保留，支持多级 WBS 子阶段；阶段工期按 Excel 的开始/结束日期精确计算
- 结束日期沿用甘特排他语义（截止日为结束日期前一天 18:00）；负责人按显示名/登录名匹配，未匹配姓名保留在备注中
- 导入结果展示新增任务/阶段数、跳过行、未匹配负责人与提示信息；支持下载导入模板
- 导出与 `ZXISOS 12月计划.xlsx` 等甘特计划表兼容，可再次导入完成往返
- 历史数据修复：`DB_PATH=<库路径> node server/dist/tools/backfillStageStart.js <Excel 路径>` 可按 Excel 回填已导入阶段的开始时间并重算进度（仅更新开始时间，不发通知）

### 串行依赖与阻塞

- 任务级依赖：选择前序任务；阶段级依赖：选择同任务内更靠前的阶段
- 后继展示起点 = 前序截止时间；前序未完成且超期 → 后继自动派生「阻塞」
- 任务详情中，无依赖阶段显示「并行 · 与阶段1.x所有阶段并行」（子阶段按父级编号，如 1.3.1 显示「与阶段1.3.x所有阶段并行」），有依赖阶段显示「串行 · 依赖阶段」及编号
- 服务端环检测与已开始守卫，防止非法依赖

### 状态闭环

- 三层状态：任务 → 阶段 → 个人参与记录，逐层推导汇总
- 未完成且超期自动标红；超期后改状态必须填写超期原因
- 发布者可更新任意成员状态，并支持一键更新整个阶段或任务的全员状态（串行阶段可整体完成/回退；整体置为进行中需按阶段顺序）
- 统一状态色：待处理灰 / 进行中蓝 / 已完成绿 / 超期红 / 阻塞橙（唯一来源 `web/src/taskStatus.ts`）

### 五种视图

- **工作台**：待处理/进行中/已完成/超期/阻塞统计卡、全部/我发布的/我参与的筛选、按月份或全部任务筛选、通知中心
- **看板**：待处理/进行中/已完成/阻塞四列，拖拽改状态，支持按月份筛选
- **日历**：月/周视图，自动识别法定节假日与调休班，超期/阻塞双色徽标；每天最多展示 6 个任务，超出显示「还有 x 项」，点击就地展开/收起
- **甘特图**：两周 / 自定义区间两种刻度（自定义区间每天宽度与两周一致，默认定位到当前周并显示当前周+下一周，可左右滑动浏览整个区间），任务视图与「我的任务」阶段视图；左侧任务按创建时间排序，阶段与子阶段按层级顺序（1、1.1、1.1.1、1.2、2…）排布，阶段条按阶段开始时间排布（未设置时回退前置截止/任务开始）；任务列表表头可统一设置阶段显示层级（全部/仅 1 级/至 2 级/至 3 级），每个任务行可单独覆盖；阶段条内以编号徽标（1、1.1、1.1.1）标识层级并随层级递减条高；同一任务/阶段为一个整条，周末与法定假日在条内以浅色显示，跨多周的长条按周隔周重复名称（以当前周为基准，当前周与前后偶数周显示）；条内只显示阶段名/进行中百分比，状态由颜色表达，阻塞在任务行以橙色徽标提示；悬停任务/阶段条显示当前处理人，点击阶段条直接打开任务详情并定位到对应阶段
- **月度统计**：上月与当月任务完成情况（新增/完成/按时/超期完成、按期完成率），支持个人任务与全部任务切换

### 协作与治理

- 撤销/重新发布任务；撤销后参与者不可见
- SSE 实时刷新；状态变更时间线与审计日志
- 管理员全量任务视图，可按成员查看日历/甘特；工作台全部任务列表支持管理员一键删除（红色「删除」徽标，二次确认）
- 群组管理：由用户在前端自行创建与维护

## 快速开始

环境要求：**Node.js ≥ 22**（使用内置 `node:sqlite`）。

```bash
# 安装依赖（npm workspaces）
npm install

# 构建（server: tsc，web: vite build → web/dist，并生成 .br/.gz 预压缩文件）
npm run build

# 生产启动（默认端口 8067）
npm start
```

访问 `http://127.0.0.1:8067/taskBoard`（前端 basename 为 `/taskBoard`），首次使用在登录页注册账号。

开发调试：

```bash
npm run dev:server   # 构建并启动后端
npm run dev:web      # Vite 前端开发服务
```

## 配置

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `8067` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址（局域网访问需 0.0.0.0） |
| `DB_PATH` | `~/.local/share/task-board/kanban.db` | 数据库文件（默认与应用目录独立，首次启动自动建目录） |
| `JWT_SECRET` | 开发默认值 | 令牌签名密钥，**生产必须配置** |
| `JWT_EXPIRES` | `7d` | 会话有效期 |

管理员设置（注册后将账号提升为管理员）：

```bash
sqlite3 ~/.local/share/task-board/kanban.db \
  "UPDATE users SET role='admin' WHERE username='<账号>'"
```

## 架构

```mermaid
flowchart LR
  subgraph Browser["浏览器"]
    SPA["React SPA<br/>工作台/看板/日历/甘特/月度统计"]
  end

  subgraph Server["Node.js 单进程"]
    ROUTES["Fastify 路由层<br/>鉴权 / 校验 / 限流"]
    CACHE["GET 响应缓存<br/>gzip / ETag / 304"]
    SERVICES["业务服务层<br/>任务 / 阶段 / 状态 / 依赖 / Excel"]
    SSE["SSE 推送中心"]
    STATIC["静态资源<br/>web/dist（.br/.gz）"]
  end

  DB[("SQLite WAL<br/>~/.local/share/task-board/kanban.db")]

  SPA -->|"REST /api/*"| ROUTES
  SPA <-->|"SSE /api/events"| SSE
  ROUTES --> CACHE
  CACHE --> SERVICES
  SERVICES --> DB
  SERVICES --> SSE
  ROUTES --> STATIC
```

| 层 | 技术 |
| --- | --- |
| 后端 | Node.js ≥ 22、Fastify 5、SQLite（`node:sqlite`，WAL）、JWT Cookie、SSE、Pino、xlsx |
| 前端 | React 19、Ant Design 6、TanStack Query、dnd-kit、dayjs、Zustand、Vite 8 |
| 性能 | GET 响应缓存（1s TTL / LRU）、gzip + ETag/304、Brotli/gzip 预压缩、路由懒加载 |
| 部署 | 单进程单实例（SQLite 单写），后端静态托管 `web/dist` |

## 数据存储与备份

- SQLite 数据库默认位于 `~/.local/share/task-board/kanban.db`（含 `-wal`/`-shm` 热日志），**不存放在应用目录内**
- 可用 `DB_PATH` 指向其他位置；备份与恢复详见 [任务看板方案 · 11.5 备份与恢复](docs/任务看板方案.md#115-备份与恢复)
- SQLite 必须保持**单实例**运行，不可多进程写同一库

```bash
# 一致性快照备份（无需停机）
sqlite3 ~/.local/share/task-board/kanban.db \
  "VACUUM INTO '$HOME/.local/share/task-board/backup/kanban-$(date +%F).db'"
```

## 目录结构

```text
task-board/
├── docs/              # 方案文档、状态进度规则、性能测试报告、演示视频、截图
├── scripts/           # 构建辅助脚本（precompress.mjs）
├── server/            # Fastify 后端（TypeScript）
│   ├── src/
│   └── dist/          # 构建产物
├── web/               # React 前端（Vite）
│   ├── src/
│   └── dist/          # 构建产物（由后端托管）
├── .github/           # CI 与 Issue 模板
├── CHANGELOG.md       # 版本更新日志
├── package.json       # workspace 根
└── README.md
```

## 常用脚本

| 命令 | 说明 |
| --- | --- |
| `npm run build` | 构建 server 与 web，并生成静态资源 `.br`/`.gz` 预压缩文件 |
| `npm run precompress` | 仅重新生成 `web/dist` 的 Brotli/gzip 预压缩文件 |
| `npm start` | 启动生产服务（`node server/dist/app.js`） |
| `npm run dev:server` | 构建并启动后端 |
| `npm run dev:web` | 启动前端开发服务 |

## 文档

- [任务看板方案](docs/任务看板方案.md)：架构、状态机、串行依赖、接口、部署与运维
- [状态与进度规则](docs/状态进度规则.md)：角色权限、状态推导、进度与工时计算规则
- [提高丝滑度方案](docs/提高丝滑度方案.md)：前后端性能基线、优化方案与实测结果
- [性能测试报告](docs/性能测试报告.md)：并发压测、响应缓存与前端帧率调优记录
- [更新日志](CHANGELOG.md)：版本变更记录
- [演示视频](docs/demo-video/任务看板快速上手.mp4)：快速上手演示

## Roadmap

- [x] 任务/阶段串行依赖与阻塞派生
- [x] 工作台 / 看板 / 日历 / 甘特 / 月度统计五视图
- [x] SSE 实时同步与通知中心
- [x] 管理员全量视图
- [x] 任务进度与 Excel 导入导出（兼容甘特计划表）
- [x] 多级子阶段、阶段备注与参与人自主创建子阶段
- [x] 按月筛选、甘特进度工时与管理员任务删除
- [x] 任务/阶段进度调整权限、甘特定位阶段与月度统计
- [x] 响应缓存、gzip/ETag/304 与静态资源预压缩
- [x] 甘特时间线/资源视图 60 FPS 滚动体验
- [ ] Docker / Compose 一键部署
- [ ] 单元测试与 E2E 覆盖
- [ ] 国际化（i18n）

## 版本

当前版本 **v1.3.0**（2026-12-14）。完整变更记录见 [CHANGELOG.md](CHANGELOG.md)。

## 贡献

欢迎提交 Issue 与 Pull Request，详见 [贡献指南](CONTRIBUTING.md)。

## License

[MIT](LICENSE) © 2026 Liu
