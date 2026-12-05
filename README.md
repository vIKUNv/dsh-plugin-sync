# dsh-plugin-sync

给 DeepSeek Harness（DSH）用的「双端同步」插件：在左边栏多一个 **双端同步** 按钮，把「这台机器的鱼社存档」打包、校验后放进中转盘，另一台机器再把它收下来，实现 **一条鱼、一份记忆、两台机器手动交接**。

## 它做什么

- **导出到中转盘**：把本机鱼社存档（`~/.dsh/storages/dsh-yushe`）打包成 `yushe-<时间>.tar.gz` + 校验文件，放进中转盘。只读，不改本机数据。
- **从中转盘恢复**：拿中转盘里最新的包覆盖本机存档，覆盖前自动备份，可回滚。
- 包与包之间靠 **Syncthing** 自动走网络同步，不需要数据线。

## 安装

需要 DSH 已装好并能启动。插件是标准 DSH bundle（`dsh.bundle.patch` + `dsh.client`）。

```bash
# 从 release 里的 tgz 安装
dsh plugin install ./dsh-plugin-sync-0.1.1.tgz
```

或在 DSH 的「插件」页面选择本地 tgz 安装。装完刷新页面，左边栏会出现「双端同步」。

## 用法（四步）

1. 在「你现在用的那台」点 **导出到中转盘**。
2. 等包同步到另一台（两边 Syncthing 都开着，同一 WiFi 下几秒）。
3. 在「你要接手的那台」，先在鱼社里让鱼「歇着」，再点 **从中转盘恢复**。
4. 接手的那台成为活的；原来那台把鱼社停掉（或让鱼歇着），别两边同时开。

## 目录

| 内容 | 位置 |
| --- | --- |
| 本机存档 | `~/.dsh/storages/dsh-yushe` |
| 中转盘 | `~/.dsh/sync-transit` |
| 备份 | `~/.dsh/sync-backup` |

包是 **tar.gz 里套 `manifest.json` + `payload/`**，`manifest.json` 里带每个文件的 sha256，恢复前逐个校验。

## 平台

- Windows 与 Linux 通用（打包核心是 Node，跨平台）
- 客户端是 DSH Web 插件（左边栏入口 + 页面）

## 版本

- 0.1.1 — 加「刷新」按钮、最后刷新时间、包没到时的提示
- 0.1.0 — 首版：导出 / 恢复 / 校验 / 回滚

## License

MIT
