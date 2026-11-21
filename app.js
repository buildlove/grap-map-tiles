/**
 * 静态瓦片地图服务入口
 * 工作流程：
 *   1. 浏览器（client/index.html 里的 Leaflet）请求 /org/{z}/{x}/{y}.png；
 *   2. 本地存在该瓦片 → 以二进制流返回；
 *   3. 本地不存在 → 按 URL 模板拼接在线瓦片链接加入下载队列，并挂起响应等待；
 *      下载完成立刻回吐图片（页面无需刷新即显示），下载失败 / 等待超时才回退 202。
 * 安全说明：所有文件路径经过清洗并限制在项目目录内，防止路径穿越读取任意文件。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { joinDownloadQueue } = require('./downloadMap.js');

// ==================== 配置常量 ====================
/** 服务监听端口（支持 PORT 环境变量覆盖，便于多实例调试） */
const PORT = Number(process.env.PORT) || 3000;
/**
 * 在线瓦片源 URL 模板：{z} {x} {y} 为占位符（y 不含扩展名），可换成任意瓦片服务
 *
 * 默认高德矢量瓦片：国内网络可达；GCJ02 坐标系（与 WGS84 有几百米偏移，演示无感）。
 * 其它可选模板：
 *   OpenStreetMap（WGS84，官方源在境内网络常被 DNS 污染不可达）：
 *     https://b.tile.openstreetmap.org/{z}/{x}/{y}.png
 *   ArcGIS 世界街道图（WGS84，注意官方接口是 z/y/x 顺序，模板里体现）：
 *     https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}
 */
const TILE_URL_TEMPLATE =
  'https://webrd01.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}';
/** 客户端演示页绝对路径 */
const CLIENT_PAGE = path.join(__dirname, 'client', 'index.html');
/** 等待瓦片下载完成的最长时间（毫秒），超时回退 202 响应，防止请求无限挂起 */
const WAIT_TIMEOUT = 120000;

/** 图片扩展名 → Content-Type 映射 */
const IMAGE_TYPES = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
};

// ==================== 工具函数 ====================

/**
 * 判断请求路径是否为图片资源
 * @param {string} pathname 请求路径（如 /org/7/103/51.png）
 * @returns {boolean} 是否为受支持的图片格式
 */
function isImagePathname(pathname) {
  const ext = path.extname(pathname).slice(1).toLowerCase();
  return Object.prototype.hasOwnProperty.call(IMAGE_TYPES, ext);
}

/**
 * 安全地把请求路径映射为本地文件路径
 * 限制：解析结果必须位于项目目录内，否则视为路径穿越攻击返回 null
 * @param {string} pathname 请求路径
 * @returns {string|null} 合法返回绝对路径，越界返回 null
 */
function resolveLocalPath(pathname) {
  const target = path.normalize(path.join(__dirname, pathname));
  // 校验前缀：target 必须在项目目录之内（含子目录）
  if (target !== __dirname && !target.startsWith(__dirname + path.sep)) {
    return null;
  }
  return target;
}

/**
 * 按 URL 模板拼接在线瓦片链接
 * @param {string} z 层级
 * @param {string} x 列号
 * @param {string} y 行号（不含扩展名）
 * @returns {string} 瓦片完整链接
 */
function buildTileUrl(z, x, y) {
  return TILE_URL_TEMPLATE.replace('{z}', z).replace('{x}', x).replace('{y}', y);
}

/**
 * 以二进制流返回图片文件（带 Content-Type）
 * @param {import('http').ServerResponse} response 响应对象
 * @param {string} filePath 图片绝对路径
 */
function sendImage(response, filePath) {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  response.writeHead(200, {
    'Content-Type': IMAGE_TYPES[ext] || 'application/octet-stream',
  });
  const stream = fs.createReadStream(filePath);
  // 读取异常（文件中途被删等）：结束响应，避免请求悬挂
  stream.on('error', (err) => {
    console.error(`读取瓦片失败: ${filePath} -> ${err.message}`);
    response.end();
  });
  stream.pipe(response);
}

/**
 * 发送 JSON 响应
 * @param {import('http').ServerResponse} response 响应对象
 * @param {number} statusCode HTTP 状态码
 * @param {Object} body 响应体对象
 */
function sendJson(response, statusCode, body) {
  response.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

// ==================== 服务主流程 ====================

http
  .createServer((request, response) => {
    // 解析并解码请求路径（非法编码直接返回 400）
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    } catch (err) {
      sendJson(response, 400, { code: 400, message: '请求路径非法' });
      return;
    }

    // 根路径返回客户端演示页
    if (pathname === '/') {
      fs.readFile(CLIENT_PAGE, 'utf8', (err, html) => {
        if (err) {
          sendJson(response, 500, { code: 500, message: '演示页读取失败' });
          return;
        }
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        response.end(html);
      });
      return;
    }

    // 图片请求：本地命中返回瓦片，未命中入下载队列
    if (isImagePathname(pathname)) {
      const localPath = resolveLocalPath(pathname);
      // 路径穿越拦截（如 /org/..%2f..%2fsecret.png）
      if (!localPath) {
        sendJson(response, 403, { code: 403, message: '禁止访问项目目录之外的文件' });
        return;
      }

      fs.stat(localPath, (err, stats) => {
        if (!err && stats.isFile()) {
          // 本地已有瓦片：直接返回图片流
          sendImage(response, localPath);
          return;
        }

        // 本地缺失：解析 z/x/y，加入下载队列并挂起响应等待下载结果
        // 约定：请求路径为 /org/{z}/{x}/{y}.png，取最后三段
        const segs = pathname.split('/').filter(Boolean);
        if (segs.length < 4) {
          sendJson(response, 202, { code: 202, message: '瓦片路径不合法，无法下载' });
          return;
        }
        const z = segs[segs.length - 3];
        const x = segs[segs.length - 2];
        // y 去掉图片扩展名，扩展名由 URL 模板自带（OSM 模板含 .png，高德模板不需要）
        const y = segs[segs.length - 1].split('.')[0];

        // 挂起响应等待下载：成功立刻回吐图片（页面无需刷新即显示）；
        // 失败 / 超时回退 202，客户端可稍后重试
        let settled = false;
        const waitTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          sendJson(response, 202, { code: 202, message: '瓦片仍在下载中，请稍后刷新重试' });
        }, WAIT_TIMEOUT);
        // 远端 URL 与本地保存路径解耦：本地始终按请求路径保存
        joinDownloadQueue(buildTileUrl(z, x, y), pathname, (err, filePath) => {
          if (settled) return;
          settled = true;
          clearTimeout(waitTimer);
          if (!err && filePath) {
            sendImage(response, filePath);
          } else {
            sendJson(response, 202, { code: 202, message: '瓦片下载失败，请稍后刷新重试' });
          }
        });
      });
      return;
    }

    // 其它路径统一 404（避免请求悬挂）
    sendJson(response, 404, { code: 404, message: '资源不存在' });
  })
  .listen(PORT, () => {
    console.log('[grap-map-tiles] 瓦片服务已启动');
    console.log(`[grap-map-tiles] 演示页面: http://127.0.0.1:${PORT}/ （或直接打开 client/index.html）`);
  });
