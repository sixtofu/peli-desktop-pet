# Peli Desktop Pet

独立运行的系统级 Peli 桌宠，与 DeepSeek Harness（DSH）通过官方审批事件与受控导航通道协作。

## 功能

### 桌宠窗口

- 透明、无边框、始终置顶的独立 Electron 窗口
- DSH 主窗口最小化或被其他应用遮挡时仍显示
- 按住角色拖动，位置持久化
- **精确交互面**：常态窗口紧贴 Peli；原生鼠标接管范围是“角色 alpha 轮廓 + 当前可见面板/菜单按钮”的并集，其余透明位置直接透传到后面的应用
- Peli v5 去高光 SVG Rig 与实时骨骼动画
- 鼠标视线追踪、减少动态效果支持
- 菜单栏常驻：隐藏宠物窗口后图标仍在；默认不占用程序坞
- 系统托盘菜单：显示/隐藏、打开/关闭面板、始终置顶、开机自动启动、程序坞显示、重置位置、退出

### 驻留与自启

Peli 是菜单栏常驻应用：

- **默认不显示程序坞图标**，只占据菜单栏一个位置（可在托盘菜单里用「在程序坞中显示」打开）
- **开机自动启动**通过用户级 LaunchAgent 实现，路径：

  ```
  ~/Library/LaunchAgents/com.peli.desktoppet.plist
  ```

  它直接指向运行 Peli 的 Electron 可执行文件和本目录，因此未打包运行时也能正确自启。托盘菜单里的「开机自动启动」可以随时开关，关闭会同时卸载 launchd 任务并删除该文件。

> 注意：macOS 菜单栏空间不足时，系统会隐藏部分状态项。这是系统行为，应用无法强制固定位置；可以按住 ⌘ 拖动图标调整顺序，或减少其他菜单栏项目。

### 交互

| 操作 | 行为 |
| --- | --- |
| 单击 | 与 Peli 互动（打招呼动画 + 短气泡） |
| 双击 | 打开/关闭 Peli 面板 |
| 按住拖动 | 移动桌宠，不触发点击 |
| 右键 | 扇形快捷菜单（小/中/大尺寸、语音占位、隐藏宠物） |

语音功能按需求屏蔽：菜单保留占位并标注“暂未开放”，不申请麦克风，也不播放音频。

### Peli 面板

两个页签，最多各 5 条：

- **待处理**：等待审批的 DSH 请求，可直接“允许 / 拒绝”
- **最近会话**：最近活跃的 5 个 DSH 会话（标题、工作区、运行状态），点击后切换 DSH 到该会话并唤起主窗口

### 与 DSH 的协作

- **审批**：作为 owner answering client 连接 `/api/remote.mux`，接收官方 `approval/request` waterfall，回传 `allowed-once` 或 `rejected`。危险命令仍按 DSH 策略逐次确认。
- **导航**：向 Host 写入一次性导航请求，DSH 页面内的客户端调用官方 `uiWorkspace.openSession(sessionId)`。
- **认证**：使用 DSH 一次性 launch token 换取 HttpOnly、SameSite=Strict 的 API Cookie；凭据不进入渲染进程。

### 显示优先级

模态互斥：右键菜单 > Agent 面板 > 气泡。菜单或面板打开时气泡不显示。

气泡分级（高优先级不会被低优先级覆盖）：审批 4 > 错误 3 > 完成 2 > 活动 1 > 通知 0。

动画分级：错误锁 5s > 待审批 > 拖动方向 > 一次性动画 > Agent 运行 > 空闲。

## 安装

```bash
git clone <this-repo>
cd peli-desktop-pet
npm install
```

`npm install` 会下载 Electron 44（约 100 MB）与 `ws`。

### 安装 DSH 桥插件

审批与“最近会话”跳转依赖仓库内的 [`bridge/`](bridge/) 目录：

```bash
# macOS / Linux（Windows 用 profile 实际路径）
dsh plugin install "file://$PWD/bridge"
```

也可以在 **DSH → 插件 → 添加插件** 中选择 `bridge/` 目录。安装后重启 Peli，让它重新读取配对文件。

详细说明与安全边界见 [bridge/README.md](bridge/README.md)。

## 启动

```bash
npm start
```

前置条件：

- 已安装 DSH，且桥插件已启用；
- 首次启动时 DSH 需处于运行状态，匹配对文件才会存在。

## 依赖

- `ws` 8.21.3：与 DSH 的 Remote mux 通信
- Electron 44.7.0（devDependency）：桌面窗口运行时

## 目录结构

```
main.cjs          主进程：窗口、托盘、布局、审批流、导航请求
preload.cjs       contextBridge 白名单（无 ipcRenderer 裸暴露）
pet.html          桌宠页面：动画状态机、面板、扇形菜单、显示优先级
peli-rig.js       Peli v5 去高光 SVG Rig 与 pose() 动画引擎
autostart.cjs          开机自启：生成并加载用户 LaunchAgent
trayTemplate.png       托盘图标（18px，macOS 模板图）
trayTemplate@2x.png    托盘图标 2x（36px，Retina）
trayTemplate.svg       托盘图标矢量源文件
protocol-test.cjs 审批载荷与面板上限的回归测试
bridge/           DSH 插件：安全配对 + 受控导航路由
```

## 测试

```bash
npm test
```

## 已知边界

- 审批事件遵循 DSH 的 first-wins：若 DSH 内置审批卡片先作答，Peli 会收到 cancel 并撤下条目。
- 权限模式为 `never`（完全权限）时 DSH 在分发前直接拒绝，Peli 不会收到审批事件。
- 语音功能未实现。
- 打包、签名、自动更新未包含。
