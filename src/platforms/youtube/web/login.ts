/**
 * YouTube 账号密码登录（纯 Node，无浏览器）。
 *
 * 链路（AGENTS 5.7 的无浏览器版）：
 *   GET ServiceLogin 解析 WIZ_global_data（f.sid=SNlM0e 之外的 sid、at、dsh、bl）
 *   → MI613e（email，复用 BotGuard blob 模板）拿 TL
 *   → B4hajb（password，复用第二个 blob 模板）拿全套 Google cookie
 *   → CheckCookie → accounts.youtube.com/SetSID → youtube.com（手动逐跳，收齐 cookie）
 *
 * BotGuard 的两个 blob（identifier 与 password 各一）由页面 VM 生成，与 tsdict 原配；
 * 实测同一对模板可跨会话复用（dsh/TL 替换为新会话的值即可）。模板失效（MI613e/B4hajb
 * 回 [3]）时用 capture 工具重新采集一次，见 working_dir/youtube_login_reverse_20261107。
 * 密码在 B4hajb 的 f.req 内层明文传输（TLS 内）。
 */
import { CatbusError } from '../../../core/errors.js'
import type { Logger } from '../../../core/log.js'
import * as rand from '../../../core/rand.js'
import { createHash } from 'node:crypto'
import { gunzipSync } from 'node:zlib'

/** 登录页与 RPC 的域。 */
const ACCOUNTS = 'https://accounts.google.com'
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36'

/** 一对 BotGuard blob 模板：与采集时同源原配，占位符在发送前替换。 */
export interface BlobTemplates {
  /** MI613e 的 inner（38 元素 identifier 结构），占位符 {{EMAIL}} {{DSH}}。 */
  identifier: string
  /** B4hajb 的 inner（9 元素 password 结构），占位符 {{PASSWORD}} {{TL}} {{DSH}}。 */
  password: string
}

/** 会话参数：GET ServiceLogin 页面解析出的 WIZ_global_data 子集。 */
interface Session {
  sid: string
  at: string
  dsh: string
  bl: string
  gaps: string
  html: string
}

async function fetchText(url: string, init: RequestInit & { headers?: Record<string, string> }, log?: Logger): Promise<Response> {
  for (let i = 1; ; i++) {
    try {
      return await fetch(url, init)
    } catch (err) {
      if (i >= 4) throw err
      log?.warn(`网络错误（第 ${i} 次，重试）：${(err as Error).message}`)
      await rand.sleep(1500 * i)
    }
  }
}

/** 建立会话：GET 登录页，解析 WIZ_global_data 与 __Host-GAPS。 */
async function createSession(log?: Logger): Promise<Session> {
  const res = await fetchText(`${ACCOUNTS}/ServiceLogin?continue=https%3A%2F%2Fwww.youtube.com%2F&service=youtube`, {
    redirect: 'follow',
    headers: { 'user-agent': UA, 'accept-language': 'zh-CN,zh;q=0.9' },
  }, log)
  const gaps = (res.headers.getSetCookie().find((c) => c.startsWith('__Host-GAPS=')) ?? '').split(';')[0]
  const html = await res.text()
  const m = html.match(/WIZ_global_data\s*=\s*(\{[\s\S]*?\});/)
  if (!m) throw new CatbusError('UPSTREAM', '登录页没有 WIZ_global_data，页面结构可能已变更')
  const wgd = (0, eval)(`(${m[1]})`) as Record<string, string>
  for (const k of ['FdrFJe', 'SNlM0e', 'Qzxixc', 'cfb2h']) {
    if (!wgd[k]) throw new CatbusError('UPSTREAM', `WIZ_global_data 缺少 ${k}，页面结构可能已变更`)
  }
  return { sid: wgd.FdrFJe, at: wgd.SNlM0e, dsh: wgd.Qzxixc, bl: wgd.cfb2h, gaps, html }
}

/** batchexecute 的公共请求头。 */
function rpcHeaders(s: Session): Record<string, string> {
  return {
    'user-agent': UA,
    accept: '*/*',
    'accept-language': 'zh-CN,zh;q=0.9',
    'content-type': 'application/x-www-form-urlencoded;charset=utf-8',
    origin: ACCOUNTS,
    referer: `${ACCOUNTS}/`,
    cookie: s.gaps,
    'x-same-domain': '1',
    'x-goog-ext-278367001-jspb': '["GlifWebSignIn"]',
    'x-goog-ext-391502476-jspb': JSON.stringify([s.dsh, 'youtube']),
  }
}

function rpcUrl(s: Session, rpc: string, sourcePath: string, reqid: string, extra = ''): string {
  return `${ACCOUNTS}/v3/signin/_/AccountsSignInUi/data/batchexecute?rpcids=${rpc}&source-path=${encodeURIComponent(sourcePath)}&f.sid=${s.sid}&bl=${s.bl}&hl=zh-CN&dsh=${encodeURIComponent(s.dsh)}&_reqid=${reqid}&rt=c${extra}`
}

async function callRpc(s: Session, rpc: string, sourcePath: string, reqid: string, inner: string, extra = '', log?: Logger): Promise<Response> {
  const freq = JSON.stringify([[[rpc, inner, null, 'generic']]])
  return fetchText(rpcUrl(s, rpc, sourcePath, reqid, extra), {
    method: 'POST',
    headers: rpcHeaders(s),
    body: `f.req=${encodeURIComponent(freq)}&at=${encodeURIComponent(s.at)}&`,
  }, log)
}

