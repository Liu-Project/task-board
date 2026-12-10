<div align="center">

# 任务看板 · Task Board

**让每件事都有归属** — 轻量级团队任务协作看板

任务/阶段指派 · 串行依赖与阻塞派生 · 超期原因闭环 · 工作台/看板/日历/甘特 · SSE 实时同步

![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A522-339933?logo=nodedotjs&logoColor=white)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-5-000000?logo=fastify&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-WAL-003B57?logo=sqlite&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-blue)

[功能特性](#-功能特性) · [界面预览](#-界面预览) · [快速开始](#-快速开始) · [架构](#-架构) · [文档](#-文档) · [贡献](CONTRIBUTING.md)

</div>

## 为什么是任务看板

- **把「等前序」说清楚**：任务级/阶段级串行依赖，前序未完成且超期时后继自动派生「阻塞」（橙色），与「超期」（红色）明确区分
- **责任到阶段**：一个任务可拆多个阶段，每个阶段独立指派参与人与截止时间，任务/阶段/个人三层状态联动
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

| 工作台 | 看板 |
| :---: | :---: |
| ![工作台](docs/screenshots/dashboard.png) | ![看板](docs/screenshots/board.png) |

| 日历 | 甘特图 |
| :---: | :---: |
| ![日历](docs/screenshots/calendar.png) | ![甘特图](docs/screenshots/gantt.png) |

![任务详情](docs/screenshots/task-detail.png)

</details>

## 功能特性

### 任务与阶段

- 发布任务：标题、描述、优先级（低/中/高/紧急）、开始/截止时间
- 任务可拆多个阶段，每个阶段独立截止时间与参与人；支持全程参与者与阶段参与者
- 发布者编辑任务，保留历史记录与成员状态，不重置进度

### 串行依赖与阻塞

- 任务级依赖：选择前序任务；阶段级依赖：选择同任务内更靠前的阶段
- 后继展示起点 = 前序截止时间；前序未完成且超期 → 后继自动派生「阻塞」
- 服务端环检测与已开始守卫，防止非法依赖

### 状态闭环

- 三层状态：任务 → 阶段 → 个人参与记录，逐层推导汇总
- 未完成且超期自动标红；超期后改状态必须填写超期原因
- 统一状态色：待处理灰 / 进行中蓝 / 已完成绿 / 超期红 / 阻塞橙（唯一来源 `web/src/taskStatus.ts`）

### 四种视图

- **工作台**：待处理/进行中/已完成/超期/阻塞统计卡、全部/我发布的/我参与的筛选、通知中心
- **看板**：待处理/进行中/已完成/阻塞四列，拖拽改状态
- **日历**：月/周视图，自动识别法定节假日与调休班，超期/阻塞双色徽标
- **甘特图**：两周/六周刻度，任务视图与「我的任务」阶段视图，串行阶段按前序截止时间排布

### 协作与治理

- 撤销/重新发布任务；撤销后参与者不可见
- SSE 实时刷新；状态变更时间线与审计日志
- 管理员全量任务视图，可按成员查看日历/甘特
- 群组管理：由用户在前端自行创建与维护

## 快速开始

环境要求：**Node.js ≥ 22**（使用内置 `node:sqlite`）。

```bash
# 安装依赖（npm workspaces）
npm install

# 构建（server: tsc，web: vite build → web/dist）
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
    SPA["React SPA<br/>工作台/看板/日历/甘特"]
  end

  subgraph Server["Node.js 单进程"]
    ROUTES["Fastify 路由层<br/>鉴权 / 校验 / 限流"]
    SERVICES["业务服务层<br/>任务 / 阶段 / 状态 / 依赖"]
    SSE["SSE 推送中心"]
    STATIC["静态资源<br/>web/dist"]
  end

  DB[("SQLite WAL<br/>~/.local/share/task-board/kanban.db")]

  SPA -->|"REST /api/*"| ROUTES
  SPA <-->|"SSE /api/events"| SSE
  ROUTES --> SERVICES
  SERVICES --> DB
  SERVICES --> SSE
  ROUTES --> STATIC
```

| 层 | 技术 |
| --- | --- |
| 后端 | Node.js ≥ 22、Fastify 5、SQLite（`node:sqlite`，WAL）、JWT Cookie、SSE、Pino |
| 前端 | React 19、Ant Design 6、TanStack Query、dnd-kit、dayjs、Zustand、Vite 8 |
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
├── docs/              # 方案文档、性能测试报告、演示视频、截图
├── server/            # Fastify 后端（TypeScript）
│   ├── src/
│   └── dist/          # 构建产物
├── web/               # React 前端（Vite）
│   ├── src/
│   └── dist/          # 构建产物（由后端托管）
├── .github/           # CI 与 Issue 模板
├── package.json       # workspace 根
└── README.md
```

## 常用脚本

| 命令 | 说明 |
| --- | --- |
| `npm run build` | 构建 server 与 web |
| `npm start` | 启动生产服务（`node server/dist/app.js`） |
| `npm run dev:server` | 构建并启动后端 |
| `npm run dev:web` | 启动前端开发服务 |

## 文档

- [任务看板方案](docs/任务看板方案.md)：架构、状态机、串行依赖、接口、部署与运维
- [性能测试报告](docs/性能测试报告.md)：并发压测结果与调优记录
- [演示视频](docs/demo-video/output/任务看板快速上手.mp4)：快速上手演示

## Roadmap

- [x] 任务/阶段串行依赖与阻塞派生
- [x] 工作台 / 看板 / 日历 / 甘特四视图
- [x] SSE 实时同步与通知中心
- [x] 管理员全量视图
- [ ] Docker / Compose 一键部署
- [ ] 单元测试与 E2E 覆盖
- [ ] 国际化（i18n）

## 贡献

欢迎提交 Issue 与 Pull Request，详见 [贡献指南](CONTRIBUTING.md)。

## License

[MIT](LICENSE) © 2026 Liu
