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

### 4. 平时什么都不跑
没有后台常驻、没有定时任务。你不点，它不干活。

点「开始连接」才拉起 Syncthing；十分钟没人管，自己断开。

### 5. 覆盖之前先备份
恢复会盖掉本机的存档，所以每次覆盖前自动留 3 份备份，出事能倒回去。

### 6. 别把网盘当中转盘
中转盘路径可以改，但目录名里出现 OneDrive / 坚果云 / 百度网盘 / Dropbox / iCloud / 微云 / 阿里云盘 / 夸克 / 天翼云 / 115 会直接警告：
同步软件在网盘目录里写文件容易打架，丢的往往是存档。

---

## 安装

### 方式一：插件市场
在 DSH 的插件市场里搜索 **双端接力** 或 `dsh-plugin-sync`。

### 方式二：命令行

```bash
dsh plugin install dsh-plugin-sync
```

### 方式三：本地包
下载 Release 里的 `dsh-plugin-sync-0.2.5.tgz`，然后在插件管理里安装本地包。

装完**重启一次 DSH**（宿主侧的改动需要重启才生效）。

---

## 怎么用（四步）

1. **两边都装这个插件**，各开一次「配对」，互相确认设备。
2. 在**要发出去的那台**点「导出」——把鱼打包进中转盘。
3. 等 Syncthing 把包送到对面（中转盘里能看到新包即可）。
4. 在**要接手的那台**点「恢复」——解包覆盖，然后打开鱼社。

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
```

Syncthing 的位置和 API key 从 `~/.dsh/sync-plugin.json` 读，不写死在代码里。

---

## 设计上的几个取舍

**为什么手动，不实时？**
实时同步活数据，等于两台机器同时往一个文件里写——迟早撕开。打包是原子的：要么搬成功，要么原样不动。

**为什么用 Syncthing，不用网盘？**
Syncthing 是点对点直连，不经过第三方服务器；网盘客户端会锁文件、会冲突合并，不适合放存档。

**为什么不做「两端同时在线」的自动切换？**
主人明确要求：不搞后台，不搞自动启停。工具只在你说搬的时候搬。

---

## 常见问题

**Q：两边都开着鱼社，会乱吗？**
会。这个插件不拦你——它只负责搬。建议一次只在一台设备上养鱼。

**Q：包越来越大？**
包只含存档和记忆，不含会话原始记录（那玩意儿上兆）。默认保留最近 5 个包，自动清旧的。

**Q：搬过去以后 QQ 那边还是不认识我？**
先确认两边的 `memoryBridge` 都开着，并且 QQ 工作区路径对得上。

---

## English (short)

**dsh-plugin-sync** packages a DSH "fish" — its save data, long-term memory, and persona — and moves it between two devices through a peer-to-peer transit folder (Syncthing). Transfers are manual by design: nothing runs in the background. Restores are backed up automatically. A memory bridge injects the fish's up-to-date memory into QQ sessions each turn, so both sides share one memory without any timer or watcher process.

---

## 版本

当前 **0.2.5**。变更见 [CHANGELOG.md](./CHANGELOG.md)。

## 许可

MIT