/**
 * 账密登录。返回 Set-Cookie 形式的 Google/YouTube 全套 cookie（name=value 数组）。
 * 模板失效时抛 UPSTREAM（MI613e/B4hajb 回 [3]）——提示重新采集 blob。
 */
export async function passwordLogin(email: string, password: string, tpl: BlobTemplates, log?: Logger): Promise<{ cookies: string[]; email: string }> {
  // 1. 会话
  const s = await createSession(log)
  log?.info(`会话建立：dsh=${s.dsh}`)

  // 2. browserinfo（页面加载时的伴随请求，服务端记会话活跃）
  await fetchText(`${ACCOUNTS}/v3/signin/_/AccountsSignInUi/browserinfo?f.sid=${s.sid}&bl=${s.bl}&hl=zh-CN&dsh=${encodeURIComponent(s.dsh)}&_reqid=160097&rt=j`, {
    method: 'POST',
    headers: rpcHeaders(s),
    body: `f.req=${encodeURIComponent(JSON.stringify([9, 1, 1, [null, 1440, 2560], [null, 800, 1297], [1, 1, null, 1], [1, 2, 1]]))}&at=${encodeURIComponent(s.at)}&`,
  }, log)

  // 3. MI613e（email）——模板替换占位符
  const idInner = tpl.identifier.replaceAll('{{EMAIL}}', email).replaceAll('{{DSH}}', s.dsh)
  const r3 = await callRpc(s, 'MI613e', '/v3/signin/identifier', '265493', idInner, undefined, log)
  const t3 = await r3.text()
  if (!t3.includes('challenge/pwd')) {
    throw new CatbusError('UPSTREAM', 'MI613e（邮箱步）被拒绝', {
      hint: 'BotGuard blob 模板可能已失效（Google 轮换），需重新采集；或先用 cookie 登录',
      detail: { resp: t3.slice(0, 200) },
    })
  }
  const TL = (t3.match(/TL..,..([A-Za-z0-9_-]{40,})/) ?? [])[1]
  const cc = (t3.match(/youtube:(\d+)/) ?? [])[1] ?? '393'
  if (!TL) throw new CatbusError('UPSTREAM', 'MI613e 没有返回 TL', { detail: { resp: t3.slice(0, 200) } })
  log?.info(`MI613e 通过，TL 已取得（checkConnection=youtube:${cc}）`)

  // 4. B4hajb（password）——模板替换 TL/DSH/密码
  const pwInner = tpl.password.replaceAll('{{PASSWORD}}', password).replaceAll('{{TL}}', TL).replaceAll('{{DSH}}', s.dsh)
  const r4 = await callRpc(s, 'B4hajb', '/v3/signin/challenge/pwd', '760097', pwInner, `&TL=${encodeURIComponent(TL)}`, log)
  const t4 = await r4.text()
  if (r4.headers.get('set-login') !== 'logged-in') {
    if (t4.includes('INCORRECT')) throw new CatbusError('AUTH_REQUIRED', '密码不正确')
    throw new CatbusError('UPSTREAM', 'B4hajb（密码步）被拒绝', {
      hint: 'BotGuard blob 模板可能已失效；或触发账号风控（频繁登录后冷却一段时间再试）',
      detail: { resp: t4.slice(0, 200) },
    })
  }
  const sc4 = r4.headers.getSetCookie()
  const signinHeader = r4.headers.get('google-accounts-signin') ?? ''
  log?.info(`B4hajb 通过：${signinHeader.split(',')[0]}`)

  // 5. 重定向链逐跳收 cookie（CheckCookie → SetSID → youtube.com）
  const jar = new Map<string, string>()
  const absorb = (cookies: string[]) => {
    for (const c of cookies) {
      const kv = c.split(';')[0]
      const i = kv.indexOf('=')
      jar.set(kv.slice(0, i), kv.slice(i + 1))
    }
  }
  absorb([s.gaps])
  absorb(sc4)
  let hop = await fetchText(`https://accounts.google.com/CheckCookie?continue=https%3A%2F%2Fwww.youtube.com%2F&service=youtube&checkedDomains=youtube&checkConnection=youtube%3A${cc}&pstMsg=1&flowName=GlifWebSignIn&chtml=LoginDoneHtml&gidl=EgIIAA`, {
    redirect: 'manual',
    headers: { 'user-agent': UA, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
  }, log)
  for (let h = 0; h < 6 && hop.status >= 300 && hop.status < 400; h++) {
    absorb(hop.headers.getSetCookie())
    const loc = hop.headers.get('location') ?? ''
    const next = loc.startsWith('//') ? `https:${loc}` : loc
    log?.info(`重定向 hop${h} ${hop.status} → ${next.slice(0, 60)}`)
    hop = await fetchText(next, {
      redirect: 'manual',
      headers: { 'user-agent': UA, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
    }, log)
  }
  absorb(hop.headers.getSetCookie())
  // 到 youtube.com 后 GET 首页铺 YSC/VISITOR_INFO1_LIVE 等
  await fetchText('https://www.youtube.com/', {
    headers: { 'user-agent': UA, cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ') },
  }, log).then((r) => absorb(r.headers.getSetCookie())).catch(() => {})

  return { cookies: [...jar].map(([k, v]) => `${k}=${v}`), email }
}

/** SAPISIDHASH 签名（调 youtubei 用）。 */
export function sapisidhash(sapisid: string, origin = 'https://www.youtube.com'): string {
  const ts = Math.floor(rand.now() / 1000)
  const digest = createHash('sha1').update(`${ts} ${sapisid} ${origin}`).digest('hex')
  return `SAPISIDHASH ${ts}_${digest}`
}
