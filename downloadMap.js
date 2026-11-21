/**
 * 瓦片下载队列模块
 * 职责：维护待下载链接队列，按固定间隔串行下载瓦片并保存到本地 org/ 目录。
 * 设计要点：
 *   1. 串行下载 + 固定间隔，对瓦片服务器友好（避免并发风暴）；
 *   2. 「本地保存路径」与「远端 URL 格式」解耦：远端可以是路径式（OSM）、
 *      查询参数式（高德）或 z/y/x 顺序（ArcGIS），本地一律按请求路径保存；
 *   3. 按目标文件去重，同一瓦片只下载一次，多个等待者共享同一次下载；
 *   4. 支持「等待回调」：HTTP 请求可挂起等待，下载完成立刻拿到文件路径回吐图片，
 *      页面无需刷新即可显示新瓦片；
 *   5. 失败自动重试（上限 MAX_RETRY 次），超限丢弃并通知等待者，队列永不卡死。
 */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

// ==================== 配置常量 ====================
/** 下载轮询间隔（毫秒），即相邻两次下载之间的最小间隔 */
const POLL_INTERVAL = 1000;
/** 单条链接最大尝试次数，超过则丢弃该链接 */
const MAX_RETRY = 3;
/** 单条链接下载超时时间（毫秒），防止僵尸请求卡死队列 */
const DOWNLOAD_TIMEOUT = 30000;

// ==================== 内部状态 ====================
/** 项目根目录（统一把 Windows 反斜杠切换为正斜杠） */
const hostdir = __dirname.replace(/\\/g, '/');

/**
 * 待下载队列，元素结构：
 * { url: string, tilePath: string, retry: number, waiters: Function[] }
 * waiters：等待该瓦片下载结果的回调（err, filePath），由 HTTP 请求方登记
 */
const queue = [];
/** 队列去重集合（以本地保存路径为键，与 queue 保持同步） */
const queuedPaths = new Set();
/** 下载定时器句柄 */
let timer = null;

// ==================== 工具函数 ====================

/**
 * 递归创建目录（改用 Node 内置 recursive 选项）
 * @param {string} dirPath 目录绝对路径
 */
