import { CatbusError } from '../../../core/errors.js'
import { type DownloadOptions, downloadMedia } from '../../../core/files.js'
import { cookieCredential, finishLogin, freshCredential, loginContext } from '../../../core/login.js'
import * as n from '../../../core/normalize.js'
import * as rand from '../../../core/rand.js'
import type { HandlerContext } from '../../../core/registry.js'
import { type AccountUser, type AuthStatus, type Event, type Keyword, RAW, type UserRef } from '../../../core/schemas.js'
import { reconnecting } from '../../../core/stream.js'
import { authError, isGuest, paged } from '../../../core/toolkit.js'
import * as api from './api.js'
import { MEDIA_UA, type YtClient, TV_UA, yt } from './client.js'
import * as norm from './normalize.js'
import { PotError, poMinter } from './pot.js'
import * as playerjs from './playerjs.js'
import { playerJsTest } from './playerjs.js'
import { studio, studioConfig } from './studio.js'
import {
  CHANNEL_TAB,
  channelId,
  commentAction,
  createCommentParams,
  createReplyParams,
  playlistId,
  repliesToken,
  type SearchFilter,
  searchParams,
  videoId,
} from './resolve.js'

type Ctx = HandlerContext

const COOKIE_DOMAIN = '.youtube.com'

// ================================================================ auth

/**
 * 当前账号：头像菜单里的名字，ID 取「你的频道」入口的频道 ID。没有开频道的 Google 账号没有频道 ID，
 * 改用账号列表里的 obfuscatedGaiaId（Google 账号 ID，不会变）。没登录或 cookie 失效时为 null。
 */
async function me(c: YtClient, channelOnly = false): Promise<AccountUser | null> {
  const res = await api.accountMenu(c)
  const header = norm.first(res, 'activeAccountHeaderRenderer')
  if (!header) return null
  const name = norm.text(header.accountName) ?? norm.text(header.channelHandle)
  // 头像菜单本身带头像（accountPhoto），不需要额外请求
  const avatar = norm.thumb(header.accountPhoto)
  const channel = norm.collect(res, 'browseEndpoint').map((e) => e.browseId).find((b) => typeof b === 'string' && b.startsWith('UC'))
  if (channel || channelOnly) return n.accountUser(norm.channelUser(channel, name), avatar)
  const accounts = norm.collect(await api.accountsList(c), 'accountItem')
  const gaia = norm.first(accounts.find((a) => a.isSelected) ?? accounts[0], 'accountStateToken')?.obfuscatedGaiaId
  return n.accountUser(gaia ? n.userRef({ id: gaia, name, url: null }) : null, avatar)
}

/** 当前账号的频道 ID：登录时已存进凭证；凭证里不是频道 ID（登录时还没开频道）时再问一次头像菜单，查到后写回凭证。 */
async function meChannel(c: YtClient): Promise<string> {
  const saved = c.ctx.credential.user?.id
  if (saved?.startsWith('UC')) return saved
  const found = await me(c, true)
  if (!found) throw new CatbusError('UPSTREAM', '这个账号还没有 YouTube 频道', { hint: 'catbus youtube channel create' })
  saveChannel(c.ctx, found)
  return found.id
}

/** 凭证里的用户换成频道（AGENTS 5.3：有频道时以频道 ID 为准）；由 core 在命令结束时落盘。 */
function saveChannel(ctx: Ctx, channel: UserRef, name?: string) {
  const user = ctx.credential.user
  if (!user || user.id === channel.id) return
  ctx.credential.user = { ...user, id: channel.id, name: name ?? channel.name ?? user.name, url: channel.url }
}

/** 开频道后头像菜单要过几秒才出现新频道（实测 2026-11-06 立即查不到）：最多等这么久。 */
const CHANNEL_WAIT = [2000, 3000, 5000, 10000]

/** `<user>`：me 为当前账号的频道，其余按频道 ID / @handle / 链接解析。 */
function userChannel(c: YtClient, ctx: Ctx): Promise<string> {
  return ctx.args.user === 'me' ? meChannel(c) : channelId(c, ctx.args.user!)
}

/** 登录校验用：cookie 失效时接口可能直接回 401（AUTH_*），当作没登录。 */
async function meOrNull(c: YtClient): Promise<AccountUser | null> {
  try {
    return await me(c)
  } catch (err) {
    if (err instanceof CatbusError && (err.code === 'AUTH_REQUIRED' || err.code === 'AUTH_EXPIRED')) return null
    throw err
  }
}

export async function authLogin(ctx: Ctx) {
  const o = ctx.options as Record<string, any>
  // 账密登录（纯 Node，无浏览器）：--email + --password，BotGuard blob 模板来自 config 的 youtube.templates
  if (o.email || o.password) {
    if (!o.email || !o.password) throw new CatbusError('USAGE', '账密登录需要 --email 和 --password 一起给')
    return passwordAuthLogin(ctx, String(o.email), String(o.password))
  }
  const credential = cookieCredential(ctx, COOKIE_DOMAIN)
  const c = yt(loginContext(ctx, credential))
  if (!c.loggedIn) {
    throw new CatbusError('USAGE', 'YouTube 的 cookie 需要包含 SAPISID（或 __Secure-3PAPISID）', {
      hint: '账密登录用 --email + --password（需要 config 里的 youtube.templates）；或从已登录页面复制 Cookie 请求头',
    })
  }
  const user = await meOrNull(c)
  if (!user) throw new CatbusError('AUTH_REQUIRED', '登录没有成功：cookie 无效或已过期', { hint: '重新在浏览器登录 youtube.com 后复制 cookie' })
  return finishLogin(ctx, credential, user)
}

