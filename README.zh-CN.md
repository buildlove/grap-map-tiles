# grap-map-tiles · Node 瓦片爬取与离线静态地图服务

![node](https://img.shields.io/badge/node-%3E%3D12-brightgreen.svg)
![license](https://img.shields.io/badge/license-MIT-blue.svg)

[English](./README.md) | **简体中文**

由于很多时候需要在封闭的环境下使用地图底图，写了一个**按需爬取在线地图瓦片、并以静态服务方式提供底图**的简单程序。浏览器（Leaflet）请求瓦片 → 本地有则直接返回，没有则自动排队下载，下载完成立刻显示并缓存到本地。

> 默认瓦片源为**高德地图**（国内网络可达），通过 URL 模板可一键切换 OpenStreetMap / ArcGIS 等任意瓦片服务（见「配置说明」）。

## 用户操作流程

1. **打开页面**：项目根目录执行 `npm run dev` 启动服务后，浏览器访问 `http://localhost:3000/`（或直接打开 `client/index.html`）
2. **在页面上滚动鼠标**：滚轮缩放、按住拖动平移，浏览到的区域自动触发瓦片请求
3. **查看 Node 控制台**：观察下载任务实时日志（瓦片链接 / 大小 / 剩余队列数），下载完成的瓦片**立刻显示在页面上（无需刷新）**

## 演示

![image](./images/image.png)

## 工作原理

| 模块 | 职责 |
| --- | --- |
| `app.js` | 静态瓦片服务：接收 `/org/{z}/{x}/{y}.png` 请求；本地存在 → 二进制流返回；不存在 → 加入下载队列并挂起响应，下载完成**立刻回吐图片（页面自动显示，无需刷新）**，失败 / 超时才回退 `202` |
| `downloadMap.js` | 下载队列：串行下载（每条间隔 1 秒，对瓦片服务器友好），保存到 `org/{z}/{x}/{y}.png`；自动去重（多个请求共享一次下载）、失败重试（3 次后丢弃并通知等待方），队列永不卡死 |

流程：

```
Leaflet 请求瓦片 ──► app.js 查本地 org/ 目录
                      ├─ 命中 ──► 立刻返回图片流
                      └─ 未命中 ─► 入下载队列并挂起等待
                                    └─► downloadMap.js 每秒串行下载一条，落盘 org/
                                          └─► 下载完成立刻回吐图片（页面自动显示，无需刷新）
```

## 快速开始

**环境要求**：Node.js >= 12（推荐 14 / 16 / 18）

```bash
# 1. 安装依赖（执行目录：项目根目录；当前零依赖，此步仅初始化）
npm install

# 2. 启动瓦片服务（默认端口 3000）
npm run dev        # 等价于 node app.js

# 3. 浏览器打开演示页面
#    方式一（推荐）：访问 http://localhost:3000/
#    方式二：直接打开 client/index.html
```

打开后在地图上滚动鼠标滚轮缩放：首次浏览的区域瓦片会被逐个下载到本地 `org/` 目录并**自动显示（无需刷新页面）**，之后即使断网，已下载区域仍可正常浏览。

## 目录结构

```
├── app.js               # 瓦片静态服务入口（端口 / 瓦片源 / 存储目录配置常量在文件顶部）
├── downloadMap.js       # 瓦片下载队列（串行下载 + 去重 + 重试）
├── client/
│   └── index.html       # Leaflet 演示页面（指向本地瓦片服务）
├── org/                 # 本地瓦片库（z/x/y.png，按需累积；仅 0-5 层入库）
├── images/
│   └── image.png        # 演示截图
└── package.json
```

## 配置说明

| 配置项 | 位置 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `PORT` | `app.js` 顶部常量 / `PORT` 环境变量 | `3000` | 服务监听端口（环境变量优先） |
| `TILE_URL_TEMPLATE` | `app.js` 顶部常量 | 高德矢量瓦片 | 在线瓦片 URL 模板（`{z}`/`{x}`/`{y}` 占位符），文件内附 OSM / ArcGIS 备选模板 |
| `TILE_DIR` | `app.js` / `downloadMap.js` | `org/` | 本地瓦片存储目录 |
| `POLL_INTERVAL` | `downloadMap.js` 顶部常量 | `1000` | 下载间隔（毫秒） |
| `MAX_RETRY` | `downloadMap.js` 顶部常量 | `3` | 单条链接最大尝试次数，超限丢弃 |

## 客户端说明

- `client/index.html` 使用 [Leaflet](https://leafletjs.com/) 加载本地瓦片服务：`http://localhost:3000/org/{z}/{x}/{y}.png`
- ⚠️ **离线 / 封闭环境**：页面当前通过 unpkg CDN 引入 Leaflet 1.3.4，断网时需把 `leaflet.css` / `leaflet.js` 下载到本地并改 `<link>` / `<script>` 引用路径
- 当前默认高德瓦片，页面已标注 `© 高德地图`；更换瓦片源时请同步修改 `client/index.html` 中的 `attribution` 并遵守对应数据源条款

## 已知约束与合规提示

- 默认高德瓦片为 **GCJ02 坐标系**，与 OSM 的 WGS84 存在几百米偏移（演示无感，精确定位需坐标转换）
- 各瓦片源均有使用条款（高德开放平台条款 / [OSM 瓦片政策](https://operations.osmfoundation.org/policies/tiles/)），本项目仅适合**学习 / 演示 / 小范围内网使用**；正式或大规模离线场景请**自建瓦片服务**或采购商用授权瓦片数据
- 瓦片按需增量下载，全图层级爬取请自行控制频率与范围

## 常见问题

| 问题 | 处理 |
| --- | --- |
| 端口被占用 | 修改 `app.js` 顶部 `PORT` 常量，`client/index.html` 中瓦片地址的端口同步修改 |
| 首次浏览的区域瓦片空白 | 正常现象：瓦片按队列逐张下载，下载完成自动显示（无需刷新）；控制台会打印下载进度 |
| `org/` 目录越来越大 | 属正常缓存累积；`.gitignore` 已默认屏蔽 6 层及以上瓦片入库（仅提交 0-5 层小比例尺底图） |
| 想换其它瓦片源 | 修改 `app.js` 顶部 `TILE_URL_TEMPLATE`（文件内附高德 / OSM / ArcGIS 三个模板示例），注意坐标系差异（WGS84 / GCJ02 / CGCS2000）与 URL 顺序（ArcGIS 为 z/y/x） |

## 地图相关（经验笔记）

- ArcGIS 官方使用插件 dojo.js 来接入地图底图，dojo.js 和 require.js 有冲突
- ArcGIS 工具分为制作底图的客户端 ArcMap、图层服务器 ArcGIS Server
- ArcMap 在发布服务时一定要设置好参数，不然 Leaflet 不能接入底图
- Leaflet 有相当多的接口和插件来制作地图工具；由于 Leaflet 没有自己的图层服务器，都是接入第三方图层，在一些场景下会有限制，比如地图旋转角度

## License

[MIT](./package.json)
