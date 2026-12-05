# dsh-plugin-sync

给 DeepSeek Harness（DSH）用的 **双端同步** 插件：在左边栏多一个「双端同步」按钮，把**鱼社存档**打包、校验后放进中转盘，另一台机器再收下来，实现 **一条鱼、一份记忆、两台机器手动交接**。

> 一句话：**只管「鱼社那条鱼的数据」，不管插件本身，也不管别的插件的数据。**

## 它同步什么

只同步一个目录：`~/.dsh/storages/dsh-yushe`（鱼社存档），共 **19 个文件**：

| 内容 | 文件 |
| --- | --- |
| 鱼池 / 当前这条鱼 | `pond.json`、`life/fish-*.json` |
| 鱼社内部的记忆 | `memory/fish-*.json`、`memory/fish-*.prev.json` |
| 日记 / 周记 / 草稿 | `drafts.json` |
| 足迹、看过的内容 | `footprints.json`、`seen-fish-*.json`、`probes.jsonl`、`roam/probe-*/*` |
| 零花钱、上网习惯、提示 | `allowance.json`、`habits.json`、`tips.json`、`official.json` |
| B站 互动缓存 | `bili/<uid>/acts.json`、`dms.json`、`inbox.json`、`bili-read.json` |

**不含** `bili_credential.json`（B站 登录凭证）——凭证是设备级的，每台自己扫码登录，不跟着包走。

## 它不同步什么

| 东西 | 位置 | 为什么不跟着走 |
| --- | --- | --- |
| DSH 长期记忆（memory-evolve 那套） | `~/.dsh/memories` | 属于 DSH 本体，不在鱼社存档里 |
| 插件本体（鱼社、大飞鱼、moony…） | `profiles/*/node_modules` | 插件走 GitHub 安装，不靠存档搬 |
| 大飞鱼接 QQ 的设置 | `~/.dsh/dsh-dafeiyu/user-settings.json` | 属于 QQ 侧配置 |
| QQ 网关（NapCat 那套）配置 | `~/.dsh/qq-moony/config.json` | 同上，且含密钥 |
| 聊天会话记录 | `~/.dsh/sessions` | 设备本地 |
| B站 登录凭证 | `bili_credential.json` | 设备级，各扫各的 |

## 跟哪些插件有关系

本插件不依赖它们运行，但它们是「鱼社这套体验」的邻居，分工如下：

- **dsh-plugin-yushe（鱼社）** —— 本插件同步的**就是它的存档**。鱼社负责养鱼，本插件负责把鱼搬走。
- **dsh-memory-evolve** —— 管 DSH 的长期记忆（`~/.dsh/memories`）。**不跟包走**，换机器后记忆是另一份。
- **dsh-dafeiyu（大飞鱼接 QQ）** / **dsh-qq-moony（QQ 网关）** —— 让鱼在 QQ 里说话。配置**不跟包走**，两台各自配。
- **其他插件**（宠物、壁纸引擎等）—— 与本插件无关。

所以：**插件从 GitHub 装，数据用本插件搬**，两边各管一段。

## 安装

```bash
dsh plugin install ./dsh-plugin-sync-0.1.1.tgz
```

或在 DSH 的「插件」页面选择本地 tgz 安装。装完刷新页面（F5 即可，不用重启 DSH），左边栏会出现「双端同步」。

## 用法（四步）

1. **两端都点「开始连接」**，等状态变成「已连接」——同步进程只在搬运时才跑，平时不占电。
2. 在「你现在用的那台」点 **导出到中转盘**。
3. 在「你要接手的那台」，先在鱼社里让鱼「歇着」，再点 **从中转盘恢复**。
4. 搬完点 **断开**，同步停掉；交接完成前别两边同时开鱼社。

两台机器不能同时养同一条鱼——所以用「导出 / 恢复」来交接，而不是实时同步。

连接状态怎么看：`未连接` = 同步进程没跑；`本机已开，等另一台` = 本机起来了、对面还没点；`已连接` = 两边握手成功，可以搬包了。下面还会列出对端 ID 和它在不在线。

## 目录

| 内容 | 位置 |
| --- | --- |
| 本机存档 | `~/.dsh/storages/dsh-yushe` |
| 中转盘 | `~/.dsh/sync-transit` |
| 备份 | `~/.dsh/sync-backup` |

包是 **tar.gz 里套 `manifest.json` + `payload/`**，`manifest.json` 带每个文件的 sha256，恢复前逐个校验；恢复前自动备份，可回滚。

## 平台

- Windows 与 Linux 通用（打包核心是 Node，跨平台）
- 客户端是 DSH Web 插件（左边栏入口 + 页面）

## 版本

- **0.1.5** — 修 0.1.4 的 package.json 被写成带 BOM（Node 解析失败、插件不加载）；其余同 0.1.4
- 0.1.4 — 连接/断开（插件自己起停同步进程，不用常开）；Windows 下自动找 portable 版 Syncthing；修掉日志句柄没关的警告
- 0.1.3 — 加「连接」区块：两端点「开始连接」握手，状态显示已连接/等另一台
- 0.1.1 — 加「刷新」按钮、最后刷新时间、包没到时的提示
- 0.1.2 — 说明补全（同步范围、相关插件分工）
- 0.1.0 — 首版：导出 / 恢复 / 校验 / 回滚

## License

MIT