/** 账密登录：拿模板 → passwordLogin → 校验 → finishLogin。 */
async function passwordAuthLogin(ctx: Ctx, email: string, password: string) {
  const { getConfig } = await import('../../../core/config.js')
  const tplRaw = await getConfig(['youtube', 'templates'])
  let tpl: { identifier: unknown; password: unknown }
  if (tplRaw && typeof tplRaw === 'object' && 'identifier' in (tplRaw as object)) {
    tpl = tplRaw as { identifier: unknown; password: unknown }
  } else {
    throw new CatbusError('USAGE', '账密登录需要 BotGuard blob 模板', {
      hint: 'catbus config set youtube.templates <文件路径>（JSON：{"identifier":"...","password":"..."}，占位符 {{EMAIL}} {{PASSWORD}} {{TL}} {{DSH}}）',
    })
  }
  const { passwordLogin } = await import('./login.js')
  const credential = freshCredential(ctx, 'password')
  const { cookies } = await passwordLogin(email, password, {
    identifier: String(tpl.identifier),
    password: String(tpl.password),
  }, ctx.log)
  const scope = (credential.scopes[''] ??= { cookies: [], tokens: {} })
  for (const kv of cookies) {
    const i = kv.indexOf('=')
    // google.com 域的 cookie（SID/HSID 等）保持原域，youtube.com 域的用 .youtube.com
    const domain = /^(SID|HSID|SSID|APISID|SAPISID|__Secure-1P|__Secure-3P|NID|ACCOUNT_CHOOSER|LSID|__Host-)/.test(kv.slice(0, i)) || kv.slice(0, i).startsWith('__Host-') ? '.google.com' : '.youtube.com'
    scope.cookies.push({ name: kv.slice(0, i), value: kv.slice(i + 1), domain, path: '/', expires: null })
  }
  const c = yt(loginContext(ctx, credential))
  if (!c.loggedIn) throw new CatbusError('AUTH_REQUIRED', '登录没有成功：拿到的 cookie 未生效', { hint: '稍后重试；反复失败说明 blob 模板已失效，需重新采集' })
  const user = await meOrNull(c)
  if (!user) throw new CatbusError('AUTH_REQUIRED', '登录没有成功：cookie 无效或已过期', { hint: 'blob 模板可能已失效，需重新采集' })
  return finishLogin(ctx, credential, user)
}

export async function authStatus(ctx: Ctx): Promise<AuthStatus> {
  const c = yt(ctx)
  const out: AuthStatus = { logged_in: false, user: null, method: null, expires_at: null }
  if (!c.loggedIn) return out
  // 浏览器里登录后每约 10 分钟轮换一次时效性 cookie（AGENTS 5.8）；catbus 没有常驻进程，auth status 顺带轮一次
  await c.rotateCookies('auth status').catch(() => false)
  const user = await meOrNull(c)
  if (!user) return out
  const expires = c.jar.cookies.find((x) => x.name === '__Secure-3PSID' || x.name === 'SID')?.expires
  return { logged_in: true, user, method: ctx.credential.method, expires_at: expires ? n.time(expires) : null }
}

// ================================================================ user

export async function userGet(ctx: Ctx) {
  const c = yt(ctx)
  const id = await userChannel(c, ctx)
  const res = await api.browse(c, id)
  if (!res?.metadata?.channelMetadataRenderer) {
    throw new CatbusError('UPSTREAM', `频道不存在或不可见：${ctx.args.user}`, { detail: { id, alerts: res?.alerts ?? null } })
  }
  return norm.channel(res)
}

export async function userSearch(ctx: Ctx) {
  const c = yt(ctx)
  const res = ctx.cursor ? await api.searchMore(c, ctx.cursor) : await api.search(c, ctx.args.keyword!, searchParams({ type: 'channel' }))
  return page(norm.collect(res, 'channelRenderer').map(norm.channelRenderer), res)
}

/**
 * 频道视频 tab 的列表项不带频道，作者取自频道页 metadata；续页响应里没有 metadata，
 * 所以 cursor 里连同频道一起带上：`<base64url JSON {t: token, c: 频道 ID, n: 频道名}>`。
 */
export async function userItems(ctx: Ctx) {
  const c = yt(ctx)
  const cur = ctx.cursor ? decodeCursor(ctx.cursor) : null
  const res = cur ? await api.browseMore(c, cur.t) : await api.browse(c, await userChannel(c, ctx), CHANNEL_TAB.videos)
  const owner = cur ? norm.channelUser(cur.c, cur.n) : ownerOf(res)
  const token = norm.nextToken(res)
  const data = norm.videos(res, owner)
  return page(data, res, token && encodeCursor({ t: token, c: owner?.id ?? null, n: owner?.name ?? null }))
}

interface ItemsCursor {
  t: string
  c: string | null
  n: string | null
}

function encodeCursor(v: ItemsCursor): string {
  return Buffer.from(JSON.stringify(v)).toString('base64url')
}

function decodeCursor(cursor: string): ItemsCursor {
  try {
    const v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (typeof v?.t === 'string') return v
  } catch {}
  throw new CatbusError('USAGE', '无法识别的 --cursor', { hint: '用上一次 user items 返回的 page.cursor' })
}

/** 只有自己的才能看的列表（点赞、稍后观看、订阅）：<user> 只接受 me。 */
function onlyMe(ctx: Ctx, what: string): YtClient {
  if (ctx.args.user && ctx.args.user !== 'me') {
    throw new CatbusError('UNSUPPORTED', `YouTube 不公开别人的${what}`, { hint: `catbus youtube ${ctx.resource} ${ctx.action} me` })
  }
  return yt(ctx)
}

/** 登录后才有的 browse 页（FE… / VL…），翻页走 continuation。 */
async function myBrowse(c: YtClient, ctx: Ctx, browseId: string) {
  return ctx.cursor ? api.browseMore(c, ctx.cursor) : api.browse(c, browseId)
}

