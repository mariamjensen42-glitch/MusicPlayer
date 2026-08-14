# Local Music Player

一个基于 **Tauri 2** + **React 19** + **TypeScript** 构建的桌面端本地音乐播放器。支持扫描本地音频文件目录、解析内嵌元数据（封面/艺术家/专辑/歌词）、播放列表管理、播放队列、多种播放模式，以及内嵌 DeepSeek AI 聊天助手。

## 项目主页

产品介绍页位于 `docs/index.html`，已发布在 GitHub Pages（本仓库 Settings → Pages → Deploy from a branch → `main` 分支 `/docs` 目录）：

- 线上地址：`https://<your-username>.github.io/MusicPlayer/`
- 本地预览：直接用浏览器打开 `docs/index.html` 即可

## 功能特性

- **本地音频扫描** — 选择文件夹，自动递归扫描 mp3、flac、wav、ogg 等主流格式，并提取 ID3/Vorbis 标签
- **封面与歌词** — 自动提取内嵌专辑封面/艺术家/专辑信息；支持同目录 `.lrc` 歌词文件
- **播放列表** — 创建、重命名、删除播放列表，拖拽排序；支持按艺术家、专辑、文件夹分组浏览
- **播放队列** — 即点即播的待播队列，支持增删清空
- **播放模式** — 顺序播放、随机播放、单曲循环
- **全屏播放** — 全屏播放页面，支持歌词跟随与字号调节
- **播放统计** — 自动记录每首歌曲的播放次数，首页展示"最常播放"推荐
- **AI 聊天** — 内嵌 DeepSeek 多轮对话助手（需配置 API Key）
- **深色主题** — Spotify 风格 UI，自适应封面色彩渲染

## 技术栈

| 层级 | 技术 |
|------|------|
| 桌面框架 | [Tauri 2](https://v2.tauri.app/) |
| 前端 | React 19 + TypeScript 5.8 |
| 构建工具 | Vite 7 |
| 包管理器 | pnpm |
| Rust 音频解析 | [lofty](https://github.com/Serial-ATA/lofty-rs) (元数据) + [walkdir](https://github.com/BurntSushi/walkdir) (文件遍历) |
| HTTP 客户端 (Rust) | [reqwest](https://github.com/seanmonstar/reqwest) |
| AI 模型 | DeepSeek Chat API |

## 环境要求

- [Rust](https://www.rust-lang.org/tools/install) >= 1.77
- [Node.js](https://nodejs.org/) >= 18
- [pnpm](https://pnpm.io/installation) >= 8
- Windows 10+ / macOS 11+ / Linux（Tauri 2 支持的平台）
- [VS Code](https://code.visualstudio.com/)（推荐）+ [Tauri 插件](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer)

## 安装与运行

### 1. 克隆项目

```bash
git clone <your-repo-url>
cd testapp
```

### 2. 安装前端依赖

```bash
pnpm install
```

### 3. 配置 AI 聊天（可选）

如果不需要 AI 聊天功能，可跳过此步骤。否则：

```bash
cp .env.example .env
```

编辑 `.env` 文件，填入你的 DeepSeek API Key：

```env
DEEPSEEK_API_KEY=sk-your-actual-key
DEEPSEEK_MODEL=deepseek-chat
```

`DEEPSEEK_MODEL` 可选，默认使用 `deepseek-chat`。可通过 [DeepSeek 开放平台](https://platform.deepseek.com/) 获取 API Key。

### 4. 启动开发模式

```bash
pnpm tauri dev
```

第一次运行会编译 Rust 后端，可能需要数分钟。之后启动即可热更新。

### 5. 构建生产版本

```bash
pnpm tauri build
```

构建产物位于 `src-tauri/target/release/bundle/`。

## 使用说明

### 导入本地音乐

1. 打开应用，点击左侧 **"你的音乐"** 导航
2. 点击 **"扫描文件夹"**，选择存放音乐的文件夹
3. 应用会递归扫描该目录，提取每首歌曲的元数据（封面、艺术家、专辑等）
4. 也可点击 **"添加音乐"**，手动选择单个或多个音频文件

### 播放音乐

- 在首页或歌曲列表中**点击任意行**即可播放
- 底部播放栏提供播放/暂停、上一首/下一首、进度条拖动、音量调节
- 点击底部正在播放区域可展开**全屏播放模式**，歌词会跟随进度高亮

### 播放列表管理

- 左侧 **"播放列表"** 区域点击 `+` 创建新列表
- 选择某个列表后，歌曲行会出现排序按钮和移出列表按钮
- **双击播放列表名称**可重命名

### 搜索与浏览

- **搜索页**：输入关键词实时过滤歌曲
- **你的音乐页**：支持按全部/艺术家/专辑/文件夹四种视图浏览

### 队列与播放模式

- 歌曲行点击 `+` 按钮添加到播放队列
- 播放控制栏按钮：随机播放 / 顺序播放 / 单曲循环

### 歌词支持

将 `.lrc` 歌词文件放在歌曲同目录下，文件名与歌曲相同即可自动识别。如果音频文件内嵌了歌词标签，也会自动读取。

## 项目结构

```
testapp/
├── index.html              # Vite 入口 HTML
├── package.json            # 前端依赖与脚本
├── vite.config.ts          # Vite 配置
├── tsconfig.json           # TypeScript 配置
├── .env.example            # 环境变量模板
├── public/                 # 静态资源
├── src/                    # 前端源码
│   ├── main.tsx            # React 入口
│   ├── App.tsx             # 根组件
│   ├── App.css
│   └── components/
│       ├── MusicPlayer.tsx  # 主播放器组件
│       ├── MusicPlayer.css  # 播放器样式
│       ├── LyricsView.tsx   # 歌词展示组件
│       ├── ArtistsAlbumsView.tsx  # 艺术家/专辑分组视图
│       ├── GroupTrackList.tsx     # 分组歌曲列表
│       ├── AIChat.tsx       # AI 聊天组件
│       ├── AIChat.css
│       ├── icons.tsx        # SVG 图标
│       ├── types.ts         # TypeScript 类型定义
│       └── utils.ts         # 工具函数
└── src-tauri/              # Tauri / Rust 后端
    ├── Cargo.toml           # Rust 依赖
    ├── tauri.conf.json      # Tauri 配置
    └── src/
        ├── main.rs          # Rust 入口
        └── lib.rs           # 核心逻辑：音频扫描、DeepSeek 集成
```

## 贡献指南

欢迎提交 Issue 和 Pull Request！

### 开发流程

1. **Fork 本仓库**并克隆到本地
2. 创建功能分支：`git checkout -b feat/your-feature`
3. 按照上方安装步骤配置开发环境
4. 修改代码，确保 `pnpm tauri dev` 正常运行
5. 提交前运行 `pnpm build` 验证 TypeScript 编译通过
6. 提交 PR，描述清楚改动内容和原因

### 代码规范

- 使用项目已有的 ESLint/Prettier 配置（如有）
- TypeScript 严格模式已开启，请勿引入 `any` 类型绕过检查
- Rust 代码运行 `cargo fmt` 和 `cargo clippy` 确保风格一致
- 组件放在 `src/components/` 下，文件名使用 PascalCase
- 提交信息遵循 [Conventional Commits](https://www.conventionalcommits.org/) 规范

### 调试提示

- 开发模式下 Vite Dev Server 运行在 `localhost:1420`，可通过浏览器直接访问前端部分
- Rust 后端日志可通过 `tauri dev` 的终端输出查看
- 音频元数据解析失败不会阻断扫描流程，查看终端日志定位具体文件

## License

MIT
