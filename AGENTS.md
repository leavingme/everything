# 恒泰企业共享库存开发约定

本文件适用于恒泰 Inventory 共享版的开发、测试和交付。其他应用遵循各自目录的约定。

## 开发工作区

- 在 `jp-node` 的 `/home/ubuntu/workspace/hengtai-everything` 开发，使用 `codex/inventory-zh-cn` 分支。Inventory 源码位于 `src/inventory`。
- 开始前运行 `git status --short --branch`，确认分支与现有改动。后续改动和验证在 `jp-node` 完成。
- 简体中文和共享库存功能在同一分支维护。`codex/inventory-shared` 是本次合并的来源分支。
- `~/hengtai-puter-pilot` 是生产部署目录。发布前核对构建提交、目标版本、验证范围和回滚方案。生产部署、数据迁移、提交或推送须有对应的用户指令。

## 共享库存规则

- 员工用各自的飞书账号登录，同一恒泰租户共用一套商品、仓库、库存、订单、流水和图片。开发阶段使用独立测试数据库，恒泰租户内成员可读写。
- 服务端通过 Puter 验证 Inventory 应用令牌，再从已验证的飞书绑定确定操作者和租户。读写、图片和审计接口都校验租户。客户端传入的角色、操作者或租户不能作为授权依据。
- 库存多集合变更、幂等编号和审计记录应在同一事务内处理。并发冲突应返回错误并保持库存一致。每次变更须保留真实操作人和服务端时间。
- 后续按人分配权限时，沿用服务端权限入口。修改权限时同步验证读、写、图片和审计接口。
- 共享版使用同源 `/api/shared-inventory/*`。禁止 Service Worker 缓存该接口。共享写入需要在线，跨账号读取最新数据通过刷新完成。
- 测试账号和模拟令牌只用于绑定回环地址的开发预览。正式数据库、环境配置、飞书或 Puter 密钥、令牌、日志、构建产物和依赖目录不得进入 Git。

## 构建和验证

使用 Node.js 24。已验证的容器镜像为 `node:24.14.1-bookworm-slim`。进入 `src/inventory`，按锁文件安装依赖。

```sh
npm ci --no-audit --no-fund
npm test -- --maxWorkers=2 --testTimeout=20000
npm run build
npm run build:shared
```

- 普通构建使用上游 Puter SDK，共享构建使用恒泰 SDK。修改构建配置后，分别检查产物中的 SDK 入口。
- 运行 `npm run dev:shared` 进行本地回环预览。用两个同租户测试账号核对读写、库存和操作人，并用外部租户及未登录请求检查拒绝行为。共享 API 通过 `npm run serve:shared` 启动，部署环境负责提供私有数据库和 Puter 配置。
- 库存变更应验证并发扣减、重复提交、失败回滚和跨账号刷新。正式数据迁移前确认权威来源和备份。交付前执行 `git diff --check`，核对测试和构建结果。

## 飞书文档

- [飞书多维表格 1](https://hkhthair.feishu.cn/base/TvExboqz7a3JPssl2cZcHfDunYe?from=from_copylink)
- [飞书多维表格 2](https://hkhthair.feishu.cn/base/FIpeb8BPeaeGhAsVihRcYp5pnpc?from=from_copylink)
- [飞书知识库页面 1](https://hkhthair.feishu.cn/wiki/QruYwoul1il30FkoRKXcY4oAnkd?from=from_copylink)
- [飞书知识库页面 2](https://hkhthair.feishu.cn/wiki/YVo2wSNRaiPfvKkVBVZciG7fn1f?from=from_copylink)
- [飞书多维表格 3](https://hkhthair.feishu.cn/base/HNsgblcN3a10yes2ooQcb4kgn4d?from=from_copylink)