export async function userLikes(ctx: Ctx) {
  const c = onlyMe(ctx, '点赞列表')
  const res = await myBrowse(c, ctx, 'VLLL')
  return page(norm.videos(res), res)
}

export async function userCollects(ctx: Ctx) {
  const c = onlyMe(ctx, '稍后观看列表')
  const res = await myBrowse(c, ctx, 'VLWL')
  return page(norm.videos(res), res)
}

export async function userFollowing(ctx: Ctx) {
  const c = onlyMe(ctx, '订阅列表')
  const res = await myBrowse(c, ctx, 'FEchannels')
  return page(norm.collect(res, 'channelRenderer').map(norm.channelRenderer), res)
}

/** 频道页 metadata 里的频道，作为列表项缺频道时的 author。 */
function ownerOf(res: any): UserRef | null {
  const md = res?.metadata?.channelMetadataRenderer
  return norm.channelUser(md?.externalId, md?.title)
}

/** 分页结果：下一页 token 就是 cursor。 */
function page<T>(data: T[], res: unknown, token: string | null = norm.nextToken(res)) {
  return paged(data, token, token != null && data.length > 0)
}

// ================================================================ item

export async function itemGet(ctx: Ctx) {
  const c = yt(ctx)
  const id = videoId(ctx.args.item!)
  const [player, next] = await Promise.all([api.player(c, id), api.next(c, id)])
  if (player?.videoDetails?.videoId) return norm.video(player, next)
  // player 被人机验证拦下时（同一出口 IP 请求多了会发生），用 watch 页的数据兜底
  const fallback = isBot(player?.playabilityStatus) ? norm.watchVideo(id, next) : null
  if (fallback) {
    ctx.log.warn('player 接口要求人机验证，改用 watch 页的数据：发布时间只精确到天')
    return fallback
  }
  assertVideo(c.ctx, player, id)
  return norm.video(player, next)
}

/** 人机验证：同一出口 IP 请求过多时 player 返回 LOGIN_REQUIRED + 「confirm you're not a bot」。 */
function isBot(ps: any): boolean {
  return ps?.status === 'LOGIN_REQUIRED' && /bot/i.test(ps.reason ?? '')
}

function checkBot(ps: any): void {
  if (isBot(ps)) {
    throw new CatbusError('RISK_CONTROL', `YouTube 要求人机验证：${ps.reason}`, {
      hint: '当前出口 IP 请求过多，过一段时间再试，或换一个代理出口',
      detail: { kind: 'captcha', status: ps.status },
    })
  }
}

/** 视频不存在、私享或已删除时 player 不给 videoDetails。 */
function assertVideo(ctx: Ctx, player: any, id: string): void {
  if (player?.videoDetails?.videoId) return
  const ps = player?.playabilityStatus ?? {}
  checkBot(ps)
  // reason 为空时，原因在错误页的文字里（例如私享视频：「Private video」）
  const reason: string = ps.reason ?? norm.collect(ps.errorScreen, 'simpleText').find(Boolean) ?? ps.status ?? id
  // 游客：登录后可能能看；已登录还被拦（私享、会员专享等），重新登录也没用
  if (ps.status === 'LOGIN_REQUIRED' && isGuest(ctx)) throw authError(ctx, `这个视频需要登录才能看：${reason}`)
  throw new CatbusError('UPSTREAM', `视频不可用：${reason}`, { detail: { status: ps.status ?? null, reason, id } })
}

/**
 * 媒体地址，按 yt-dlp 的客户端顺序（_DEFAULT_CLIENTS）：
 * 1. tv_samsung：首选，格式上限最高（4K AV1/vp9 的全部变体）；地址全是 signatureCipher + n 挑战，
 *    用 player JS 解算（playerjs.ts）。player JS / 解算失败时退到下一条。
 * 2. visionos：明文直链，不需要解算；格式上限较低。
 * 被「Sign in to confirm you're not a bot」拦下（同一出口 IP 请求多了会发生）时，两个客户端都不带
 * cookie（都不支持登录），改走 iOS + PO token 的兜底路径（token 由 pot.ts 生成）。
 */
async function mediaOf(c: YtClient, id: string) {
  // 首选 tv_samsung：player JS（含 STS）+ player + 解算
  try {
    const js = await playerjs.playerJs(c, await playerJsPath(c))
    const player = await c.tvPlayer(id, js.sts)
    const ps = player?.playabilityStatus ?? {}
    if (!isBot(ps) && ps.status !== 'UNPLAYABLE') {
      const media = playableMedia(player, id, ps, js.code, 'tv')
      if (media.length) return { media, title: (player?.videoDetails?.title as string | undefined) ?? null }
      // tv_samsung 不给格式（年龄限制等）时按它的 playabilityStatus 报错，与 visionos 的报错一致
    }
    if (isBot(ps)) c.ctx.log.warn('tv_samsung player 被人机验证拦下')
    c.ctx.log.debug(`tv_samsung 不可用（${ps.status ?? 'no status'}），退回 visionos`)
  } catch (err) {
    if (err instanceof CatbusError && err.code === 'RISK_CONTROL') throw err
    c.ctx.log.debug(`tv_samsung 路径失败，退回 visionos：${err instanceof Error ? err.message : String(err)}`)
  }
  // visionos：明文直链
  const player = await c.mediaPlayer(id)
  const ps = player?.playabilityStatus ?? {}
  if (isBot(ps)) {
    c.ctx.log.warn('VISIONOS player 被人机验证拦下，改走 iOS + PO token 的兜底路径')
    return mediaByPot(c, id)
  }
  const media = playableMedia(player, id, ps, null)
  return { media, title: (player?.videoDetails?.title as string | undefined) ?? null }
}