function mkdirSync(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

/**
 * 根据瓦片的本地保存路径计算绝对路径，并限制在项目目录内（防路径穿越）
 * @param {string} tilePath 瓦片本地保存路径（如 /org/7/103/51.png）
 * @returns {{ dirPath: string, filePath: string }|null} 越界或非法返回 null
 */
function resolveLocal(tilePath) {
  const target = path.normalize(path.join(hostdir, tilePath));
  // 校验前缀：结果必须在项目目录之内
  if (target !== hostdir && !target.startsWith(hostdir + path.sep)) {
    return null;
  }
  return {
    dirPath: path.dirname(target),
    filePath: target,
  };
}

/**
 * 通知任务的全部等待者（下载成功 / 最终失败时各调用一次）
 * 回调抛错不影响其它等待者与队列运行
 * @param {{waiters:Function[]}} task 队列任务
 * @param {Error|null} err 失败原因，成功为 null
 * @param {string} [filePath] 成功时的瓦片绝对路径
 */
function notifyWaiters(task, err, filePath) {
  const waiters = task.waiters.splice(0); // 取出并清空，保证只通知一次
  for (const done of waiters) {
    try {
      done(err, filePath);
    } catch (e) {
      console.error('等待回调执行异常:', e.message);
    }
  }
}

/**
 * 将瓦片加入下载队列；若同名瓦片已在队列则只登记回调共享下载
 * @param {string} url 瓦片完整远端链接（任意格式）
 * @param {string} tilePath 瓦片本地保存路径（与浏览器请求路径一致，如 /org/7/103/51.png）
 * @param {Function} [onDone] 下载结果回调 (err, filePath) => void，可选
 */
function joinDownloadQueue(url, tilePath, onDone) {
  const done = typeof onDone === 'function' ? onDone : null;

  // 去重：同一瓦片已在下载流程中，只登记回调，不重复入队
  const existing = queue.find((task) => task.tilePath === tilePath);
  if (existing) {
    if (done) existing.waiters.push(done);
    return;
  }

  queuedPaths.add(tilePath);
  queue.push({ url, tilePath, retry: 0, waiters: done ? [done] : [] });
}

/**
 * 将任务从队列移除（按对象身份查找，异步回调中也安全）
 * @param {{url:string,tilePath:string,retry:number}} task 队列任务
 */
function removeTask(task) {
  const index = queue.indexOf(task);
  if (index !== -1) queue.splice(index, 1);
}

/**
 * 调度下一次下载（每次只调度一个定时器，避免叠加）
 */
function scheduleNext() {
  if (timer) clearTimeout(timer);
  timer = setTimeout(downloadNext, POLL_INTERVAL);
}

/**
 * 下载失败处理：重试（挪到队尾）或超限丢弃
 * 无论哪种情况队列都会继续前进，不会出现「队头卡死、后续链接无法下载」的问题
 * @param {{url:string,tilePath:string,retry:number}} task 队列任务
 * @param {string} reason 失败原因（日志用）
 */
function handleFailure(task, reason) {
  removeTask(task);
  task.retry += 1;
  if (task.retry >= MAX_RETRY) {
    queuedPaths.delete(task.tilePath);
    console.log(`${task.url} 下载失败（${reason}），已尝试 ${task.retry} 次，放弃该链接`);
    // 最终失败：通知等待者（HTTP 方据此回退为 202，客户端可稍后重试）
    notifyWaiters(task, new Error(reason));
  } else {
    queue.push(task); // 挪到队尾重试，避免队头阻塞
    console.log(`${task.url} 下载失败（${reason}），将排到队尾进行第 ${task.retry} 次重试`);
  }
  scheduleNext();
}

// ==================== 下载逻辑 ====================

/**
 * 发起瓦片下载并写入本地文件
 * 单次请求同时完成「下载 + 进度统计 + 落盘」，不重复下载
 * @param {{url:string,tilePath:string,retry:number}} task 队列任务
 * @param {{dirPath:string,filePath:string}} paths 本地保存路径
 */
function fetchTile(task, paths) {
  const client = task.url.startsWith('https') ? https : http;
  let totalLength = 0;

  const request = client.get(task.url, (res) => {
    // 非 200（如 404/403）视为失败，走重试逻辑
    if (res.statusCode !== 200) {
      res.resume(); // 丢弃响应体，释放连接
      handleFailure(task, `HTTP ${res.statusCode}`);
      return;
    }

    const writeStream = fs.createWriteStream(paths.filePath);
    // 统计实际写入的字节数（真实流量）
    res.on('data', (chunk) => {
      totalLength += chunk.length;
    });
    res.pipe(writeStream);

    writeStream.on('close', () => {
      removeTask(task);
      queuedPaths.delete(task.tilePath);
      console.log(
        `${task.url} [${(totalLength / 1024).toFixed(1)}KB] 下载完毕，还剩 ${queue.length} 条链接`,
      );
      // 下载成功：立刻通知等待者回吐图片，页面无需刷新即显示
      notifyWaiters(task, null, paths.filePath);
      scheduleNext();
    });
    writeStream.on('error', (err) => {
      handleFailure(task, err.message);
    });
  });

  // 网络异常（DNS 失败、连接被拒等）
  request.on('error', (err) => {
    handleFailure(task, err.message);
  });
  // 兜底超时：强制中断长时间无响应的请求
  request.setTimeout(DOWNLOAD_TIMEOUT, () => {
    request.destroy(new Error('下载超时'));
  });
}

/**
 * 下载队列头部任务（串行，同一时刻只下载一条）
 */
function downloadNext() {
  if (!queue.length) {
    scheduleNext(); // 队列为空时继续轮询等待新任务
    return;
  }

  const task = queue[0];
  const paths = resolveLocal(task.tilePath);

  // 保存路径越界 / 非法：直接丢弃并放行队列
  if (!paths) {
    removeTask(task);
    queuedPaths.delete(task.tilePath);
    console.log(`${task.tilePath} 保存路径非法，已丢弃`);
    notifyWaiters(task, new Error('保存路径非法'));
    scheduleNext();
    return;
  }

  // 本地已存在（可能由并发请求触发过一次下载）：直接出队并按成功通知
  if (fs.existsSync(paths.filePath)) {
    removeTask(task);
    queuedPaths.delete(task.tilePath);
    console.log(`${task.tilePath} 本地已存在，跳过下载`);
    notifyWaiters(task, null, paths.filePath);
    scheduleNext();
    return;
  }

  try {
    mkdirSync(paths.dirPath);
    fetchTile(task, paths);
  } catch (err) {
    // 同步异常（如创建目录失败）也走重试逻辑，保证队列继续前进
    handleFailure(task, err.message);
  }
}

// 模块加载即启动下载循环
downloadNext();

module.exports = { joinDownloadQueue };
