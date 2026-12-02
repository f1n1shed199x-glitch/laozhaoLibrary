/**
 * Standalone Archival-Editorial Test Console UI served directly by the isolated Worker.
 * - Zero external fonts, zero external CDN scripts, zero CDP/token exposure
 * - Supports live clickable remote browser viewport, password-redacted typing,
 *   scrolling, navigation, Cookie/LocalStorage snapshot testing, and Markdown telemetry export
 */

export function renderLabHtml(requiresAccessKey: boolean): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Cloudflare Browser Run 独立可行性测试实验室</title>
  <style>
    :root {
      --bg: #FAF8F4;
      --surface: #FFFFFF;
      --surface-alt: #F5F2EB;
      --border: #E6E1D8;
      --ink: #1C1917;
      --ink-muted: #57534E;
      --ink-subtle: #78716C;
      --accent: #1E3A5F;
      --accent-hover: #162C49;
      --ok: #15803D;
      --warn: #B45309;
      --danger: #991B1B;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      background: var(--bg);
      color: var(--ink);
      line-height: 1.5;
    }
    header {
      background: var(--surface);
      border-bottom: 1px solid var(--border);
      padding: 14px 20px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    h1 {
      margin: 0;
      font-size: 18px;
      font-weight: 700;
      font-family: "Songti SC", "Noto Serif SC", Georgia, serif;
    }
    .sub { font-size: 12px; color: var(--ink-muted); margin-top: 2px; }
    main {
      max-width: 1440px;
      margin: 0 auto;
      padding: 18px 20px 40px;
      display: grid;
      grid-template-columns: 1fr 340px;
      gap: 18px;
      align-items: start;
    }
    @media (max-width: 1080px) {
      main { grid-template-columns: 1fr; }
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 14px 16px;
    }
    .stack { display: flex; flex-direction: column; gap: 14px; }
    .row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    input[type="text"], input[type="password"], select {
      height: 36px;
      padding: 0 10px;
      border: 1px solid #D6D0C4;
      border-radius: 6px;
      background: var(--bg);
      color: var(--ink);
      font-size: 13px;
    }
    input[type="text"]:focus, input[type="password"]:focus, select:focus {
      outline: none;
      border-color: var(--accent);
      background: #FFF;
    }
    .grow { flex: 1; min-width: 180px; }
    button {
      height: 36px;
      padding: 0 12px;
      border-radius: 6px;
      border: 1px solid #D6D0C4;
      background: var(--surface);
      color: var(--ink);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
    }
    button:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
    button:disabled { opacity: 0.45; cursor: not-allowed; }
    button.primary {
      background: var(--accent);
      border-color: var(--accent);
      color: #FFF;
    }
    button.primary:hover:not(:disabled) { background: var(--accent-hover); color: #FFF; }
    button.danger {
      border-color: #FECACA;
      color: var(--danger);
    }
    .viewport-wrap {
      border: 1px solid var(--border);
      border-radius: 6px;
      background: #EFECE6;
      min-height: 440px;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      position: relative;
    }
    .viewport-wrap img {
      display: block;
      width: 100%;
      height: auto;
      cursor: crosshair;
      user-select: none;
    }
    .empty-view {
      padding: 48px 20px;
      text-align: center;
      color: var(--ink-muted);
      font-size: 13px;
      max-width: 460px;
    }
    .kv {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 6px 10px;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }
    .kv dt { color: var(--ink-subtle); }
    .kv dd { margin: 0; font-weight: 600; text-align: right; font-family: ui-monospace, monospace; }
    .section-title {
      margin: 0 0 10px;
      font-size: 13px;
      font-weight: 700;
      color: var(--ink);
    }
    .notice {
      padding: 9px 12px;
      border-radius: 6px;
      background: #FFFBEB;
      border: 1px solid #FDE68A;
      color: #92400E;
      font-size: 12px;
    }
    .error-box {
      padding: 9px 12px;
      border-radius: 6px;
      background: #FEF2F2;
      border: 1px solid #FECACA;
      color: var(--danger);
      font-size: 12px;
    }
    .status-line {
      font-size: 12px;
      color: var(--ink-muted);
      font-variant-numeric: tabular-nums;
    }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    .log-list {
      margin: 0;
      padding: 0;
      list-style: none;
      max-height: 180px;
      overflow-y: auto;
      font-size: 11px;
      color: var(--ink-muted);
    }
    .log-list li {
      padding: 6px 0;
      border-top: 1px solid var(--border);
      word-break: break-word;
    }
    .check-label {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--ink-muted);
      cursor: pointer;
    }
    .hidden { display: none !important; }
  </style>
</head>
<body>
  <header>
    <div>
      <h1>Cloudflare Browser Run · 独立可行性测试原型</h1>
      <div class="sub">完全隔离于正式阅读器 · Per-User Durable Object 会话隔离 · 不暴露 Token / CDP / 原始 Cookie</div>
    </div>
    <div class="row">
      <span id="session-badge" class="status-line">状态：未启动</span>
      <button id="btn-export-md" type="button">导出测试报告 (Markdown)</button>
    </div>
  </header>

  <main>
    <div class="stack">
      ${
        requiresAccessKey
          ? `<section id="auth-card" class="card row">
              <strong style="font-size:12px;">访问口令：</strong>
              <input id="input-access-key" type="password" class="grow" placeholder="输入已配置的 LAB_ACCESS_KEY 才能启动云端浏览器" />
              <button id="btn-unlock" type="button" class="primary">验证口令</button>
            </section>`
          : ''
      }

      <!-- Session Lifecycle & URL Navigation -->
      <section class="card stack">
        <div class="row">
          <button id="btn-start" type="button" class="primary">启动云端浏览器会话</button>
          <button id="btn-close" type="button" class="danger" disabled>关闭并释放会话</button>
          <label class="check-label">
            <span>空闲自动释放：</span>
            <select id="select-keep-alive">
              <option value="120000">2 分钟</option>
              <option value="300000">5 分钟</option>
              <option value="600000" selected>10 分钟</option>
              <option value="1200000">20 分钟（官方上限）</option>
            </select>
          </label>
          <label class="check-label">
            <input id="chk-restore-on-start" type="checkbox" />
            <span>启动时自动恢复上次保存的 Cookie / LocalStorage 快照</span>
          </label>
        </div>

        <div class="row">
          <button id="btn-back" type="button" disabled>后退</button>
          <button id="btn-forward" type="button" disabled>前进</button>
          <button id="btn-reload" type="button" disabled>刷新</button>
          <input id="input-url" type="text" class="grow mono" value="https://zh.wikipedia.org/" placeholder="输入任意公开网站 URL，例如 https://example.com" />
          <button id="btn-go" type="button" class="primary" disabled>打开网页</button>
        </div>

        <div class="row">
          <input id="input-text" type="text" class="grow" placeholder="先点击下方网页中的输入框，再在此输入搜索词或文本" />
          <label class="check-label" title="勾选后按密码框隐藏且服务端日志不记录输入值">
            <input id="chk-sensitive" type="checkbox" />
            <span>敏感输入（密码）</span>
          </label>
          <button id="btn-type" type="button" disabled>发送文本</button>
          <button id="btn-type-enter" type="button" disabled>输入并回车</button>
          <button id="btn-scroll-up" type="button" disabled>上滚</button>
          <button id="btn-scroll-down" type="button" disabled>下滚</button>
          <button id="btn-snapshot" type="button" disabled>刷新画面</button>
        </div>

        <div id="notice-banner" class="notice hidden"></div>
        <div id="error-banner" class="error-box hidden"></div>

        <div class="row" style="justify-content:space-between;">
          <span id="page-meta" class="status-line">尚未加载页面（点击画面任意位置即可在云端浏览器中执行真实点击）</span>
          <span id="capture-meta" class="status-line mono"></span>
        </div>

        <div class="viewport-wrap">
          <div id="empty-viewport" class="empty-view">
            点击上方「启动云端浏览器会话」，然后输入任意公开网址点击「打开网页」。<br />
            页面渲染后，可直接点击截图中的搜索框、链接、按钮或分页进行真实交互测试。
          </div>
          <img id="remote-screen" class="hidden" alt="云端浏览器实时视图" />
        </div>
      </section>
    </div>

    <!-- Right Sidebar: State Isolation + Telemetry & Cost -->
    <aside class="stack">
      <section class="card stack">
        <h2 class="section-title">Cookie 与 LocalStorage 状态验证</h2>
        <p class="sub" style="margin:0;">仅展示脱敏数量与域名，不向前端回传任何完整 Cookie 值。</p>
        <dl class="kv">
          <dt>当前页 Origin</dt><dd id="st-origin">-</dd>
          <dt>Cookie 数量</dt><dd id="st-cookies">0</dd>
          <dt>含 HttpOnly Cookie</dt><dd id="st-httponly">否</dd>
          <dt>LocalStorage 键数</dt><dd id="st-ls">0</dd>
          <dt>已保存隔离快照</dt><dd id="st-snapshot">无</dd>
        </dl>
        <div id="st-domains" class="sub mono"></div>
        <div class="row">
          <button id="btn-save-state" type="button" disabled>保存状态快照</button>
          <button id="btn-restore-state" type="button" disabled>恢复快照</button>
          <button id="btn-clear-state" type="button">清空快照</button>
        </div>
      </section>

      <section class="card stack">
        <h2 class="section-title">实时耗时、并发与成本监控</h2>
        <dl class="kv">
          <dt>本次会话运行</dt><dd id="tm-active">0 s</dd>
          <dt>累计消耗时长</dt><dd id="tm-total">0 s</dd>
          <dt>冷启动耗时</dt><dd id="tm-cold">-</dd>
          <dt>Free 日额度占比 (10m)</dt><dd id="tm-free">0%</dd>
          <dt>Paid 估算费用 ($0.09/h)</dt><dd id="tm-cost">$0.00000</dd>
          <dt>启动 / 重连次数</dt><dd id="tm-launches">0 / 0</dd>
          <dt>页面加载 / 失败</dt><dd id="tm-loads">0 / 0</dd>
          <dt>交互操作次数</dt><dd id="tm-actions">0</dd>
          <dt>意外中断次数</dt><dd id="tm-drops">0</dd>
          <dt>预计自动释放</dt><dd id="tm-release">-</dd>
        </dl>
      </section>

      <section class="card stack">
        <h2 class="section-title">异常与释放日志（已脱敏）</h2>
        <ul id="error-log" class="log-list">
          <li>暂无错误记录</li>
        </ul>
      </section>
    </aside>
  </main>

  <script>
    (function () {
      let accessKey = '';
      let activeTelemetry = null;
      let activeStorage = null;
      let lastSnapshot = null;
      let busy = false;

      const $ = (id) => document.getElementById(id);
      const remoteScreen = $('remote-screen');
      const emptyViewport = $('empty-viewport');
      const noticeBanner = $('notice-banner');
      const errorBanner = $('error-banner');
      const inputText = $('input-text');
      const chkSensitive = $('chk-sensitive');

      chkSensitive.addEventListener('change', () => {
        inputText.type = chkSensitive.checked ? 'password' : 'text';
      });

      function setError(msg) {
        if (!msg) {
          errorBanner.classList.add('hidden');
          errorBanner.textContent = '';
          return;
        }
        errorBanner.textContent = msg;
        errorBanner.classList.remove('hidden');
      }

      function setNotice(msg) {
        if (!msg) {
          noticeBanner.classList.add('hidden');
          noticeBanner.textContent = '';
          return;
        }
        noticeBanner.textContent = msg;
        noticeBanner.classList.remove('hidden');
      }

      function formatDuration(ms) {
        const s = Math.floor((ms || 0) / 1000);
        const m = Math.floor(s / 60);
        const rem = s % 60;
        return m > 0 ? m + 'm ' + rem + 's' : rem + 's';
      }

      function updateControls() {
        const active = Boolean(activeTelemetry && activeTelemetry.sessionActive);
        $('session-badge').textContent = active ? '状态：云端浏览器运行中' : '状态：未启动';
        $('btn-start').disabled = busy || active;
        $('btn-close').disabled = busy || !active;
        $('btn-go').disabled = busy || !active;
        $('btn-back').disabled = busy || !active;
        $('btn-forward').disabled = busy || !active;
        $('btn-reload').disabled = busy || !active;
        $('btn-type').disabled = busy || !active;
        $('btn-type-enter').disabled = busy || !active;
        $('btn-scroll-up').disabled = busy || !active;
        $('btn-scroll-down').disabled = busy || !active;
        $('btn-snapshot').disabled = busy || !active;
        $('btn-save-state').disabled = busy || !active;
        $('btn-restore-state').disabled =
          busy || !active || !(activeStorage && activeStorage.hasSavedSnapshot);
      }

      function renderTelemetry(tm) {
        if (!tm) return;
        activeTelemetry = tm;
        $('tm-active').textContent = formatDuration(tm.activeRunMs);
        $('tm-total').textContent = formatDuration(tm.cumulativeRunMs);
        $('tm-cold').textContent = tm.coldStartMs != null ? tm.coldStartMs + ' ms' : '-';
        $('tm-free').textContent = tm.freeTierPercentUsed + '%';
        $('tm-cost').textContent = '$' + Number(tm.estimatedPaidCostUsd || 0).toFixed(5);
        $('tm-launches').textContent = tm.launchCount + ' / ' + tm.reconnectCount;
        $('tm-loads').textContent = tm.pageLoadCount + ' / ' + tm.pageLoadFailures;
        $('tm-actions').textContent = String(tm.actionCount);
        $('tm-drops').textContent = String(tm.unexpectedDrops);
        $('tm-release').textContent = tm.autoReleaseAt
          ? new Date(tm.autoReleaseAt).toLocaleTimeString('zh-CN')
          : '-';

        const logList = $('error-log');
        logList.textContent = '';
        if (!tm.recentErrors || tm.recentErrors.length === 0) {
          const li = document.createElement('li');
          li.textContent = '暂无错误记录';
          logList.appendChild(li);
        } else {
          for (const ev of tm.recentErrors) {
            const li = document.createElement('li');
            li.textContent =
              '[' + new Date(ev.timestamp).toLocaleTimeString('zh-CN') + '] ' +
              ev.action + ' (' + ev.code + '): ' + ev.message;
            logList.appendChild(li);
          }
        }
        updateControls();
      }

      function renderStorage(st) {
        if (!st) return;
        activeStorage = st;
        $('st-origin').textContent = st.origin || '-';
        $('st-cookies').textContent = String(st.cookieCount);
        $('st-httponly').textContent = st.hasHttpOnlyCookies ? '是' : '否';
        $('st-ls').textContent = String(st.localStorageCount);
        $('st-snapshot').textContent = st.hasSavedSnapshot
          ? st.savedSnapshotCookieCount + ' Cookies / ' + st.savedSnapshotLocalStorageCount + ' LS'
          : '无';
        $('st-domains').textContent =
          st.cookieDomains && st.cookieDomains.length > 0
            ? 'Cookie 域名：' + st.cookieDomains.join(', ')
            : '';
        updateControls();
      }

      function renderSnapshot(snap) {
        if (!snap) return;
        lastSnapshot = snap;
        remoteScreen.src = snap.screenshotDataUrl;
        remoteScreen.classList.remove('hidden');
        emptyViewport.classList.add('hidden');
        $('input-url').value = snap.url || $('input-url').value;
        $('page-meta').textContent =
          (snap.title || '未命名网页') +
          ' · 滚动 ' + snap.scrollY + '/' + snap.scrollHeight + 'px' +
          (snap.jsDetected ? ' · JS 正常执行' : '');
        $('capture-meta').textContent =
          '截图 ' + Math.round(snap.screenshotBytes / 1024) + ' KB · ' + snap.captureDurationMs + ' ms';
        setNotice(snap.notice);
        renderStorage(snap.storage);
        renderTelemetry(snap.telemetry);
      }

      async function api(path, method, body) {
        busy = true;
        updateControls();
        setError('');
        try {
          const headers = { 'accept': 'application/json' };
          if (body !== undefined) headers['content-type'] = 'application/json';
          if (accessKey) headers['x-lab-key'] = accessKey;
          const res = await fetch(path, {
            method,
            headers,
            credentials: 'same-origin',
            body: body !== undefined ? JSON.stringify(body) : undefined,
          });
          const data = await res.json();
          if (!res.ok || !data.ok) {
            if (data.telemetry) renderTelemetry(data.telemetry);
            throw new Error((data.error && data.error.message) || '请求失败 (HTTP ' + res.status + ')');
          }
          return data;
        } finally {
          busy = false;
          updateControls();
        }
      }

      const unlockBtn = $('btn-unlock');
      if (unlockBtn) {
        unlockBtn.addEventListener('click', async () => {
          accessKey = ($('input-access-key').value || '').trim();
          try {
            const data = await api('/api/lab/telemetry', 'GET');
            renderTelemetry(data.telemetry);
            renderStorage(data.storage);
            $('auth-card').classList.add('hidden');
          } catch (err) {
            setError(err.message);
          }
        });
      }

      $('btn-start').addEventListener('click', async () => {
        try {
          const data = await api('/api/lab/start', 'POST', {
            keepAliveMs: Number($('select-keep-alive').value),
            restoreSnapshot: $('chk-restore-on-start').checked,
            initialUrl: ($('input-url').value || '').trim() || undefined,
          });
          renderSnapshot(data.snapshot);
        } catch (err) {
          setError(err.message);
        }
      });

      $('btn-close').addEventListener('click', async () => {
        try {
          const data = await api('/api/lab/close', 'POST', {});
          remoteScreen.classList.add('hidden');
          emptyViewport.classList.remove('hidden');
          setNotice('');
          renderTelemetry(data.telemetry);
          renderStorage(data.storage);
        } catch (err) {
          setError(err.message);
        }
      });

      $('btn-go').addEventListener('click', async () => {
        try {
          const data = await api('/api/lab/navigate', 'POST', {
            url: ($('input-url').value || '').trim(),
          });
          renderSnapshot(data.snapshot);
        } catch (err) {
          setError(err.message);
        }
      });

      $('input-url').addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !$('btn-go').disabled) {
          $('btn-go').click();
        }
      });

      async function sendAction(payload) {
        try {
          const data = await api('/api/lab/action', 'POST', payload);
          renderSnapshot(data.snapshot);
        } catch (err) {
          setError(err.message);
        }
      }

      remoteScreen.addEventListener('click', (e) => {
        if (busy || !lastSnapshot) return;
        const rect = remoteScreen.getBoundingClientRect();
        const scaleX = lastSnapshot.viewportWidth / rect.width;
        const scaleY = lastSnapshot.viewportHeight / rect.height;
        const x = Math.round((e.clientX - rect.left) * scaleX);
        const y = Math.round((e.clientY - rect.top) * scaleY);
        sendAction({ type: 'click', x, y });
      });

      $('btn-type').addEventListener('click', () => {
        const text = inputText.value;
        if (!text) return;
        const sensitive = chkSensitive.checked;
        inputText.value = '';
        sendAction({ type: 'type', text, pressEnter: false, sensitive });
      });

      $('btn-type-enter').addEventListener('click', () => {
        const text = inputText.value;
        if (!text) return;
        const sensitive = chkSensitive.checked;
        inputText.value = '';
        sendAction({ type: 'type', text, pressEnter: true, sensitive });
      });

      $('btn-scroll-up').addEventListener('click', () => sendAction({ type: 'scroll', deltaY: -500 }));
      $('btn-scroll-down').addEventListener('click', () => sendAction({ type: 'scroll', deltaY: 500 }));
      $('btn-back').addEventListener('click', () => sendAction({ type: 'back' }));
      $('btn-forward').addEventListener('click', () => sendAction({ type: 'forward' }));
      $('btn-reload').addEventListener('click', () => sendAction({ type: 'reload' }));
      $('btn-snapshot').addEventListener('click', () => sendAction({ type: 'snapshot' }));

      $('btn-save-state').addEventListener('click', async () => {
        try {
          const data = await api('/api/lab/state', 'POST', { action: 'save-snapshot' });
          renderStorage(data.storage);
          renderTelemetry(data.telemetry);
          setNotice('已将当前会话 Cookie 与 LocalStorage 安全保存至本用户的隔离 Durable Object 存储。');
        } catch (err) {
          setError(err.message);
        }
      });

      $('btn-restore-state').addEventListener('click', async () => {
        try {
          const data = await api('/api/lab/state', 'POST', { action: 'restore-snapshot' });
          renderSnapshot(data.snapshot);
          setNotice('已恢复 Cookie 与 LocalStorage 快照并刷新当前页面。');
        } catch (err) {
          setError(err.message);
        }
      });

      $('btn-clear-state').addEventListener('click', async () => {
        try {
          const data = await api('/api/lab/state', 'POST', { action: 'clear-snapshot' });
          renderStorage(data.storage);
          setNotice('已清空已保存的状态快照。');
        } catch (err) {
          setError(err.message);
        }
      });

      $('btn-export-md').addEventListener('click', () => {
        const tm = activeTelemetry || {};
        const st = activeStorage || {};
        const md = [
          '# Cloudflare Browser Run 实测记录',
          '- 导出时间：' + new Date().toISOString(),
          '- 当前页面：' + (lastSnapshot ? lastSnapshot.url : '未打开'),
          '- 累计云端浏览器运行时间：' + formatDuration(tm.cumulativeRunMs || 0),
          '- 冷启动耗时：' + (tm.coldStartMs != null ? tm.coldStartMs + ' ms' : '-'),
          '- Free 套餐日额度占比（10 分钟/天）：' + (tm.freeTierPercentUsed || 0) + '%',
          '- Paid 套餐估算费用（$0.09/小时）：$' + Number(tm.estimatedPaidCostUsd || 0).toFixed(5),
          '- 启动次数 / 重连次数：' + (tm.launchCount || 0) + ' / ' + (tm.reconnectCount || 0),
          '- 页面加载 / 失败次数：' + (tm.pageLoadCount || 0) + ' / ' + (tm.pageLoadFailures || 0),
          '- 意外中断次数：' + (tm.unexpectedDrops || 0),
          '- 脱敏状态：Cookie ' + (st.cookieCount || 0) + ' 个，LocalStorage ' + (st.localStorageCount || 0) + ' 项',
        ].join('\\n');
        const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'cf-browser-run-test-log.md';
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });

      // Initial passive telemetry check if no access key is required
      if (!unlockBtn) {
        api('/api/lab/telemetry', 'GET')
          .then((data) => {
            renderTelemetry(data.telemetry);
            renderStorage(data.storage);
          })
          .catch(() => {});
      }

      // Refresh live runtime timer every 15s while active
      setInterval(() => {
        if (activeTelemetry && activeTelemetry.sessionActive && !busy) {
          api('/api/lab/telemetry', 'GET')
            .then((data) => {
              renderTelemetry(data.telemetry);
              renderStorage(data.storage);
            })
            .catch(() => {});
        }
      }, 15000);
    })();
  </script>
</body>
</html>`;
}
