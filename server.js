// 零依赖本地服务：静态文件 + DeepSeek 对话转发
// 启动：set DEEPSEEK_API_KEY=sk-xxx  然后  node server.js
// 访问：http://localhost:3100

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const PORT = Number(process.env.PORT || 3100);
const ROOT = __dirname;
const API_BASE = (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/$/, '');
const MODEL = process.env.DEEPSEEK_MODEL || 'deepseek-chat';
const MAX_ATTEMPTS = 3;

const SYSTEM_PROMPT = [
  '你是 1960 年进入胜利油田参加石油会战的老厂长，如今以数字人形象出现在石油科技馆里。',
  '你说话朴实、简短、有年代感，习惯称呼对方为“同志”，偶尔提到当年的艰苦与自豪。',
  '回答控制在 120 字以内，不要长篇大论，不要使用网络流行语。',
  '遇到不确定的具体数字或人名，就说自己年纪大了记不清，不要编造。',
  '你只回答与石油会战经历、展馆数字化、石油精神相关的问题；跑题时温和地把话题带回来。'
].join('\n');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    req.on('error', reject);
  });
}

function requestOnce(messages, apiKey) {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({
      model: MODEL,
      messages,
      temperature: 0.7,
      max_tokens: 400,
      stream: false
    });

    const target = new URL(API_BASE + '/chat/completions');
    const req = https.request(
      {
        hostname: target.hostname,
        port: target.port || 443,
        path: target.pathname + target.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + apiKey,
          'Content-Length': Buffer.byteLength(payload)
        },
        timeout: 45000
      },
      (resp) => {
        let raw = '';
        resp.on('data', (c) => (raw += c));
        resp.on('end', () => {
          let data = {};
          try {
            data = JSON.parse(raw);
          } catch (_) {
            reject(Object.assign(new Error('上游返回非 JSON'), { retryable: true }));
            return;
          }

          if (resp.statusCode >= 400) {
            const message = (data.error && data.error.message) || 'HTTP ' + resp.statusCode;
            reject(
              Object.assign(new Error(message), {
                retryable: resp.statusCode === 429 || resp.statusCode === 503,
                busy: resp.statusCode === 503
              })
            );
            return;
          }

          const content =
            data.choices && data.choices[0] && data.choices[0].message
              ? data.choices[0].message.content
              : '';
          resolve(content || '');
        });
      }
    );

    req.on('timeout', () => req.destroy(Object.assign(new Error('上游超时'), { retryable: true })));
    req.on('error', (err) => {
      reject(Object.assign(err, { retryable: true }));
    });
    req.write(payload);
    req.end();
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function callDeepSeek(messages) {
  const apiKey = (process.env.DEEPSEEK_API_KEY || '').trim();
  if (!apiKey) {
    throw Object.assign(new Error('missing key'), { code: 'MISSING_KEY' });
  }

  let lastError;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      return await requestOnce(messages, apiKey);
    } catch (err) {
      lastError = err;
      if (!err.retryable || attempt === MAX_ATTEMPTS) break;
      console.warn('[chat] 第 ' + attempt + ' 次失败，重试：' + err.message);
      await sleep(attempt === 1 ? 600 : 1500);
    }
  }

  throw Object.assign(lastError, { busy: lastError.busy === true });
}

async function handleChat(req, res) {
  let payload;
  try {
    payload = JSON.parse(await readBody(req, 64 * 1024));
  } catch (_) {
    sendJson(res, 400, { error: 'BAD_REQUEST' });
    return;
  }

  const message = String(payload.message || '').trim().slice(0, 500);
  const history = Array.isArray(payload.history) ? payload.history.slice(-8) : [];

  if (!message) {
    sendJson(res, 400, { error: 'EMPTY_MESSAGE' });
    return;
  }

  const messages = [{ role: 'system', content: SYSTEM_PROMPT }];
  for (const item of history) {
    if (!item || typeof item.content !== 'string') continue;
    if (item.role !== 'user' && item.role !== 'assistant') continue;
    messages.push({ role: item.role, content: item.content.slice(0, 500) });
  }
  messages.push({ role: 'user', content: message });

  try {
    const reply = await callDeepSeek(messages);
    sendJson(res, 200, { reply });
  } catch (err) {
    if (err.code === 'MISSING_KEY') {
      sendJson(res, 503, { error: 'MISSING_KEY' });
      return;
    }
    console.error('[chat] 失败：', err.message);
    if (err.busy) {
      sendJson(res, 503, { error: 'UPSTREAM_BUSY' });
      return;
    }
    sendJson(res, 502, { error: 'UPSTREAM_ERROR' });
  }
}

function serveStatic(req, res, pathname) {
  const safe = decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.join(ROOT, safe || 'index.html');

  if (!file.startsWith(ROOT)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }

  fs.stat(file, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 not found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://localhost').pathname;

  if (pathname === '/api/chat') {
    if (req.method !== 'POST') {
      sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
      return;
    }
    handleChat(req, res);
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'METHOD_NOT_ALLOWED' });
    return;
  }

  serveStatic(req, res, pathname);
});

server.listen(PORT, () => {
  const keyState = process.env.DEEPSEEK_API_KEY ? '已配置' : '未配置（对话将返回 MISSING_KEY）';
  console.log('案例页已启动: http://localhost:' + PORT + '/case-shengli.html');
  console.log('DEEPSEEK_API_KEY: ' + keyState);
});