/** player JS 的路径：ytcfg 的 PLAYER_JS_URL 优先（首页配置里有），没有时 playerjs 自己问 iframe_api。 */
async function playerJsPath(c: YtClient): Promise<string | undefined> {
  const cfg = (await c.config()) as { playerJsUrl?: string }
  return cfg.playerJsUrl
}

/** 空格式列表 → UPSTREAM（年龄限制、会员专享等），与人机验证区分开。 */
function playableMedia(player: any, id: string, ps: any, playerCode: string | null, client: 'tv' | 'visionos' = 'visionos') {
  const sig = new Map<string, string>()
  const nSolved = new Map<string, string>()
  if (playerCode) {
    // 收集 tv_samsung 响应里的 s 挑战与 n 挑战，批量解算（yt-dlp 的 bulk solve 同款）
    const sd = player?.streamingData ?? {}
    const fmts: any[] = [...(sd.formats ?? []), ...(sd.adaptiveFormats ?? [])]
    const sigChallenges = [...new Set(fmts.map((f) => /(?:^|&)s=([^&]+)/.exec(f.signatureCipher ?? '')?.[1] ?? null).filter((s): s is string => s != null))]
    const nChallenges = [...new Set(fmts.map((f) => norm.formatN(f)).filter((s): s is string => s != null))]
    const solved = playerJsTest.solve
      ? playerJsTest.solve(playerCode, sigChallenges, nChallenges)
      : playerjs.solveChallenges(playerCode, sigChallenges, nChallenges)
    for (const [k, v] of solved.sig) sig.set(k, v)
    for (const [k, v] of solved.n) nSolved.set(k, v)
  }
  const media = norm.playMedia(player, sig, nSolved, client)
  if (!media.length) {
    throw new CatbusError('UPSTREAM', `拿不到视频的媒体地址：${ps.reason ?? ps.status ?? id}`, {
      hint: '年龄限制、会员专享、仅儿童可见等视频不支持',
      detail: { status: ps.status ?? null, reason: ps.reason ?? null, id },
    })
  }
  return media
}

/** iOS + PO token 的兜底 player：token（绑视频 ID）同时放行 player 与 GVS 直链。 */
async function mediaByPot(c: YtClient, id: string) {
  let player: any
  let gvsPot: string
  try {
    const minter = await poMinter(c)
    // 实测（2026-11-10）：player token 与 GVS token 都绑视频 ID，用同一个
    gvsPot = await minter.mintAsWebsafeString(id)
    player = await c.potPlayer(id, gvsPot)
  } catch (err) {
    if (err instanceof CatbusError && (err.code === 'RISK_CONTROL' || err.code === 'NETWORK')) throw err
    throw new PotError(`PO Token 兜底失败：${err instanceof Error ? err.message : String(err)}`)
  }
  const ps = player?.playabilityStatus ?? {}
  // iOS + pot 仍被人机验证拦：这是出口 IP 级的风控（pot 证明的是客户端来源，压不住 IP 信誉分，
  // 实测 2026-11-11：重度下载同一天后，VISIONOS / iOS+pot / ANDROID+pot 全被拦，登录 WEB 会话能过但 formats 全是 SABR）。
  // 能做的只有换出口 IP 或等信誉恢复，所以 hint 直接给这两条。
  if (isBot(ps)) {
    throw new PotError(`PO token 也被人机验证拦下：${ps.reason ?? ''}`)
  }
  const media = playableMedia(player, id, ps, null)
  // 兜底路径的直链要带 GVS PO token（URL 追加 `&pot=`），Google 偶尔已在部分 URL 上自带
  for (const m of media) {
    const raw = (m as any)[RAW]
    if (!raw?.url || /[?&]pot=/.test(raw.url)) continue
    m.url = `${raw.url}&pot=${gvsPot}`
  }
  return { media, title: (player?.videoDetails?.title as string | undefined) ?? null }
}

export async function itemMedia(ctx: Ctx) {
  return (await mediaOf(yt(ctx), videoId(ctx.args.item!))).media
}

const CHUNK_BYTES = 10 * 1024 * 1024

export async function itemDownload(ctx: Ctx) {
  const c = yt(ctx)
  const id = videoId(ctx.args.item!)
  const { media, title } = await mediaOf(c, id)
  return downloadMedia(ctx, potRetryHttp(c, id), id, media, { ...downloadOptions, title })
}

/**
 * GVS 下载段返回 403 且 URL 没有 pot 参数时：铸一个同绑视频 ID 的 PO token，URL 追加 `&pot=` 重试一次。
 * VISIONOS 放行了、GVS 又收紧（风控窗口期）就轮到这一层兜底；铸不出来时维持原 403，不掩盖链路错误。
 * mediaOf 的 pot 路径已经带了 token（potTs 注释），这里只补未带 token 的直链分段。
 */
function potRetryHttp(c: YtClient, id: string): Pick<YtClient['http'], 'request'> {
  const request: YtClient['http']['request'] = async (req) => {
    if (!req.url.includes('.googlevideo.com/') || /[?&]pot=/.test(req.url)) return c.http.request(req)
    const res = await c.http.request(req)
    if (res.status !== 403) return res
    try {
      const minter = await poMinter(c)
      const pot = await minter.mintAsWebsafeString(id)
      c.ctx.log.debug('GVS 下载 403，补 PO token 重试一次')
      return await c.http.request({ ...req, url: `${req.url}&pot=${pot}` })
    } catch (err) {
      c.ctx.log.debug(`补 PO token 没成（${err instanceof Error ? err.message : String(err)}），维持原 403`)
      return res
    }
  }
  return { request } as Pick<YtClient['http'], 'request'>
}

