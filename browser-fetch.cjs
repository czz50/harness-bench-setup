#!/usr/bin/env node
/*
 * Generic browser fetch using the already-installed playwright-core + local Edge.
 * Uses a dedicated persistent profile (default: ~/.dsh/bench-browser-profile).
 * Cookies never get printed.
 *
 *   node browser-fetch.cjs fetch <url> [--wait-ms 6000] [--max-chars 20000]
 *        [--screenshot out.png] [--html-out out.html] [--headed]
 *        [--cookie-file cookies.txt|storage.json] [--profile dir]
 *   node browser-fetch.cjs login <url> [--wait-secs 600] [--profile dir]
 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const PW = path.join(__dirname, 'vendor', 'dsh-zhihu-reader-main', 'node_modules', 'playwright-core');
const { chromium } = require(PW);
const DEFAULT_PROFILE = path.join(os.homedir(), '.dsh', 'bench-browser-profile');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HELP = `browser-fetch — real Edge (Playwright) with persistent login profile

Usage:
  browser-fetch.cmd fetch <url> [options]
  browser-fetch.cmd login <url> [--wait-secs 600] [--profile <dir>]

Fetch options:
  --wait-ms <n>         extra wait after DOM load (default 6000)
  --timeout-ms <n>      navigation timeout (default 30000)
  --max-chars <n>       max characters returned in text (default 20000)
  --screenshot <path>   save viewport screenshot
  --full-page           use with --screenshot for full-page capture
  --html-out <path>     save rendered HTML
  --grep <terms>       comma-separated OR terms (e.g. 年龄,所在地,认证) or regexp;
                       returns matching lines with one line of context
  --click <text1,text2> click visible text elements in order (comma-separated)
  --headed              show the Edge window (default headless)
  --cookie-file <path>  plain "name=value; ..." header text, JSON cookie array,
                        or Playwright storageState {"cookies":[...]}
  --profile <dir>       profile directory (default ~/.dsh/bench-browser-profile)

Notes:
  - Login once: browser-fetch.cmd login https://www.douyin.com/ ; scan QR and close window.
  - Output is JSON: title,url,text,links,cookieNames,...
  - Cookie values are never printed.
  - Do not read this helper's source; every supported option is listed here.`;

function findBrowser() {
  const env = process.env;
  const candidates = [
    path.join(env['ProgramFiles(x86)'] || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(env.ProgramFiles || '', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(env.ProgramFiles || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ];
  for (const p of candidates) { try { if (p && fs.existsSync(p)) return p; } catch {} }
  return null;
}

function argOf(argv, name, fallback = null) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : fallback;
}
function flag(argv, name) { return argv.includes(name); }
function intArg(argv, name, fallback) { const s = argOf(argv, name, null); const n = s === null ? NaN : Number(s); return Number.isFinite(n) ? n : fallback; }

async function launchContext(profileDir, headless) {
  fs.mkdirSync(profileDir, { recursive: true });
  const exe = findBrowser();
  if (!exe) throw new Error('未找到本机 Edge/Chrome');
  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath: exe,
    headless,
    args: ['--disable-blink-features=AutomationControlled', '--no-first-run', '--no-default-browser-check'],
    locale: 'zh-CN',
    viewport: { width: 1366, height: 900 },
    userAgent: UA,
    ignoreHTTPSErrors: true,
  });
  return context;
}

function cookieObjsFromHeader(header, origin) {
  const out = [];
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const name = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (name && value) out.push({ name, value, url: origin });
  }
  return out;
}

async function installCookieFile(context, file, targetUrl) {
  if (!file) return 0;
  const txt = fs.readFileSync(file, 'utf8').trim();
  let obj;
  try { obj = JSON.parse(txt); } catch {}
  if (obj) {
    const arr = Array.isArray(obj) ? obj : (Array.isArray(obj.cookies) ? obj.cookies : null);
    if (arr) {
      const cookies = arr.map(c => {
        if (c.url) return c;
        const domain = c.domain || new URL(targetUrl).hostname;
        return { name: c.name, value: String(c.value ?? ''), domain, path: c.path || '/' };
      });
      await context.addCookies(cookies);
      return cookies.length;
    }
    if (typeof obj === 'object') {
      return installCookieFileFromObject(context, obj, targetUrl);
    }
  }
  const origin = new URL(targetUrl).origin;
  const cookies = cookieObjsFromHeader(txt, origin);
  await context.addCookies(cookies);
  return cookies.length;
}

async function installCookieFileFromObject(context, obj, targetUrl) {
  const origin = new URL(targetUrl).origin;
  const cookies = Object.entries(obj).filter(([k, v]) => typeof v !== 'object').map(([name, value]) => ({ name, value: String(value), url: origin }));
  if (cookies.length) await context.addCookies(cookies);
  return cookies.length;
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (!cmd || ['-h', '--help', 'help'].includes(cmd)) {
    console.log(HELP);
    return;
  }
  if (!['fetch', 'login'].includes(cmd)) {
    console.error('unknown command; run with --help for usage');
    process.exit(2);
  }
  const url = argv[1];
  if (!url || !/^https?:\/\//i.test(url)) { console.error('need http(s) URL'); process.exit(2); }
  const profileDir = argOf(argv, '--profile', DEFAULT_PROFILE);
  if (cmd === 'login') {
    const context = await launchContext(profileDir, false);
    const page = context.pages()[0] || await context.newPage();
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      console.log('BROWSER_LOGIN_OPENED ' + url);
      console.log('请在弹出的浏览器窗口中扫码/登录，完成后直接关闭该窗口。profile=' + profileDir);
      const secs = intArg(argv, '--wait-secs', 600);
      await Promise.race([
        new Promise(resolve => { context.on('close', resolve); page.on('close', resolve); }),
        new Promise(resolve => setTimeout(resolve, secs * 1000)),
      ]);
    } finally {
      try { await context.close(); } catch {}
    }
    console.log('BROWSER_LOGIN_CLOSED');
    return;
  }
  const headless = !flag(argv, '--headed');
  const context = await launchContext(profileDir, headless);
  let loaded = 0;
  try {
    const page = context.pages()[0] || await context.newPage();
    const cookieFile = argOf(argv, '--cookie-file', null);
    if (cookieFile) loaded = await installCookieFile(context, cookieFile, url);
    const timeout = intArg(argv, '--timeout-ms', 30000);
    let navErr = '';
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout });
    } catch (e) { navErr = String(e.message || e); }
    const waitMs = intArg(argv, '--wait-ms', 6000);
    if (waitMs > 0) await page.waitForTimeout(waitMs);
    let clickErrors = [];
    const clickSeq = argOf(argv, '--click', null);
    if (clickSeq) {
      for (const term of clickSeq.split(',').map(t => t.trim()).filter(Boolean)) {
        try {
          await page.getByText(term, { exact: false }).first().click({ timeout: 6000 });
          await page.waitForTimeout(1000);
        } catch (e) { clickErrors.push(`${term}: ${String(e.message || e).slice(0, 120)}`); }
      }
      await page.waitForTimeout(1500);
    }
    let title = '', finalUrl = page.url(), text = '', links = [];
    try { title = await page.title(); } catch {}
    try { finalUrl = page.url(); } catch {}
    try {
      const got = await page.evaluate((lim) => {
        const body = document.body ? (document.body.innerText || '') : '';
        const as = Array.from(document.querySelectorAll('a[href]')).slice(0, 80).map(a => ({text:(a.innerText||'').trim().slice(0,160), href:a.href})).filter(x=>x.text||x.href);
        return {text: body.slice(0, lim), links: as};
      }, intArg(argv, '--max-chars', 20000));
      text = got.text || ''; links = got.links || [];
    } catch {}
    let cookies = [];
    try { cookies = await context.cookies(); } catch {}
    const shot = argOf(argv, '--screenshot', null);
    if (shot) { try { await page.screenshot({ path: shot, fullPage: flag(argv, '--full-page') }); } catch {} }
    const htmlOut = argOf(argv, '--html-out', null);
    if (htmlOut) { try { fs.writeFileSync(htmlOut, await page.content(), 'utf8'); } catch {} }
    const blocked = !!navErr || finalUrl.startsWith('chrome-error://') || /ERR_CONNECTION|ERR_NAME_NOT_RESOLVED|ERR_PROXY_CONNECTION/.test(text);
    let matches = [];
    const grep = argOf(argv, '--grep', null);
    if (grep && text) {
      try {
        let pattern = grep;
        if (grep.includes(',') && !/[\\[\]{}()*+?^$|]/.test(grep)) {
          pattern = grep.split(',').map(t => t.trim()).filter(Boolean)
            .map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
        }
        const re = new RegExp(pattern, 'i');
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length && matches.length < 30; i += 1) {
          if (re.test(lines[i])) matches.push(lines.slice(Math.max(0, i - 1), i + 2).join('\n'));
        }
      } catch (e) { matches = ['invalid --grep regexp']; }
    }
    const result = { ok: !blocked && !!text, url: finalUrl, title, chars: text.length, text, links: links.slice(0, 30), cookieNames: cookies.map(c => c.name).slice(0, 50), cookieCount: cookies.length, addedCookies: loaded, navError: navErr, screenshot: shot || '', htmlOut: htmlOut || '', blocked, clickErrors };
    if (grep) result.matches = matches;
    console.log(JSON.stringify(result));
  } finally {
    try { await context.close(); } catch {}
  }
}

main().catch(e => { console.error('BROWSER_FETCH_ERROR ' + (e && e.stack || e)); process.exit(1); });
