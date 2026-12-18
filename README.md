# 双端接力 · dsh-plugin-sync

> 两台设备，一条鱼。把鱼社存档、她的记忆和「聊过些什么」打包搬到另一台机器；不搬的时候，两边也记得同一份事。

这是 [DeepSeek Harness](https://github.com/deepseek-ai) 的一个插件。适用于这样一种处境：**她只活在你的一台设备上，但那台设备不总是你能用的那台。**

手机在手上、电脑在桌上；出差、断电、重装系统——你需要的是把她**整个搬过去**，而不是重新养一遍。

---

## 它能做什么

### 1. 把「她」整个搬到另一台设备
鱼社存档（她的生活、心情、日记）、记忆（经历 / 认识 / 让记的事 / 周记）、人设文本，打成一个包，经中转盘传到另一台，解包覆盖。

搬完，对面那条鱼还是她：记得你生日，记得上周写了什么周记，记得昨天被谁点了赞。

### 2. 记忆是一起走的
很多人备份只备「存档」，结果搬到新机器上，鱼还记得怎么撒娇，却忘了跟谁撒过娇。

这个插件默认把**记忆**一起装进包里（`~/.dsh/memories`），因为那才是「她经历过什么」。

### 3. 两边记得同一份（记忆互通）
鱼社这边的她记下一件事，QQ 那边的她**下一句话就知道**。

实现上不写中间文件、不定时、不常驻：在她拼系统提示词的那一刻，现读她的记忆并注入。只在 QQ 的工作区生效，鱼社这边不会重复。

（这一条需要配置文件里保持 `memoryBridge.enabled: true`，默认就是开的。）

### 4. 看图桥：发来的图，她先看清再开口
QQ 那边发来带图的消息时，用同一套视觉模型先把图描述一遍，再把描述塞进她这一轮的上下文——
她开口前就知道图里是账单、是猫还是表情包，不会凭字面瞎猜。

（`imageBridge.enabled` 可关；失败就静默当没图，不影响回复。0.2.6 起）

### 5. 附加目录：自建表情库也能跟着走
包里除了鱼社存档 + 记忆，还可以带上你自己建的文件夹——界面上叫「附加目录」。
比如自己的表情库：在「双端接力 → 附加目录」里加一行「标签 + 本机路径」，两边标签写一样，导出/恢复时整目录跟着走（恢复前自动备份）。0.2.9 起。

**注意**：官方表情包插件 `dsh-nekowhale-stickers` 那 286 张（大肥鱼、大肥鱼和 GPT 娘）是它自己联网下载、增量更新的，**不用**也不会被这个插件搬——两边各装一次那个插件就行。

### 6. 平时什么都不跑
没有后台常驻、没有定时任务。你不点，它不干活。

点「开始连接」才拉起 Syncthing；十分钟没人管，自己断开。打开「双端接力」这一页时，状态每 1 秒自动刷新，离开这一页或窗口切到后台就停。（0.2.7 起）

### 7. 恢复之前能选包，覆盖之前先备份
中转盘里所有包都会列出来，默认选最新，可点圆点换任意一个；确认框里写明包名、打包时间、来源、是否比本机旧；旧包二次确认后恢复的仍是所选那个。

「搬鱼」区域里有个「**自动选择最新**」开关（默认开）：出现新的最新包（比如刚点完导出）时，选中项会自动切到最新；关掉后，选中哪个就是哪个（只有选中的包被清理掉了才回落到最新）。

恢复会盖掉本机的存档，所以每次覆盖前自动留 3 份备份，出事能倒回去。

### 8. 别把网盘当中转盘
中转盘路径可以改，但目录名里出现 OneDrive / 坚果云 / 百度网盘 / Dropbox / iCloud / 微云 / 阿里云盘 / 夸克 / 天翼云 / 115 会直接警告：
同步软件在网盘目录里写文件容易打架，丢的往往是存档。

---

## 用自己的图当表情（自建表情库）

官方表情包插件只认它自己联网下发的两套（`dsh-nekowhale-stickers`，市场里搜「大肥鱼表情包」）；它的「自选表情」是从**自带图库**里挑和开关，**不是加新图**。
想让她发你自己的图，走这条路：

1. **建一个自己的文件夹**，随手放哪都行，比如 `~/.dsh/fish-gallery`（名字随意，下文以 fish-gallery 为例）。
2. **把图交给她**：在聊天里把图发过去，跟她说「把这张图加到我的表情库里，情绪是 xxx」——
   让 AI 帮你把图存进那个文件夹，起个好认的名字（文件名带情绪/场景词，比如 `摸摸头-开心.gif`），记清是干嘛用的。
3. **聊天时直接发本地文件**：QQ 机器人发图走 `qqbot_send_file`（本地文件），她按名字/情绪去那个文件夹里挑。
4. **换设备也带着走**：在「双端接力 → 附加目录」里加一行——
   - 标签填 `fish-gallery`（两台设备要一样，字母/数字/下划线/连字符）
   - 路径填这个文件夹在本机的完整路径（手机上比如 `/root/.dsh/fish-gallery`）
   然后照常「导出 → 传到另一台 → 恢复」，这个文件夹就会整个跟过去。

一台设备上加了图、另一台没有也没关系：导出前把两边都配上同名标签，导出方的目录会被打进包，恢复方会被换成本机同名目录（换之前备份 3 份）。

---

## 安装

### 方式一：插件市场
在 DSH 的插件市场里搜索 **双端接力** 或 `dsh-plugin-sync`。

### 方式二：命令行

```bash
dsh plugin install dsh-plugin-sync
```

### 方式三：本地包
下载 Release 里的 `dsh-plugin-sync-0.2.9.tgz`，然后在插件管理里安装本地包。

装完**重启一次 DSH**（宿主侧的改动需要重启才生效）。

---

## 怎么用（四步）

1. **两边都装这个插件**，各开一次「配对」，互相确认设备。
2. 在**要发出去的那台**点「导出」——把鱼打包进中转盘。
3. 等 Syncthing 把包送到对面（中转盘里能看到新包即可）。
4. 在**要接手的那台**点「恢复」——先选包，再解包覆盖，然后打开鱼社。

包的列表会标「来自哪台机器」「比本机新还是旧」，比本机旧的会拦一下，防止手滑用旧包盖新存档。

---

## 配置

`cordis.patch.yml` 里可以调：

```yaml
- id: dsh-sync
  config:
    # 中转盘位置（也可以在界面里改）
    transit: C:\Users\你\.dsh\sync-transit
    # 闲置多久自动断开（毫秒），0 = 不断开
    idleStopMs: 600000
    # 记忆互通
    memoryBridge:
      enabled: true
      workspace: C:\Users\你\.dsh-qqbot\workspace
      file: C:\Users\你\.dsh\storages\dsh-yushe\memory\fish-xxx.json
    # 看图桥
    imageBridge:
      enabled: true
      provider: deepseek-account
      model: deepseek-flash
```

附加目录、保留个数、中转盘路径存在 `~/.dsh/sync-work/settings.json`，界面里改就行。
Syncthing 的位置和 API key 从 `~/.dsh/sync-plugin.json` 读，不写死在代码里。

---

## 设计上的几个取舍

**为什么手动，不实时？**
实时同步活数据，等于两台机器同时往一个文件里写——迟早撕开。打包是原子的：要么搬成功，要么原样不动。

**为什么用 Syncthing，不用网盘？**
Syncthing 是点对点直连，不经过第三方服务器；网盘客户端会锁文件、会冲突合并，不适合放存档。

**为什么不做「两端同时在线」的自动切换？**
不搞后台，不搞自动启停。工具只在你说搬的时候搬。

---

## 常见问题

**Q：两边都开着鱼社，会乱吗？**
会。这个插件不拦你——它只负责搬。建议一次只在一台设备上养鱼。

**Q：包越来越大？**
包只含存档、记忆和你在附加目录里加的文件夹，不含会话原始记录（那玩意儿上兆）。默认保留最近 5 个包，自动清旧的。

**Q：搬过去以后 QQ 那边还是不认识我？**
先确认两边的 `memoryBridge` 都开着，并且 QQ 工作区路径对得上。

**Q：官方表情包要同步吗？**
不用。装 `dsh-nekowhale-stickers` 插件就行，图是它自己联网下的。只有你自建的表情库（如 fish-gallery）才需要走「附加目录」。

---

## English (short)

**dsh-plugin-sync** packages a DSH "fish" — its save data, long-term memory, and persona — and moves it between two devices through a peer-to-peer transit folder (Syncthing). Transfers are manual by design: nothing runs in the background. Restores are backed up automatically and you can pick which package to restore. A memory bridge injects the fish's up-to-date memory into QQ sessions each turn, and an image bridge describes incoming QQ images before she answers. Custom folders (e.g. your own sticker gallery) can ride along via "extra folders" with matching labels on both devices; the official sticker plugin's own packs are downloaded by that plugin and are not carried here.

---

## 版本

当前 **0.2.9**。变更见 [CHANGELOG.md](./CHANGELOG.md)。

## 许可

MIT