const downloadOptions: DownloadOptions = {
  // tv_samsung 的直链要用它自己的 UA 下载（其他 UA 带 Range 头会被 403，实测 2026-11-12）；
  // visionos 用 Safari UA。来源客户端记在 RAW.client（playMedia 写入）。
  headers: (m) => [['User-Agent', (m as any)[RAW]?.client === 'tv' ? TV_UA : MEDIA_UA]],
  ext: (m) => norm.formatExt((m as any)[RAW]?.mimeType),
  // googlevideo 拒绝整文件请求（403），不分段时还会被限速：按 10 MB 一段用 range 参数下载（与 yt-dlp 相同）
  chunked: (m) => {
    const total = Number((m as any)[RAW]?.contentLength)
    return total > 0 ? { total, bytes: CHUNK_BYTES, url: (start, end) => `${m.url}&range=${start}-${end}` } : undefined
  },
}

export async function itemSearch(ctx: Ctx) {
  const c = yt(ctx)
  const { sort, time, type } = ctx.options as { sort?: SearchFilter['sort']; time?: SearchFilter['time']; type?: string }
  const res = ctx.cursor
    ? await api.searchMore(c, ctx.cursor)
    : await api.search(c, ctx.args.keyword!, searchParams({ sort, time, type: type === 'video' ? 'video' : undefined }))
  return page(norm.videos(res), res)
}

export async function itemRelated(ctx: Ctx) {
  const c = yt(ctx)
  if (ctx.cursor) {
    const res = await api.nextMore(c, ctx.cursor)
    return page(norm.videos(res), res)
  }
  const res = await api.next(c, videoId(ctx.args.item!))
  const section = res?.contents?.twoColumnWatchNextResults?.secondaryResults
  return page(norm.videos(section), section)
}

// ================================================================ comment

/** 评论区的第一页 token：watch 页里 sectionIdentifier 为 comment-item-section 的那一节。 */
function commentsToken(next: any): string | null {
  const section = norm.collect(next, 'itemSectionRenderer').find((s) => s.sectionIdentifier === 'comment-item-section')
  return norm.first(section, 'continuationCommand')?.token ?? null
}

/** 评论列表的翻页 token：本页 continuationItems 的最后一项（回复的「查看回复」按钮嵌在每条评论里，不能取）。 */
function commentsPageToken(res: any): string | null {
  const actions = [...(res?.onResponseReceivedEndpoints ?? []), ...(res?.onResponseReceivedActions ?? [])]
  let token: string | null = null
  for (const a of actions) {
    const items: any[] = (a.reloadContinuationItemsCommand ?? a.appendContinuationItemsAction)?.continuationItems ?? []
    const last = items.at(-1)?.continuationItemRenderer
    token = last?.continuationEndpoint?.continuationCommand?.token ?? norm.first(last?.button, 'continuationCommand')?.token ?? token
  }
  return token
}

export async function commentList(ctx: Ctx) {
  const c = yt(ctx)
  const id = videoId(ctx.args.item!)
  let token = ctx.cursor
  if (!token) {
    const next = await api.next(c, id)
    token = commentsToken(next)
    if (!token) {
      // 关闭评论时评论区只有一条提示（「Comments are turned off」）；正在直播的视频只有直播聊天，没有评论区
      const live = norm.first(next, 'liveChatRenderer') != null
      const shown = norm.text(norm.first(norm.collect(next, 'itemSectionRenderer').find((x) => x.sectionIdentifier === 'comment-item-section'), 'messageRenderer')?.text)
      throw new CatbusError('UPSTREAM', live ? '正在直播的视频没有评论区，只有直播聊天' : `这个视频没有评论区${shown ? `：${shown}` : '（可能关闭了评论）'}`, {
        hint: live ? `catbus youtube live history ${id}` : null,
        detail: { id },
      })
    }
  }
  const res = await api.nextMore(c, token)
  return page(norm.comments(res, id), res, commentsPageToken(res))
}

export async function commentReplies(ctx: Ctx) {
  const c = yt(ctx)
  const id = videoId(ctx.args.item!)
  let token = ctx.cursor
  if (!token) {
    const comment = ctx.args.comment!.trim()
    if (comment.includes('.')) throw new CatbusError('USAGE', 'YouTube 的回复没有下一级回复，传根评论 ID', { hint: `根评论 ID 是 ${comment.slice(0, comment.indexOf('.'))}` })
    token = repliesToken(id, comment, await ownerOfVideo(c, id))
  }
  const res = await api.nextMore(c, token)
  return page(norm.comments(res, id), res)
}

// ================================================================ series（播放列表）

/** 别人的：频道「播放列表」tab，只有公开的。me：「你的播放列表」页（FEplaylist_aggregation），含私享的。 */
export async function seriesList(ctx: Ctx) {
  const c = yt(ctx)
  const res = ctx.cursor
    ? await api.browseMore(c, ctx.cursor)
    : ctx.args.user === 'me'
      ? await api.browse(c, 'FEplaylist_aggregation')
      : await api.browse(c, await channelId(c, ctx.args.user!), CHANNEL_TAB.playlists)
  return page(norm.playlists(res), res)
}

export async function seriesItems(ctx: Ctx) {
  const c = yt(ctx)
  const res = ctx.cursor ? await api.browseMore(c, ctx.cursor) : await api.browse(c, `VL${playlistId(ctx.args.series!)}`)
  if (!ctx.cursor && !res?.metadata?.playlistMetadataRenderer && !norm.first(res, 'lockupViewModel')) {
    throw new CatbusError('UPSTREAM', `播放列表不存在或不可见：${ctx.args.series}`, { detail: { alerts: res?.alerts ?? null } })
  }
  return page(norm.videos(res), res)
}

