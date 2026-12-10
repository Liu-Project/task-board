# 贡献指南

感谢你对任务看板的关注！欢迎提交 Issue 与 Pull Request。

## 开发环境

- Node.js ≥ 22（SQLite 使用内置 `node:sqlite`）
- npm ≥ 10（npm workspaces）

```bash
npm install
npm run dev:server   # 构建并启动后端（默认 8067）
npm run dev:web      # Vite 前端开发服务
```

## 提交 Issue

- Bug 报告请附：复现步骤、期望行为、实际行为、运行环境（OS / Node.js 版本 / 浏览器）
- 功能建议请说明使用场景与期望效果
- 提交前请先搜索是否已有相同 Issue

## 提交 Pull Request

1. Fork 仓库并从 `master` 创建分支：`feat/xxx`、`fix/xxx`、`docs/xxx`
2. 保持提交信息清晰（推荐 [Conventional Commits](https://www.conventionalcommits.org/)）
3. 提交前确保构建通过：

```bash
npm run build
```

4. PR 描述中说明变更动机、实现方式与验证结果；涉及 UI 的变更请附截图
5. 一个 PR 只做一件事，避免混合无关改动

## 代码规范

- TypeScript 严格模式，禁止 `any` 滥用
- 后端业务逻辑集中在 `server/src/taskService.ts` 等服务层，路由层只做参数校验
- 前端状态色统一取自 `web/src/taskStatus.ts`，不要散落硬编码
- 数据库变更需同步更新 `docs/任务看板方案.md` 的数据模型章节

## 行为准则

- 尊重他人，对事不对人
- 不提交任何真实用户数据、密钥或内部敏感信息