// ================================================================ feed / history / notice

const FEED: Record<string, string> = { recommend: 'FEwhat_to_watch', following: 'FEsubscriptions' }

export async function feedList(ctx: Ctx) {
  const c = yt(ctx)
  const res = await myBrowse(c, ctx, FEED[(ctx.options.kind as string) ?? 'recommend']!)
  return page(norm.videos(res), res)
}

export async function historyList(ctx: Ctx) {
  const c = yt(ctx)
  const res = await myBrowse(c, ctx, 'FEhistory')
  return page(norm.videos(res), res)
}

export async function noticeList(ctx: Ctx) {
  const c = yt(ctx)
  const res = ctx.cursor
    ? await c.innertube('notification/get_notification_menu', { ctoken: ctx.cursor })
    : await c.innertube('notification/get_notification_menu', { notificationsMenuRequestType: 'NOTIFICATIONS_MENU_REQUEST_TYPE_INBOX' })
  // 「加载更多」是 continuationItemRenderer.continuationEndpoint.getNotificationMenuEndpoint.ctoken，不是 continuationCommand
  const token: string | null = norm.first(norm.collect(res, 'continuationItemRenderer').at(-1), 'getNotificationMenuEndpoint')?.ctoken ?? null
  return page(norm.collect(res, 'notificationRenderer').map(norm.notification), res, token)
}

export async function noticeCount(ctx: Ctx) {
  const c = yt(ctx)
  const res = await c.innertube('notification/get_unseen_count', {})
  const unseen = norm.first(res, 'updateNotificationsUnseenCountAction')?.unseenCount ?? norm.first(res, 'unseenCount')
  return n.noticeCount({ total: Number(unseen) || 0 }, res)
}

// ================================================================ keyword

export async function keywordSuggest(ctx: Ctx): Promise<Keyword[]> {
  const res = await yt(ctx).suggest(ctx.args.prefix!)
  const list: any[] = Array.isArray(res?.[1]) ? res[1] : []
  return list.map((x) => n.keyword({ text: String(Array.isArray(x) ? x[0] : x) }, x))
}

// ================================================================ live

export async function liveSearch(ctx: Ctx) {
  const c = yt(ctx)
  const res = ctx.cursor ? await api.searchMore(c, ctx.cursor) : await api.search(c, ctx.args.keyword!, searchParams({ live: true }))
  return page(norm.collect(res, 'videoRenderer').filter(norm.isLiveRenderer).map(norm.liveRenderer), res)
}

export async function liveGet(ctx: Ctx) {
  const c = yt(ctx)
  const id = videoId(ctx.args.room!)
  const next = await api.next(c, id)
  const room = norm.watchLive(id, next)
  if (room) return room
  // watch 页没有主信息：视频不存在、私享等，原因在 player 里
  const player = await api.player(c, id)
  assertVideo(c.ctx, player, id)
  return norm.liveRoom(player, next)
}

/**
 * 打开直播聊天：watch 页只给默认视图「Top chat」（YouTube 筛选过的）的 token，用它拉一次之后，
 * 响应头的视图菜单里才有可用的「Live chat」（全部消息）token，再切过去。返回第一批消息（最近的历史）。
 */
async function openChat(c: YtClient, id: string): Promise<any> {
  const chat = norm.first(await api.next(c, id), 'liveChatRenderer')
  const token = norm.first(chat?.continuations, 'continuation')
  if (typeof token !== 'string') {
    throw new CatbusError('UPSTREAM', '这个视频没有直播聊天（不在直播，或者关闭了聊天）', { hint: `先用 catbus youtube live get ${id} 看直播状态`, detail: { id } })
  }
  const res = await api.liveChat(c, token)
  const views: any[] = norm.first(res?.continuationContents?.liveChatContinuation?.header, 'subMenuItems') ?? []
  const all = norm.first(views.find((v) => /live chat/i.test(v.title ?? '') && !v.selected)?.continuation, 'continuation')
  return typeof all === 'string' ? api.liveChat(c, all) : res
}

function chatEvents(res: any): Event[] {
  const actions: any[] = res?.continuationContents?.liveChatContinuation?.actions ?? []
  return actions.map(norm.chatEvent).filter((e): e is Event => e != null)
}

/** 下一次轮询的 token 与等待时间：invalidation / timed / reload 三种 continuation 取第一个。 */
function chatNext(res: any): { token: string | null; wait: number } {
  const cont = res?.continuationContents?.liveChatContinuation?.continuations?.[0] ?? {}
  const data: any = Object.values(cont)[0] ?? {}
  return { token: data.continuation ?? null, wait: Math.min(Math.max(Number(data.timeoutMs) || 5000, 1000), 10_000) }
}

/**
 * 发直播聊天消息：登录后打开聊天，输入框里带发送用的 params；没有输入框时（未登录、仅会员可发、慢速模式等）
 * 返回里是一段说明文字，原样报出。YouTube 没有礼物接口（Super Chat 要付款），不支持 --gift。
 */
export async function liveSend(ctx: Ctx) {
  const c = yt(ctx)
  if (!c.loggedIn) throw authError(ctx, '发直播聊天需要登录')
  const id = videoId(ctx.args.room!)
  const chat = await openChat(c, id)
  const params = norm.first(chat, 'sendLiveChatMessageEndpoint')?.params
  if (typeof params !== 'string') {
    const panel = norm.first(chat?.continuationContents?.liveChatContinuation?.actionPanel, 'liveChatRestrictedParticipationRenderer')
    throw new CatbusError('UPSTREAM', `不能在这个直播间发消息${panel ? `：${norm.text(panel.message) ?? ''}` : ''}`, { hint: '常见原因：只有会员可以发言、账号没有频道、直播已结束', detail: { id } })
  }
  const res = await api.sendLiveChat(c, params, ctx.args.text!, rand.uuid4())
  checkWrite(res, '发直播聊天')
  const msg = norm.first(res, 'liveChatTextMessageRenderer')
  if (!msg?.id) throw new CatbusError('UPSTREAM', '消息已提交，但返回里没有这条消息', { hint: `用 catbus youtube live history ${id} 确认`, detail: { keys: Object.keys(res ?? {}) } })
  return { id: msg.id }
}

export async function liveHistory(ctx: Ctx) {
  return chatEvents(await openChat(yt(ctx), videoId(ctx.args.room!)))
}

/**
 * 直播聊天没有长连接，按服务端给的间隔轮询 get_live_chat。打开聊天时拿到的第一批是最近的历史消息，不输出。
 * 断网重连时用上一次的 token 续上（不跳过）；其他错误（token 失效等）重新打开聊天。
 */
export function liveListen(ctx: Ctx) {
  return (async function* () {
    const c = yt(ctx)
    const id = videoId(ctx.args.room!)
    let token: string | null = null
    const poll = (t: string) =>
      api.liveChat(c, t).catch((err) => {
        if (!(err instanceof CatbusError && err.code === 'NETWORK')) token = null
        throw err
      })
    yield* reconnecting(ctx, async function* () {
      let res = token ? await poll(token) : await openChat(c, id)
      if (token) yield* chatEvents(res)
      while (!ctx.signal.aborted) {
        const next = chatNext(res)
        token = next.token
        if (!token) throw new CatbusError('UPSTREAM', '直播聊天已结束', { detail: { id } })
        await rand.sleep(next.wait, ctx.signal)
        if (ctx.signal.aborted) return
        res = await poll(token)
        yield* chatEvents(res)
      }
    })
  })()
}

// ================================================================ 写操作

/**
 * 写操作的结果检查：InnerTube 在业务失败时也可能返回 200，状态在 status / actionResult(s) 里，
 * 或者只给一个弹错误提示的 showErrorAction（例如没有频道的账号发评论：「Comment failed to post.」）。
 */
function checkWrite(res: any, what: string, hint?: string): void {
  const shown = norm.first(res, 'showErrorAction')
  if (shown) {
    const text = norm.collect(shown, 'simpleText').find(Boolean) ?? norm.text(norm.first(shown, 'text'))
    throw new CatbusError('UPSTREAM', `${what}失败${text ? `：${text}` : ''}`, { hint: hint ?? null, detail: { action: 'showErrorAction' } })
  }
  const status: string | undefined = res?.status ?? res?.actionResult?.status ?? res?.actionResults?.[0]?.status
  if (status && status !== 'STATUS_SUCCEEDED') {
    throw new CatbusError('UPSTREAM', `${what}失败：${status}`, { detail: { status, feedback: (res?.actionResult ?? res?.actionResults?.[0])?.feedback ?? null } })
  }
}

/** 对一个目标的写操作：解析目标 → 调接口 → 检查结果 → 返回 `{id}`。 */
function write(target: (c: YtClient, ctx: Ctx) => string | Promise<string>, what: string, op: (c: YtClient, id: string) => Promise<unknown>) {
  return async (ctx: Ctx) => {
    const c = yt(ctx)
    const id = await target(c, ctx)
    checkWrite(await op(c, id), what)
    return { id }
  }
}

const channelArg = (c: YtClient, ctx: Ctx) => channelId(c, ctx.args.user!)
const videoArg = (_: YtClient, ctx: Ctx) => videoId(ctx.args.item!)

/**
 * 订阅 / 取消订阅：登录态失效时接口照样返回 200，只是按钮状态（updateSubscribeButtonAction.subscribed）没变，
 * 所以要核对它。
 */
function subscription(on: boolean) {
  return async (c: YtClient, id: string) => {
    const res = await (on ? api.subscribe(c, id) : api.unsubscribe(c, id))
    if (norm.first(res, 'updateSubscribeButtonAction')?.subscribed === on) return res
    const what = on ? '订阅' : '取消订阅'
    if (!(await meOrNull(c))) throw authError(c.ctx, `${what}没有生效：登录态已失效`)
    throw new CatbusError('UPSTREAM', `${what}没有生效`, { hint: '确认频道存在，且不是自己的频道', detail: { id } })
  }
}

export const userFollow = write(channelArg, '订阅', subscription(true))
export const userUnfollow = write(channelArg, '取消订阅', subscription(false))
export const itemLike = write(videoArg, '点赞', (c, id) => api.like(c, 'like', id))
export const itemUnlike = write(videoArg, '取消点赞', (c, id) => api.like(c, 'removelike', id))
/** 收藏即「稍后观看」（WL）。 */
export const itemCollect = write(videoArg, '加入稍后观看', (c, id) => api.editPlaylist(c, 'WL', [{ addedVideoId: id, action: 'ACTION_ADD_VIDEO' }]))
/**
 * 移出稍后观看：WL 不接受按视频 ID 删除（ACTION_REMOVE_VIDEO_BY_VIDEO_ID 回 403），要用列表里这一项的 setVideoId，
 * 与页面「Remove from Watch later」菜单发的请求相同。只查列表前 5 页。
 */
export const itemUncollect = write(videoArg, '移出稍后观看', async (c, id) => {
  let res = await api.browse(c, 'VLWL')
  for (let page = 1; ; page++) {
    const setVideoId = norm.setVideoId(res, id)
    if (setVideoId) return api.editPlaylist(c, 'WL', [{ setVideoId, action: 'ACTION_REMOVE_VIDEO' }])
    const token = norm.nextToken(res)
    if (!token || page >= 5) break
    res = await api.browseMore(c, token)
  }
  throw new CatbusError('UPSTREAM', `稍后观看里没有这个视频：${id}`, { hint: 'catbus youtube user collects me' })
})

/** 视频所属频道：评论点赞的 action 要带它。 */
async function ownerOfVideo(c: YtClient, id: string): Promise<string> {
  const owner = norm.watchChannel(await api.next(c, id))
  if (owner) return owner
  const player = await api.player(c, id)
  assertVideo(c.ctx, player, id)
  return player.videoDetails.channelId
}

/** `--reply-to` 给根评论或某条回复：回复都挂在根评论下。 */
export async function commentAdd(ctx: Ctx) {
  const c = yt(ctx)
  const id = videoId(ctx.args.item!)
  const to = (ctx.options.replyTo as string | undefined)?.trim()
  const root = to?.split('.')[0]
  const res = root ? await api.createReply(c, ctx.args.text!, createReplyParams(id, root)) : await api.createComment(c, ctx.args.text!, createCommentParams(id))
  checkWrite(res, '发表评论', '常见原因：账号没有开 YouTube 频道；视频关闭了评论；视频正在直播（只有直播聊天）；视频是私享的（YouTube 不支持评论私享视频）')
  const created = norm.comments(res, id)[0]
  if (!created) throw new CatbusError('UPSTREAM', '评论已提交，但返回里没有新评论', { hint: `用 catbus youtube comment list ${id} 确认`, detail: { keys: Object.keys(res ?? {}) } })
  return created
}

async function actOnComment(ctx: Ctx, kind: 'like' | 'unlike' | 'delete', what: string) {
  const c = yt(ctx)
  const id = videoId(ctx.args.item!)
  const comment = ctx.args.comment!.trim()
  const res = await api.commentAction(c, [commentAction(kind, id, comment, await ownerOfVideo(c, id))])
  checkWrite(res, what)
  return { id: comment }
}

export const commentLike = (ctx: Ctx) => actOnComment(ctx, 'like', '点赞评论')
export const commentUnlike = (ctx: Ctx) => actOnComment(ctx, 'unlike', '取消点赞评论')
/** 只能删自己的评论。 */
export const commentDelete = (ctx: Ctx) => actOnComment(ctx, 'delete', '删除评论')

// ================================================================ Studio：发布、自己的视频、删除

/** 自己频道上传的视频，按发布时间倒序，数据来自 Studio 的 creator/list_creator_videos。 */
export async function itemList(ctx: Ctx) {
  const c = yt(ctx)
  if (!c.loggedIn) throw authError(ctx, '查看自己的视频需要登录')
  const cfg = await studioConfig(c)
  const res = await studio(c, cfg, 'creator/list_creator_videos', {
    filter: { and: { operands: [{ channelIdIs: { value: cfg.channelId } }, { videoOriginIs: { value: 'VIDEO_ORIGIN_UPLOAD' } }] } },
    order: 'VIDEO_ORDER_DISPLAY_TIME_DESC',
    pageSize: 30,
    ...(ctx.cursor ? { pageToken: ctx.cursor } : {}),
    mask: {
      videoId: true,
      title: true,
      description: true,
      thumbnailDetails: { all: true },
      lengthSeconds: true,
      privacy: true,
      status: true,
      draftStatus: true,
      timePublishedSeconds: true,
      timeCreatedSeconds: true,
      metrics: { all: true },
    },
  })
  const items = (res?.videos ?? []).map((v: any) => norm.studioVideo(v, cfg.channelId))
  return paged(items, res?.nextPageToken, Boolean(res?.nextPageToken))
}

// ================================================================ 频道

/**
 * 开频道：取开频道对话框（默认名称、推荐的 handle、channelCreationToken），再 create_channel。
 * 已有频道的账号拿不到对话框。开好后把凭证里的用户 ID 换成频道 ID（AGENTS 5.3：有频道时以频道 ID 为准）。
 */
export async function channelCreate(ctx: Ctx) {
  const c = yt(ctx)
  if (!c.loggedIn) throw authError(ctx, '开频道需要登录')
  const dialog = norm.first(await api.channelCreationForm(c), 'channelCreationDialogRenderer')
  const token = dialog?.channelCreationEndpoint?.channelCreationServiceEndpoint?.channelCreationToken
  if (typeof token !== 'string') {
    const existing = await me(c, true)
    if (existing) {
      saveChannel(ctx, existing)
      throw new CatbusError('USAGE', `这个账号已经有频道了：${existing.id}`, { hint: 'catbus youtube user get me' })
    }
    throw new CatbusError('UPSTREAM', '没有拿到开频道的表单', { hint: '到 https://www.youtube.com/create_channel 手动开频道' })
  }
  const o = ctx.options as { name?: string; handle?: string }
  const name = o.name?.trim() || dialog.name
  const handle = o.handle?.trim().replace(/^@/, '') || norm.first(dialog.channelHandleInput, 'channelHandleInputRenderer')?.handle
  if (!name || !handle) throw new CatbusError('USAGE', '需要 --name 和 --handle', { hint: 'catbus youtube channel create --name <名称> --handle <handle>' })
  checkWrite(await api.createChannel(c, token, name, handle), '开频道')
  // create_channel 只回 accountStateToken，不带频道 ID：再查「你的频道」。新频道有时要过几秒才出现在头像菜单里
  let created = await me(c, true)
  for (const ms of CHANNEL_WAIT) {
    if (created) break
    await rand.sleep(ms, ctx.signal)
    created = await me(c, true)
  }
  if (!created) throw new CatbusError('UPSTREAM', '开频道的请求已提交，但还查不到新频道', { hint: '稍后用 catbus youtube user get me 确认' })
  saveChannel(ctx, created, name)
  return norm.channel(await api.browse(c, created.id))
}
