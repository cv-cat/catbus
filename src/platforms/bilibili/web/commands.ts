import { extname } from 'node:path'
import { brotliDecompressSync, inflateSync } from 'node:zlib'
import { GUEST } from '../../../core/auth-store.js'
import { CatbusError } from '../../../core/errors.js'
import { downloadMedia, readMedia } from '../../../core/files.js'
import { imageSize } from '../../../core/image.js'
import { parseJson } from '../../../core/http.js'
import { cookieCredential, finishLogin, freshCredential, loginContext, poll, qrcodeScanned, readPassword, showQrcode, smsLogin } from '../../../core/login.js'
import * as n from '../../../core/normalize.js'
import { parseDuration } from '../../../core/options.js'
import * as pb from '../../../core/pb.js'
import { jsonLoads } from '../../../core/py.js'
import * as rand from '../../../core/rand.js'
import type { HandlerContext } from '../../../core/registry.js'
import { type AuthStatus, type Credential, type Danmaku, type Item, type Media, type Series, type Subtitle, type Vote, withRaw } from '../../../core/schemas.js'
import { openSocket, reconnecting } from '../../../core/stream.js'
import { paged, scope } from '../../../core/toolkit.js'
import * as api from './api.js'
import { Bili, bili, check } from './client.js'
import { CANVAS_1 } from './gaia.js'
import * as geetest from './geetest.js'
import * as norm from './normalize.js'
import { COOKIE_DOMAIN, PROFILE } from './profile.js'
import { DYNAMIC_REPLY_HINT, READ_DYNAMIC_REPLY_HINT, type ReadReplyTarget, resolveDynamic, resolveFolder, resolveItem, resolveReadReplyTarget, resolveReplyTarget, resolveRoom, resolveUser } from './resolve.js'
import { bv2av, encryptPassword } from './sign.js'
import { uploadVideo } from './upos.js'

type Ctx = HandlerContext
const page = (ctx: Ctx) => Number(ctx.cursor ?? 1) || 1

// ================================================================ auth

/** 登录用的临时上下文：凭证是新建的，身份按游客走一遍匿名设备初始化。 */
function guestLoginContext(ctx: Ctx, method: Credential['method']): Ctx {
  return { ...ctx, account: GUEST, credential: freshCredential(ctx, method) }
}

async function completeLogin(ctx: Ctx, b: Bili, refreshToken?: string) {
  const nav = await api.nav(b)
  if (!nav.data?.isLogin) throw new CatbusError('AUTH_REQUIRED', '登录没有成功：cookie 无效或已过期')
  const credential = b.ctx.credential
  if (refreshToken) scope(credential).tokens.refresh_token = refreshToken
  credential.extra.refresh_checked_at = rand.now()
  return finishLogin(ctx, credential, n.accountUser(norm.ref(nav.data.mid, nav.data.uname)!, nav.data.face))
}

export async function authLogin(ctx: Ctx) {
  const method = ctx.options.method as string
  if (method === 'cookie') {
    const credential = cookieCredential(ctx, COOKIE_DOMAIN)
    const b = await bili(loginContext(ctx, credential))
    return completeLogin(ctx, b)
  }
  if (method === 'sms') {
    // 非 TTY 的第二步（--code）沿用第一步保存的设备 cookie，不重新初始化
    const b = ctx.options.code ? new Bili(guestLoginContext(ctx, 'sms')) : await bili(guestLoginContext(ctx, 'sms'))
    return smsLogin(ctx, {
      send: async (phone) => {
        const gt = await geetest.solve(b)
        const r = await api.smsSend(b, phone, gt)
        check(ctx, r)
        return { phone, captcha_key: r.data.captcha_key, cookies: [...b.jar.cookies] }
      },
      verify: async (state, code) => {
        b.jar.cookies.splice(0, b.jar.cookies.length, ...(state.cookies as Credential['scopes'][string]['cookies']))
        const r = await api.smsLogin(b, state.phone, code, state.captcha_key)
        check(ctx, r)
        return completeLogin(ctx, b, r.data?.refresh_token)
      },
    })
  }
  const b = await bili(guestLoginContext(ctx, method as Credential['method']))
  if (method === 'qrcode') {
    const gen = await api.qrcodeGenerate(b)
    check(ctx, gen)
    await showQrcode(ctx, gen.data.url, '请用 B 站 App 扫码并确认')
    let last: number | null = null
    const token = await poll(async () => {
      const r = await api.qrcodePoll(b, gen.data.qrcode_key, CANVAS_1)
      const code = r.data?.code
      if (code === 0) return r.data.refresh_token ?? ''
      if (code === 86038) throw new CatbusError('AUTH_REQUIRED', '二维码已失效', { hint: '重新执行 catbus bilibili auth login' })
      if (code === 86090 && last !== code) qrcodeScanned(ctx)
      last = code ?? null
      return undefined
    })
    return completeLogin(ctx, b, token)
  }
  if (method === 'password') {
    const username = ctx.options.username as string | undefined
    if (!username) throw new CatbusError('USAGE', '账密登录需要 --username', { hint: 'catbus bilibili auth login --method password --username <手机号或邮箱> --password-stdin' })
    const password = await readPassword(ctx)
    const gt = await geetest.solve(b)
    const key = await api.loginKey(b)
    check(ctx, key)
    const r = await api.passwordLogin(b, username, encryptPassword(key.data.hash, password, key.data.key), gt)
    check(ctx, r)
    return completeLogin(ctx, b, r.data?.refresh_token)
  }
  throw new CatbusError('USAGE', `不支持的登录方式：${method}`)
}

export async function authStatus(ctx: Ctx): Promise<AuthStatus> {
  const b = await bili(ctx)
  const nav = await api.nav(b)
  const d = nav.data ?? {}
  const sess = b.jar.cookies.find((c) => c.name === 'SESSDATA')
  return {
    logged_in: Boolean(d.isLogin),
    user: d.isLogin ? n.accountUser(norm.ref(d.mid, d.uname), d.face) : null,
    method: d.isLogin ? ctx.credential.method : null,
    expires_at: d.isLogin && sess?.expires ? n.time(sess.expires) : null,
  }
}

/** 服务端登出：`auth logout` 删除本地凭证前调用。 */
export async function serverLogout(ctx: Ctx): Promise<void> {
  const b = new Bili(ctx)
  if (b.isLogin && b.csrf) await api.logout(b)
}

// ================================================================ user

export async function userGet(ctx: Ctx) {
  const b = await bili(ctx)
  if (ctx.args.user === 'me') {
    const nav = await api.nav(b)
    check(ctx, nav)
    return norm.navUser(nav.data)
  }
  return norm.spaceUser(await api.userInfo(b, await resolveUser(b, ctx.args.user!)))
}

export async function userSearch(ctx: Ctx) {
  const b = await bili(ctx)
  const p = page(ctx)
  const d = await api.searchType(b, ctx.args.keyword!, 'totalrank', p, 'bili_user')
  const list = (d.result ?? []).map(norm.searchUser)
  return paged(list, p + 1, p < Number(d.numPages ?? 0))
}

const FACE_TYPES = new Set(['image/jpeg', 'image/png'])
const FACE_MAX = 2 * 1024 * 1024

/** 改资料返回的业务码：顶层 code 为 0 时，昵称重复等错误还可能放在 data.code 里。 */
const PROFILE_ERRORS: Record<number, string> = {
  40012: '头像格式不对，只支持 png / jpg',
  40013: '头像超过 2MB',
  40014: '昵称已被占用',
  40015: '签名含敏感词',
  40021: '签名不能含表情图片',
  40022: '签名太长，最多 70 字',
  61001: '改昵称需要先绑定手机',
  61002: '改昵称需要换绑非 170 / 171 号段的手机',
}

function checkProfile(ctx: Ctx, body: any): void {
  const top = Number(body?.code ?? 0)
  const bad = top !== 0 ? top : Number(body?.data?.code ?? 0)
  if (bad === 0) return
  const known = PROFILE_ERRORS[bad]
  // 表里没有的顶层错误码交给通用的 check（登录失效、风控等）
  if (top !== 0 && !known) check(ctx, body)
  const names: string[] = (body?.data?.name_list ?? []).map(String)
  throw new CatbusError('UPSTREAM', known ?? String(body?.data?.message || `B 站返回错误 ${bad}`), {
    hint: names.length ? `可用的昵称：${names.join('、')}` : undefined,
    detail: { code: bad, message: body?.data?.message ?? body?.message ?? null },
  })
}

/**
 * 改当前账号的资料（非上游）。只给 --bio 时走签名接口；给了 --name 时先查改名资格，再按网页端的做法整表提交（签名、性别、生日原样带上）。
 * 签名改完要审核，空间页和个人中心都要过一会儿才变：返回的昵称、签名用提交的值，其余取自空间资料。
 */
export async function userUpdate(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const o = ctx.options as { name?: string; avatar?: string; bio?: string }
  let face: string | null = null
  if (o.avatar != null) {
    const file = await readMedia(b.http, o.avatar)
    if (!FACE_TYPES.has(file.contentType)) throw new CatbusError('USAGE', `头像只支持 png / jpg：${o.avatar}`)
    if (file.data.length > FACE_MAX) throw new CatbusError('USAGE', `头像超过 2MB：${o.avatar}`)
    const r = await api.updateFace(b, file.data, file.filename, file.contentType)
    checkProfile(ctx, r)
    // data 是新头像的地址（bfs 按内容寻址，传同一张图地址不变）
    face = n.url(r?.data)
  }
  if (o.name != null) {
    const allow = await api.unameUpdateMessage(b)
    if (allow?.allow === false) {
      throw new CatbusError('UPSTREAM', `现在不能改昵称：${allow.uname_message || '平台没有说明原因'}`, { detail: { code: null, message: allow.uname_message ?? null } })
    }
    const cur = await api.memberAccount(b)
    checkProfile(
      ctx,
      await api.updateMember(b, {
        uname: o.name,
        usersign: o.bio ?? String(cur?.sign ?? ''),
        sex: String(cur?.sex ?? '保密'),
        birthday: String(cur?.birthday ?? ''),
      }),
    )
  } else if (o.bio != null) {
    checkProfile(ctx, await api.updateSign(b, o.bio))
  }
  const user = norm.spaceUser(await api.userInfo(b, b.mid))
  if (o.name != null) user.name = o.name
  if (o.bio != null) user.bio = o.bio
  if (face) user.avatar = face
  return user
}

const USER_ORDER: Record<string, string> = { latest: 'pubdate', views: 'click', collects: 'stow' }

export async function userItems(ctx: Ctx) {
  const b = await bili(ctx)
  const mid = await resolveUser(b, ctx.args.user!)
  const p = page(ctx)
  const order = USER_ORDER[(ctx.options.sort as string) ?? 'latest'] ?? 'pubdate'
  const d = await api.userVideos(b, mid, p, 42, order, (ctx.options.keyword as string | undefined) ?? '')
  const list = (d.list?.vlist ?? []).map(norm.spaceVideo)
  const total = Number(d.page?.count ?? 0)
  return paged(list, p + 1, list.length > 0 && p * Number(d.page?.ps ?? 42) < total)
}

// ================================================================ item

export async function itemGet(ctx: Ctx) {
  const b = await bili(ctx)
  const { bvid } = await resolveItem(b, ctx.args.item!)
  return norm.video(await api.videoInfo(b, bvid))
}

/** --sort → 上游 search_type 的 order。视频：totalrank / click / pubdate / stow；专栏没有「收藏多」（它的取值是 totalrank / pubdate / click / attention / scores）。 */
const SEARCH_ORDER: Record<'video' | 'article', Record<string, string>> = {
  video: { general: 'totalrank', views: 'click', latest: 'pubdate', collects: 'stow' },
  article: { general: 'totalrank', views: 'click', latest: 'pubdate' },
}

/** --type → 上游 search_type：video 视频、article 专栏。 */
export async function itemSearch(ctx: Ctx) {
  const type = ctx.options.type === 'article' ? 'article' : 'video'
  const article = type === 'article'
  const sort = (ctx.options.sort as string | undefined) ?? 'general'
  const order = SEARCH_ORDER[type][sort]
  if (!order) throw new CatbusError('UNSUPPORTED', `bilibili 的专栏搜索不支持 --sort ${sort}`, { hint: '专栏搜索的 --sort 可以是 general、views、latest' })
  const b = await bili(ctx)
  const p = page(ctx)
  const d = await api.searchType(b, ctx.args.keyword!, order, p, type)
  const result: any[] = d.result ?? []
  // 视频搜索会混进课程、广告卡片，只留真正的稿件（上游 search_by_num）
  const list = article ? result.filter((v) => v.id).map(norm.searchArticle) : result.filter((v) => v.type === 'video' && v.bvid).map(norm.searchVideo)
  return paged(list, p + 1, p < Number(d.numPages ?? 0))
}

/** 相关推荐：稿件完整信息里的 Related（上游 get_video_detail）。 */
export async function itemRelated(ctx: Ctx) {
  const b = await bili(ctx)
  const { bvid } = await resolveItem(b, ctx.args.item!)
  const d = await api.videoDetail(b, bvid)
  return paged((d?.Related ?? []).filter((v: any) => v.bvid).map(norm.video), null, false)
}

export async function itemList(ctx: Ctx) {
  const b = await bili(ctx)
  const p = page(ctx)
  const d = await api.myArchives(b, p)
  const list = (d.arc_audits ?? []).map(norm.archive)
  return paged(list, p + 1, p * Number(d.page?.ps ?? 20) < Number(d.page?.count ?? 0))
}

/**
 * 播放地址：DASH 取最高画质的视频轨和音频轨；`all` 时给出全部轨道（--all-tracks：视频按画质、码率从高到低，
 * 音频含杜比全景声，按码率从高到低）。老稿件是 durl 整段。
 */
async function playMedia(b: Bili, bvid: string, cid: string | number, all = false): Promise<Media[]> {
  const d = await api.playUrl(b, bvid, cid)
  if (d.dash) {
    const duration = n.seconds(d.dash.duration)
    const videos = [...(d.dash.video ?? [])].sort((a: any, c: any) => c.id - a.id || c.bandwidth - a.bandwidth)
    const audios = [...(d.dash.audio ?? []), ...(d.dash.flac?.audio ? [d.dash.flac.audio] : []), ...(all ? (d.dash.dolby?.audio ?? []) : [])].sort(
      (a: any, c: any) => c.bandwidth - a.bandwidth,
    )
    const video = (v: any) => n.media({ id: String(v.id), type: 'video', url: v.baseUrl ?? v.base_url, width: v.width, height: v.height, duration }, v)
    const audio = (a: any) => n.media({ id: String(a.id), type: 'audio', url: a.baseUrl ?? a.base_url, duration }, a)
    if (all) return [...videos.map(video), ...audios.map(audio)]
    return [...videos.slice(0, 1).map(video), ...audios.slice(0, 1).map(audio)]
  }
  return (d.durl ?? []).map((x: any) => n.media({ id: String(x.order), type: 'video', url: x.url, duration: n.seconds(x.length / 1000) }, x))
}

export async function itemMedia(ctx: Ctx) {
  const b = await bili(ctx)
  const { bvid } = await resolveItem(b, ctx.args.item!)
  const info = await api.videoInfo(b, bvid)
  return playMedia(b, bvid, info.cid, ctx.options.allTracks === true)
}

export async function itemDownload(ctx: Ctx) {
  const b = await bili(ctx)
  const { bvid } = await resolveItem(b, ctx.args.item!)
  const info = await api.videoInfo(b, bvid)
  const media = await playMedia(b, bvid, info.cid)
  return downloadMedia(ctx, b.http, bvid, media, {
    title: info.title,
    headers: [
      ['user-agent', PROFILE.ua],
      ['referer', 'https://www.bilibili.com/'],
    ],
    ext: (m) => (m.type === 'audio' ? 'm4a' : 'mp4'),
  })
}

async function likeItem(ctx: Ctx, on: boolean) {
  const b = await bili(ctx)
  b.requireLogin()
  const { bvid } = await resolveItem(b, ctx.args.item!)
  await api.like(b, bvid, on)
  return { id: bvid }
}
export const itemLike = (ctx: Ctx) => likeItem(ctx, true)
export const itemUnlike = (ctx: Ctx) => likeItem(ctx, false)

/** --folder 指定收藏夹（上游 favour 的 add_media_ids）；不给时收进第一个收藏夹。 */
export async function itemCollect(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const { bvid, aid } = await resolveItem(b, ctx.args.item!)
  await api.favour(b, aid, (ctx.options.folder as string | undefined) ?? '')
  return { id: bvid }
}

/**
 * --folder 指定从哪些收藏夹移出（上游 favour 的 del_media_ids）。不给时从所有收着它的收藏夹移出：
 * 上游没有查「哪些收藏夹收着它」的方法，用收藏夹列表多带 rid 时返回的 fav_state 判断（非上游，见 api.favFoldersOf）；
 * 服务端没返回 fav_state 时退回到从全部收藏夹移出。一个收藏夹都没收着它时不发请求，照样返回成功。
 */
export async function itemUncollect(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const { bvid, aid } = await resolveItem(b, ctx.args.item!)
  let del = ctx.options.folder as string | undefined
  if (!del) {
    const folders: any[] = (await api.favFoldersOf(b, aid))?.list ?? []
    const known = folders.some((f) => f.fav_state != null)
    if (!known) ctx.log.debug('收藏夹列表没有返回 fav_state，从全部收藏夹移出')
    del = folders
      .filter((f) => !known || f.fav_state === 1)
      .map((f) => f.id)
      .join(',')
    if (!del) ctx.log.info(`${bvid} 不在任何收藏夹里`)
  }
  if (del) await api.favour(b, aid, '', del)
  return { id: bvid }
}

/** `--schedule`：B 站定时发布要求时间在 2 小时后、15 天内，转成 unix 秒。 */
function scheduleSeconds(input: string): number {
  const sec = Math.floor(Date.parse(input) / 1000)
  if (!Number.isFinite(sec)) throw new CatbusError('USAGE', `无法识别的时间：${input}`, { hint: 'ISO 8601 带时区，例如 2026-11-05T20:00:00+08:00' })
  const now = Math.floor(rand.now() / 1000)
  if (sec < now + 2 * 3600 || sec > now + 15 * 86400) {
    throw new CatbusError('USAGE', '定时发布时间要在当前时间 2 小时后、15 天内', { hint: 'B 站对定时发布的限制；换个时间，或者去掉 --schedule 直接发布' })
  }
  return sec
}

function publishVote(options: { voteQuestion?: string; voteOption?: string[]; voteOffset?: number }): api.PublishVote | undefined {
  const { voteQuestion, voteOption, voteOffset } = options
  if (voteQuestion == null && voteOption == null && voteOffset == null) return
  // 编辑器按 UTF-16 码元计数：Latin-1 占半个汉字。
  const width = (s: string) => s.replace(/[^\u0000-\u00ff]/g, 'xx').length
  const question = voteQuestion?.trim()
  if (!question || width(question) > 24) throw new CatbusError('USAGE', '--vote-question 需要 1–12 个汉字或等宽文本')
  if (!Array.isArray(voteOption) || voteOption.length < 2 || voteOption.length > 4) {
    throw new CatbusError('USAGE', '--vote-option 需要给出 2–4 次')
  }
  const choices = voteOption.map((s: string) => s.trim())
  if (choices.some((s) => !s || width(s) > 12 || s.includes(';')) || new Set(choices).size !== choices.length) {
    throw new CatbusError('USAGE', '选项须非空、互不相同，每项最多 6 个汉字或等宽文本，不能含英文分号')
  }
  const progress = Math.round((voteOffset ?? 0) * 1000)
  if (!Number.isSafeInteger(progress) || (voteOffset ?? 0) < 0) throw new CatbusError('USAGE', '--vote-offset 需要非负秒数')
  return { question, choices, progress }
}

export async function itemPublish(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const o = ctx.options as Record<string, any>
  if (!o.video) throw new CatbusError('USAGE', 'B 站投稿需要 --video', { hint: 'catbus bilibili item publish --video <文件> --title <标题> --tag <标签> --category <分区 id>' })
  if (!o.title) throw new CatbusError('USAGE', 'B 站投稿需要 --title')
  if (!o.tag?.length) throw new CatbusError('USAGE', 'B 站投稿至少需要一个 --tag')
  if (!o.category) throw new CatbusError('USAGE', 'B 站投稿需要 --category（分区 id）', { hint: 'catbus bilibili item categories' })
  const topics = o.topic as string[] | undefined
  const topicName = typeof o.topicName === 'string' ? o.topicName.trim() : ''
  const rawTopic = topics?.[0]
  const topicId = rawTopic === undefined ? undefined : Number(rawTopic)
  if ((topics !== undefined || o.topicName !== undefined) &&
      (topics?.length !== 1 || !rawTopic || !/^[1-9]\d*$/.test(rawTopic) || !Number.isSafeInteger(topicId) || !topicName)) {
    throw new CatbusError('USAGE', 'B 站投稿话题须同时提供一个正整数 --topic ID 和非空 --topic-name')
  }
  const dtime = o.schedule ? scheduleSeconds(o.schedule) : undefined
  const vote = publishVote(o)
  const video = await uploadVideo(b, await readMedia(b.http, o.video))
  const cover = o.cover ? await uploadCover(b, o.cover, '16:9') : ''
  const cover43 = o.cover43 ? await uploadCover(b, o.cover43, '4:3') : ''
  if (vote) await api.preconfigureVote(b, video.biz_id, vote)
  const d = await api.submitArchive(b, {
    videos: [video],
    title: o.title,
    tid: Number(o.category),
    tag: (o.tag as string[]).join(','),
    cover,
    cover43,
    desc: o.text ?? '',
    copyright: o.source ? 2 : 1,
    source: o.source ?? '',
    private: o.visibility === 'private',
    dynamic: o.dynamic ?? '',
    dtime,
    noReprint: o.allowReprint ? 0 : 1,
    topicId,
    topicName: topicId === undefined ? undefined : topicName,
  })
  if (o.series) await joinSeason(b, String(o.series), { aid: Number(d.aid) || Number(bv2av(d.bvid)), cid: Number(video.biz_id), title: String(o.title), bvid: d.bvid })
  return n.item({ id: d.bvid, kind: 'video', url: norm.videoUrl(d.bvid), title: o.title, text: o.text ?? null, cover: cover || null, status: 'reviewing' }, d)
}

export async function itemEdit(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const o = ctx.options as Record<string, any>
  const { aid, bvid } = await resolveItem(b, ctx.args.item!)
  const aidNum = Number(aid)
  if (!['video', 'title', 'text', 'cover', 'cover43', 'schedule', 'tag', 'category', 'visibility'].some((k) => o[k] != null)) {
    throw new CatbusError('USAGE', '没有要改的内容', {
      hint: 'catbus bilibili item edit <BV> [--cover <16:9>] [--cover43 <4:3>] [--title ...] [--text ...] [--tag ...] [--schedule <ISO 时间>|none]；给出 --video 时替换视频',
    })
  }
  const view: any = await api.archiveView(b, aidNum)
  const A = view?.archive
  if (!A) throw new CatbusError('UPSTREAM', '找不到这条稿件（可能已被删除）')
  const videos = o.video ? [await replaceVideo(b, o.video, A)] : keepVideos(view?.videos, A)
  const cover = o.cover ? await uploadCover(b, o.cover, '16:9') : String(A.cover ?? '')
  const cover43 = o.cover43 ? await uploadCover(b, o.cover43, '4:3') : String(A.cover43 ?? '')
  const dtime = o.schedule == null ? Number(A.dtime) || undefined : o.schedule === 'none' ? 0 : scheduleSeconds(o.schedule)
  const d = await api.editArchive(b, {
    aid: aidNum,
    videos,
    title: o.title ?? A.title,
    tid: o.category ? Number(o.category) : Number(A.tid),
    tag: Array.isArray(o.tag) && o.tag.length ? o.tag.join(',') : String(A.tag ?? ''),
    desc: o.text ?? String(A.desc ?? ''),
    cover,
    cover43,
    dtime,
    copyright: Number(A.copyright ?? 1),
    onlySelf: o.visibility == null ? Number(A.is_only_self ?? 0) : o.visibility === 'private' ? 1 : 0,
  })
  return n.item({ id: d.bvid || bvid, kind: 'video', url: norm.videoUrl(d.bvid || bvid), title: o.title ?? A.title, text: o.text ?? A.desc ?? null, cover: cover || null, status: 'reviewing' }, d)
}

// ================================================================ 合集（平台扩展）

const SEASON_PAGE_SIZE = 50
const SEASON_MAX_PAGES = 20

/** 合集参数：合集 ID，或空间页合集链接里的 sid。 */
function seasonIdOf(input: string): string {
  const s = input.trim()
  const m = /[?&]sid=(\d+)/.exec(s) ?? /^(\d+)$/.exec(s)
  if (!m) throw new CatbusError('USAGE', `无法识别的合集：${input}`, { hint: '传合集 ID，或空间页合集链接（带 sid=）' })
  return m[1]!
}

interface SeasonRef {
  id: number
  /** 合集里第一个小节；合集没有小节时为 null。 */
  sectionId: number | null
  title: string
}

/** 按 ID 找合集与它的小节（season/switch 需要小节 ID）。 */
async function findSeason(b: Bili, input: string): Promise<SeasonRef> {
  const want = seasonIdOf(input)
  for (let pn = 1; pn <= SEASON_MAX_PAGES; pn++) {
    const d: any = await api.seasons(b, pn, SEASON_PAGE_SIZE)
    const hit = (d?.seasons ?? []).find((x: any) => String(x?.season?.id ?? '') === want)
    if (hit) {
      const section = (hit.sections?.sections ?? [])[0]
      return { id: Number(want), sectionId: section?.id != null ? Number(section.id) : null, title: String(hit.season?.title ?? '') }
    }
    if ((d?.seasons ?? []).length < SEASON_PAGE_SIZE) break
  }
  throw new CatbusError('USAGE', `找不到合集 ${input}`, { hint: 'catbus bilibili series list 看自己有哪些合集' })
}

/**
 * 把一份稿件挂进合集。发布时顺手加合集：稿件已经发出去了，失败不能当成发布失败，
 * 报 UPSTREAM 并带上 bvid，hint 让用 `series add` 重试。
 */
async function joinSeason(b: Bili, seasonInput: string, target: { aid: number; cid: number; title: string; bvid: string }): Promise<void> {
  const season = await findSeason(b, seasonInput)
  if (season.sectionId == null) throw new CatbusError('USAGE', `合集「${season.title}」没有小节，无法加入`, { hint: '先在网页端给合集建一个小节' })
  try {
    await api.addSeasonEpisodes(b, season.sectionId, [{ aid: target.aid, cid: target.cid, title: target.title }])
  } catch (err) {
    const reason = err instanceof CatbusError ? err.message : err instanceof Error ? err.message : String(err)
    throw new CatbusError('UPSTREAM', `稿件 ${target.bvid} 已发布，但加入合集「${season.title}」失败：${reason}`, {
      hint: `catbus bilibili series add ${season.id} ${target.bvid} 重试`,
      detail: { bvid: target.bvid, season_id: season.id },
    })
  }
}

/** 我的合集列表（创作中心「合集管理」）；只能列自己的，分页沿用 --limit / --cursor / --all。 */
export async function seriesList(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  if (ctx.args.user && ctx.args.user !== 'me') {
    throw new CatbusError('UNSUPPORTED', 'B 站只能列自己创建的合集', { hint: 'catbus bilibili series list' })
  }
  const pn = page(ctx)
  const d: any = await api.seasons(b, pn, SEASON_PAGE_SIZE)
  const mid = b.mid || String(ctx.credential.user?.id ?? '')
  const list: Series[] = (d?.seasons ?? []).map((x: any) => {
    const s = x.season ?? {}
    // season.ep_num 常是 0，集数在「小节」的 epCount 里
    const count = Number(s.ep_num ?? 0) || (x.sections?.sections ?? []).reduce((n: number, sec: any) => n + Number(sec.epCount ?? 0), 0) || (x.part_episodes ?? []).length
    return {
      id: String(s.id ?? ''),
      name: String(s.title ?? ''),
      count,
      url: mid ? `https://space.bilibili.com/${mid}/channel/collectiondetail?sid=${s.id}` : null,
    }
  })
  const total = Number(d?.total ?? list.length)
  const hasMore = pn * SEASON_PAGE_SIZE < total
  return paged(list, hasMore ? String(pn + 1) : undefined, hasMore)
}

/** 把一条已发布的稿件加进合集（挂到合集的第一个小节）。 */
export async function seriesAdd(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const season = await findSeason(b, ctx.args.series!)
  if (season.sectionId == null) throw new CatbusError('USAGE', `合集「${season.title}」没有小节，无法加入`, { hint: '先在网页端给合集建一个小节' })
  const { aid, bvid } = await resolveItem(b, ctx.args.item!)
  const vids: any = await api.archiveVideos(b, Number(aid))
  const cid = Number(vids?.videos?.[0]?.cid)
  if (!cid) throw new CatbusError('UPSTREAM', `读不到稿件 ${bvid} 的 cid`, { detail: { bvid } })
  await api.addSeasonEpisodes(b, season.sectionId, [{ aid: Number(aid), cid, title: String(vids?.archive?.title ?? bvid) }])
  return { id: bvid }
}

export async function seriesSort(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const season = await findSeason(b, ctx.args.series!)
  if (season.sectionId == null) throw new CatbusError('USAGE', `合集「${season.title}」没有小节，无法排序`, { hint: '先在网页端给合集建一个小节' })
  const sec: any = await api.seasonSection(b, Number(season.sectionId ?? season.id))
  const section = sec?.section ?? {}
  const episodes: any[] = sec?.episodes ?? []
  if (episodes.length < 2) return { id: String(season.id), moved: 0 }

  // 取每个稿件的发布时间（/x/web-interface/view，逐条，17 条以内可接受）
  const pub = new Map<string, number>()
  for (const e of episodes) {
    try {
      const v: any = await b.get('https://api.bilibili.com/x/web-interface/view', { query: [['bvid', String(e.bvid)]] })
      pub.set(String(e.bvid), Number(v?.pubdate ?? 0))
    } catch {
      pub.set(String(e.bvid), 0)
    }
  }

  const order = String(ctx.args.order ?? 'asc')
  const sorted = [...episodes].sort((x, y) => {
    const dx = pub.get(String(x.bvid)) ?? 0
    const dy = pub.get(String(y.bvid)) ?? 0
    return order === 'desc' ? dy - dx : dx - dy
  })
  const sorts = sorted.map((e, i) => ({ id: Number(e.id), sort: i + 1 }))
  const changed = sorted.some((e, i) => Number(e.order) !== i + 1)
  if (!changed) return { id: String(season.id), moved: 0 }
  await api.editSectionSorts(b, { id: Number(section.id), seasonId: Number(section.seasonId ?? season.id), title: String(section.title ?? '正片') }, sorts)
  return { id: String(season.id), moved: sorts.length }
}

/** 换视频：先上传，拿到 filename 与 cid（biz_id）。 */
async function replaceVideo(b: Bili, input: string, A: any): Promise<{ filename: string; biz_id: unknown; title: string; desc: string }> {
  const video = await uploadVideo(b, await readMedia(b.http, input))
  return { filename: video.filename, biz_id: video.biz_id, title: A.title, desc: '' }
}

/**
 * 只改资料时沿用原稿的分 P：`x/vu/web/edit` 要求每个分 P 带 filename（上传记录名）与 cid，
 * 这两个值来自编辑页的 `x/vupre/web/archive/view`。
 */
function keepVideos(parts: any[] | undefined, A: any): { filename: string; biz_id: unknown; title: string; desc: string }[] {
  if (!parts?.length) throw new CatbusError('UPSTREAM', '读不到原稿的分 P 列表', { hint: '换视频请加 --video' })
  return parts.map((v: any) => ({ filename: String(v.filename ?? ''), biz_id: v.cid, title: String(v.title ?? A.title), desc: String(v.desc ?? '') }))
}

/** 上传投稿封面，返回图片地址（上游 post_video 里的 upload_cover）。data URL 的类型取扩展名，缺省 jpeg。 */
export async function uploadCover(b: Bili, input: string, expected?: '16:9' | '4:3'): Promise<string> {
  const img = await readMedia(b.http, input)
  const suffix = extname(img.filename).slice(1).toLowerCase() || 'jpeg'
  if (expected) coverRatioHint(b, img.data, input, expected)
  return String((await api.uploadCover(b, img.data, suffix))?.url ?? '')
}

/** 比例对不上只提醒、不中止：B 站会按自己的槽位裁切。 */
function coverRatioHint(b: Bili, data: Uint8Array, input: string, expected: '16:9' | '4:3'): void {
  const size = imageSize(data)
  if (!size?.width || !size.height) return
  const want = expected === '4:3' ? 4 / 3 : 16 / 9
  const got = size.width / size.height
  if (Math.abs(got - want) / want > 0.12) b.ctx.log.warn(`封面 ${input} 的比例是 ${got.toFixed(2)}:1，不是 ${expected}；B 站会按自己的槽位裁切`)
}

/**
 * 撤稿。平台要求先过极验点选，网页端真人也要过；不带验证结果固定返回 340022（上游 delete_archive）。
 * catbus 还不能自动过这一步，报 RISK_CONTROL 时在 hint 里说明。
 */
export async function itemDelete(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const { bvid, aid } = await resolveItem(b, ctx.args.item!)
  try {
    await api.deleteArchive(b, aid)
  } catch (err) {
    if (err instanceof CatbusError && err.code === 'RISK_CONTROL' && (err.detail as { kind?: string } | null)?.kind === 'captcha') {
      throw new CatbusError('RISK_CONTROL', `撤稿需要人机验证：${err.message}`, {
        hint: 'B 站撤稿要先过极验点选（网页端同样如此），catbus 还不能自动通过。请到创作中心手动删除：https://member.bilibili.com/platform/upload-manager/article',
        detail: err.detail,
      })
    }
    throw err
  }
  return { id: bvid }
}

export async function itemCategories(ctx: Ctx) {
  const b = await bili(ctx)
  const d = await api.archivePre(b)
  return (d.typelist ?? []).flatMap((p: any) => [
    n.category({ id: n.id(p.id), name: p.name }, p),
    ...(p.children ?? []).map((c: any) => n.category({ id: n.id(c.id), name: c.name, parent_id: n.id(p.id) }, c)),
  ])
}

// ---------------------------------------------------------------- 扩展：投币、三连、字幕

export async function itemCoin(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const { bvid } = await resolveItem(b, ctx.args.item!)
  await api.addCoin(b, bvid, Number(ctx.options.count ?? 1), Boolean(ctx.options.like))
  return { id: bvid }
}

export async function itemTriple(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const { bvid } = await resolveItem(b, ctx.args.item!)
  await api.triple(b, bvid)
  return { id: bvid }
}

export async function itemSubtitles(ctx: Ctx): Promise<Subtitle[]> {
  const b = await bili(ctx)
  const { bvid, aid } = await resolveItem(b, ctx.args.item!)
  const info = await api.videoInfo(b, bvid)
  const player = await api.playerInfo(b, aid, info.cid)
  const out: Subtitle[] = []
  for (const s of player.subtitle?.subtitles ?? []) {
    const url = n.url(s.subtitle_url)
    let lines: Subtitle['lines'] = []
    if (url) {
      const res = await b.http.request({ url, cookies: false, headers: [['user-agent', PROFILE.ua], ['referer', 'https://www.bilibili.com/']] })
      const body = await parseJson<any>(res)
      lines = (body?.body ?? []).map((l: any) => ({ from: Number(l.from), to: Number(l.to), text: String(l.content ?? '') }))
    }
    out.push({ lang: n.str(s.lan), name: n.str(s.lan_doc), url, lines })
  }
  return out
}

function voteUrl(id: string) {
  return `https://t.bilibili.com/vote/h5/index/#/result?vote_id=${id}`
}

export async function voteCreate(ctx: Ctx) {
  const o = ctx.options
  const labels = o.option as string[]
  const images = (o.image ?? []) as string[]
  const deadline = o.endsAt ? Math.floor(Date.parse(String(o.endsAt)) / 1000) : undefined
  const duration = () => {
    const seconds = deadline === undefined ? Math.floor(parseDuration(String(o.duration)) / 1000) : deadline - rand.nowSeconds()
    if (!Number.isSafeInteger(seconds) || seconds < 1) throw new CatbusError('USAGE', '投票剩余时间须至少为一秒')
    return seconds
  }
  duration()
  const b = await bili(ctx)
  b.requireLogin()
  const mid = Number(b.mid || ctx.credential.user?.id)
  if (!Number.isSafeInteger(mid) || mid < 1) throw new CatbusError('AUTH_REQUIRED', '无法获取投票发起人的 UID，请重新登录')
  const options: { opt_desc: string; img_url?: string }[] = []
  for (const [index, label] of labels.entries()) {
    const image = images[index]
    if (image === undefined) {
      options.push({ opt_desc: label })
      continue
    }
    const file = await readMedia(b.http, image)
    if (!['image/png', 'image/jpeg'].includes(file.contentType)) throw new CatbusError('USAGE', '投票图片须为 PNG 或 JPEG')
    const uploaded = await api.uploadDynamicImage(b, file.data, file.filename, file.contentType)
    if (!uploaded?.image_url) throw new CatbusError('UPSTREAM', 'B 站未返回投票图片地址')
    options.push({ opt_desc: label, img_url: uploaded.image_url })
  }
  // 上传图片可能耗时，按绝对截止时间计算最后一次提交时的剩余秒数。
  const data = await api.createVote(b, {
    title: String(o.title), desc: String(o.text ?? ''), type: images.length ? 1 : 0,
    duration: duration(), vote_publisher: mid, options,
  })
  const id = n.id(data?.vote_id)
  if (!/^[1-9]\d*$/.test(id)) throw new CatbusError('UPSTREAM', 'B 站未返回投票 ID')
  return withRaw({ id, url: voteUrl(id) }, data)
}

export async function voteGet(ctx: Ctx): Promise<Vote> {
  const id = ctx.args.vote!
  if (!/^[1-9]\d*$/.test(id)) throw new CatbusError('USAGE', '投票 ID 是正整数')
  const data = await api.voteInfo(await bili(ctx), id)
  const vote = data?.vote_info
  if (n.id(vote?.vote_id) !== id || !Array.isArray(vote.options)) throw new CatbusError('UPSTREAM', 'B 站未返回所查询的投票详情')
  return withRaw({
    id, url: voteUrl(id), title: vote.title, description: n.str(vote.desc),
    ends_at: n.time(vote.end_time), participants: n.count(vote.join_num) ?? 0,
    options: vote.options.map((option: { opt_idx: number; opt_desc: string; img_url?: string; cnt?: number }) => ({
      id: n.id(option.opt_idx), text: option.opt_desc, image: n.str(option.img_url), votes: n.count(option.cnt) ?? 0,
    })),
  }, data)
}

// ================================================================ comment

/** 评论排序 → 上游 get_replies 的 mode：3 热门、2 时间。 */
const REPLY_MODE: Record<string, number> = { popular: 3, latest: 2 }

/** 动态评论区的业务错误带上解析范围的说明；写操作默认仍只支持纯文字和转发。 */
async function onReplies<T>(t: ReadReplyTarget, run: () => Promise<T>, hint = DYNAMIC_REPLY_HINT): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if ((t.type === 17 || t.type === 11) && err instanceof CatbusError && err.code === 'UPSTREAM') {
      throw new CatbusError('UPSTREAM', err.message, { hint: err.hint ?? hint, detail: err.detail })
    }
    throw err
  }
}

// core 翻页会复制 ctx，但 args 在本次命令内共享；缓存只随 args 存活，不写入登录凭证。
const readReplyTargets = new WeakMap<Ctx['args'], Promise<ReadReplyTarget>>()
function readReplyTarget(b: Bili, ctx: Ctx): Promise<ReadReplyTarget> {
  let target = readReplyTargets.get(ctx.args)
  if (!target) {
    target = resolveReplyTarget(b, ctx.args.item!).then((t) => onReplies(t, () => resolveReadReplyTarget(b, t), READ_DYNAMIC_REPLY_HINT))
    readReplyTargets.set(ctx.args, target)
  }
  return target
}

/** 评论区：稿件 1、专栏 12、纯文字 / 转发动态 17、图文动态相簿 11。 */
export async function commentList(ctx: Ctx) {
  const b = await bili(ctx)
  const t = await readReplyTarget(b, ctx)
  // 游标是 `<上一页的 cursor.pagination_reply.next_offset>~<页序号>`，首页为空（见 api.replies）。
  // 热门评论的 next_offset 常常连着几页不变（进度记在服务端的 session 里，同一个 offset 再请求就是下一页），
  // 带上页序号，免得 core 把它当成游标没变而停止翻页
  const [offset = '', seq = '0'] = (ctx.cursor ?? '').split('~')
  const first = offset === ''
  const d = await onReplies(t, () => api.replies(b, t.oid, t.type, offset, REPLY_MODE[(ctx.options.sort as string) ?? 'popular'] ?? 3), READ_DYNAMIC_REPLY_HINT)
  const list = [...(first ? (d.top_replies ?? []) : []), ...(d.replies ?? [])].map((r: any) => norm.reply(r, t.itemId))
  if (t.type === 17 && first && !list.length) ctx.log.info(`动态 ${t.oid} 的评论区是空的。${READ_DYNAMIC_REPLY_HINT}`)
  const next: string | undefined = d.cursor?.pagination_reply?.next_offset || undefined
  return paged(list, next && `${next}~${Number(seq) + 1}`, !d.cursor?.is_end && list.length > 0 && next != null)
}

/** 视频、专栏、图文动态根评论下的可见楼中楼；页内截断由 core 的 #skip 续读。 */
export async function commentReplies(ctx: Ctx) {
  const root = ctx.args.comment!
  if (!/^\d+$/.test(root)) throw new CatbusError('USAGE', '根评论 ID 是数字', { hint: '传 comment list 输出的根评论 id' })
  const pn = Number(ctx.cursor ?? 1)
  if (!Number.isSafeInteger(pn) || pn < 1) throw new CatbusError('USAGE', '楼中楼分页游标无效', { hint: '原样传入上次返回的 page.cursor' })
  const b = await bili(ctx)
  const t = await readReplyTarget(b, ctx)
  if (t.type === 17) throw new CatbusError('UNSUPPORTED', 'comment replies 尚不支持这种动态的楼中楼', { hint: '动态仅验证图文类型；纯文字和转发动态的楼中楼尚未验证' })
  const d = await api.replyReplies(b, t.itemId, t.oid, root, pn, t.type)
  const list = (d.replies ?? []).map((r: any) => norm.reply(r, t.itemId))
  return paged(list, pn + 1, list.length > 0 && pn * Number(d.page?.size ?? 10) < Number(d.page?.count ?? 0))
}

/** 回复楼中楼：--root 给根评论、--reply-to 给被回复的那条；只给 --reply-to 时它就是根评论（上游 add_reply 的 root / parent）。 */
export async function commentAdd(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const t = await resolveReplyTarget(b, ctx.args.item!)
  const to = ctx.options.replyTo as string | undefined
  const root = (ctx.options.root as string | undefined) ?? to ?? ''
  const text = ctx.options.vote ? `${ctx.args.text}\n\n投票｜${voteUrl(String(ctx.options.vote))}` : ctx.args.text!
  const d = await onReplies(t, () => api.addReply(b, t.oid, text, t.type, root, to ?? ''))
  return d.reply ? norm.reply(d.reply, t.itemId) : n.comment({ id: n.id(d.rpid_str ?? d.rpid), item_id: t.itemId, text, parent_id: to ?? null }, d)
}

export async function commentDelete(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const t = await resolveReplyTarget(b, ctx.args.item!)
  await onReplies(t, () => api.deleteReply(b, t.oid, ctx.args.comment!, t.type))
  return { id: ctx.args.comment! }
}

async function pinComment(ctx: Ctx, on: boolean) {
  const b = await bili(ctx)
  b.requireLogin()
  const t = await resolveReplyTarget(b, ctx.args.item!)
  const rpid = ctx.args.comment!
  await onReplies(t, () => api.pinReply(b, t.oid, rpid, on, t.type))
  return { id: rpid }
}

export const commentPin = (ctx: Ctx) => pinComment(ctx, true)
export const commentUnpin = (ctx: Ctx) => pinComment(ctx, false)

// ================================================================ 弹幕（扩展）

/**
 * 解 DmSegMobileReply：elems=1，每条 id=1 progress=2 mode=3 fontsize=4 color=5 midHash=6 content=7 ctime=8
 * weight=9 pool=11 idStr=12 attr=13。原始字段挂给 --raw（弹幕的类型、颜色、字号）。
 */
export function decodeDanmaku(buf: Uint8Array, bvid: string): Danmaku[] {
  return pb.messages(pb.decode(buf), 1).map((e) =>
    withRaw(
      {
        id: pb.str(e, 12) ?? pb.int64(e, 1) ?? '',
        item_id: bvid,
        offset: (pb.int(e, 2) ?? 0) / 1000,
        text: pb.str(e, 7) ?? '',
        created_at: n.time(pb.int(e, 8)),
      },
      {
        id: pb.int64(e, 1),
        progress: pb.int(e, 2),
        mode: pb.int(e, 3),
        fontsize: pb.int(e, 4),
        color: pb.int(e, 5),
        midHash: pb.str(e, 6),
        content: pb.str(e, 7),
        ctime: pb.int(e, 8),
        weight: pb.int(e, 9),
        pool: pb.int(e, 11),
        idStr: pb.str(e, 12),
        attr: pb.int(e, 13),
      },
    ),
  )
}

export async function danmakuList(ctx: Ctx) {
  const b = await bili(ctx)
  const { bvid, aid } = await resolveItem(b, ctx.args.item!)
  const info = await api.videoInfo(b, bvid)
  const segments = Math.max(1, Math.ceil(Number(info.pages?.[0]?.duration ?? info.duration ?? 360) / 360))
  const out: Danmaku[] = []
  for (let i = 1; i <= segments; i++) out.push(...decodeDanmaku(await api.danmakuSeg(b, aid, info.cid, i), bvid))
  return out.sort((a, c) => a.offset - c.offset)
}

/** 弹幕位置 → 上游的 mode：1 滚动、5 顶部、4 底部。 */
const DANMAKU_MODE: Record<string, number> = { scroll: 1, top: 5, bottom: 4 }

/** --color（#RRGGBB 或十进制）、--font-size、--position → 上游 send_danmaku 的 color / fontsize / mode。 */
export function danmakuStyle(o: Record<string, unknown>): api.DanmakuStyle {
  const style: api.DanmakuStyle = {}
  const color = o.color as string | undefined
  if (color) style.color = color.startsWith('#') ? parseInt(color.slice(1), 16) : Number(color)
  if (o.fontSize != null) style.fontsize = Number(o.fontSize)
  if (o.position) style.mode = DANMAKU_MODE[o.position as string]
  return style
}

export async function danmakuSend(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const { bvid, aid } = await resolveItem(b, ctx.args.item!)
  const info = await api.videoInfo(b, bvid)
  const d = await api.sendVideoDanmaku(b, aid, info.cid, ctx.args.text!, Math.round(Number(ctx.options.offset ?? 0) * 1000), danmakuStyle(ctx.options))
  return { id: n.id(d?.dmid_str ?? d?.dmid) }
}

// ================================================================ feed

/**
 * 推荐流的翻页游标：`<页号>:<上一批的 last_showlist>`。
 * last_showlist 是上一批稿件的 `av_<aid>`（已关注的 UP 主为 `av_n_<aid>`），逗号分隔，服务端据此去重。
 */
export function parseFeedCursor(cursor: string | null): { page: number; showlist: string } {
  const m = /^(\d+)(?::(.*))?$/s.exec(cursor ?? '')
  return { page: Number(m?.[1] ?? 1) || 1, showlist: m?.[2] ?? '' }
}

export function showlist(items: any[]): string {
  return items
    .filter((v) => v.goto === 'av' && v.id)
    .map((v) => (v.is_followed ? `av_n_${v.id}` : `av_${v.id}`))
    .join(',')
}

export async function feedList(ctx: Ctx) {
  const kind = (ctx.options.kind as string) ?? 'recommend'
  const b = await bili(ctx)
  if (kind === 'following') {
    // 游标就是接口返回的 offset（不透明字符串）。关注流的 offset 每页都变，不会像评论那样原样返回
    const d = await api.followingFeed(b, ctx.cursor ?? '')
    const raw: any[] = d?.items ?? []
    const list = raw.map(norm.followingVideo).filter((v): v is Item => v != null)
    return paged(list, d?.offset, Boolean(d?.has_more) && raw.length > 0)
  }
  if (kind === 'hot') {
    const p = page(ctx)
    const d = await api.popular(b, p)
    return paged((d.list ?? []).map(norm.video), p + 1, !d.no_more)
  }
  const c = parseFeedCursor(ctx.cursor)
  const d = await api.rcmdFeed(b, c.page, 12, c.showlist)
  const items: any[] = d.item ?? []
  const list = items.filter((v) => v.goto === 'av' && v.bvid).map(norm.feedVideo)
  // 推荐流没有尽头；这一批一条都没有时停下，免得 --all 一直空翻
  return paged(list, `${c.page + 1}:${showlist(items)}`, items.length > 0)
}

// ================================================================ folder

export async function folderList(ctx: Ctx) {
  const b = await bili(ctx)
  const mid = await resolveUser(b, ctx.args.user ?? 'me')
  const d = await api.favFolders(b, mid)
  const list = (d?.list ?? []).map((f: any) =>
    n.folder({ id: n.id(f.id), name: String(f.title ?? ''), count: n.count(f.media_count), url: `https://space.bilibili.com/${mid}/favlist?fid=${f.id}` }, f),
  )
  return paged(list, null, false)
}

/** 收藏夹内容（非上游，见 api.favResources）。只留稿件，失效的和别的类型（音频、合集）跳过。 */
export async function folderItems(ctx: Ctx) {
  const b = await bili(ctx)
  const folder = await resolveFolder(b, ctx.args.folder!)
  const p = page(ctx)
  const d = await api.favResources(b, folder, p)
  return paged((d?.medias ?? []).filter((m: any) => m.bvid).map(norm.favVideo), p + 1, Boolean(d?.has_more))
}

// ================================================================ keyword

/** 热搜榜（非上游，见 api.searchSquare）：网页端搜索框下的「bilibili 热搜」，按热度排好序；只取 list，不含偶尔出现的置顶词（top_list，没有热度）。 */
export async function keywordHot(ctx: Ctx) {
  const b = await bili(ctx)
  const d = await api.searchSquare(b)
  return (d?.trending?.list ?? [])
    .map((x: any) => n.keyword({ text: String(x?.keyword || x?.show_name || ''), heat: n.count(x?.heat_score) }, x))
    .filter((k: { text: string }) => k.text)
}

// ================================================================ media

export async function mediaUpload(ctx: Ctx): Promise<Media> {
  const b = await bili(ctx)
  b.requireLogin()
  const file = await readMedia(b.http, ctx.args.file!)
  if (file.contentType.startsWith('video/')) {
    // 投稿用的是 filename；upos 的对象 key 不是可访问的地址，url 留空（core 的 Media.url 不可为 null，同 x）
    const v = await uploadVideo(b, file)
    return n.media({ id: v.filename, type: 'video', url: null }, v)
  }
  const d = await api.uploadDynamicImage(b, file.data, file.filename, file.contentType)
  return n.media({ type: 'image', url: d.image_url, width: n.count(d.image_width), height: n.count(d.image_height) }, d)
}

// ================================================================ 动态、专栏（扩展）

async function uploadPics(b: Bili, inputs: string[]): Promise<api.DynPic[]> {
  const pics: api.DynPic[] = []
  for (const input of inputs) {
    const file = await readMedia(b.http, input)
    const d = await api.uploadDynamicImage(b, file.data, file.filename, file.contentType)
    pics.push({ img_src: d.image_url, img_width: d.image_width, img_height: d.image_height, img_size: d.img_size ?? 0 })
  }
  return pics
}

export async function dynamicPublish(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const pics = await uploadPics(b, (ctx.options.image as string[] | undefined) ?? [])
  const d = await api.createDynamic(b, String(ctx.options.text), pics)
  const id = n.id(d.dyn_id_str ?? d.dyn_id)
  return { id, url: `https://t.bilibili.com/${id}` }
}

export async function dynamicDelete(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const id = await resolveDynamic(b, ctx.args.id!)
  await api.removeDynamic(b, id)
  return { id }
}

/** 先存草稿再提交（上游 save_article_draft + submit_article）；--draft 时只存草稿。上游没有专栏封面，banner_url 固定为空。 */
export async function articlePublish(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const o = ctx.options as Record<string, any>
  const article: api.ArticleInput = {
    title: o.title,
    content: o.text,
    category: Number(o.category ?? 0),
    tags: ((o.tag as string[] | undefined) ?? []).join(','),
    summary: o.summary ?? '',
  }
  const draft = await api.saveArticleDraft(b, article)
  const aid = n.id(draft.aid)
  if (o.draft) return { id: aid, url: null }
  try {
    await api.submitArticle(b, aid, article)
  } catch (err) {
    if (err instanceof CatbusError) {
      throw new CatbusError(err.code, `专栏提交失败，草稿 ${aid} 已保存：${err.message}`, {
        hint: err.hint ?? `查看草稿：catbus bilibili draft get ${aid}；删除：catbus bilibili draft delete ${aid}`,
        detail: err.detail,
      })
    }
    throw err
  }
  return { id: aid, url: norm.articleUrl(aid) }
}

export async function draftGet(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const id = ctx.args.id!
  return norm.articleDraft((await api.articleDraft(b, id)) ?? {}, id, b.mid)
}

export async function draftDelete(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  await api.deleteArticleDraft(b, ctx.args.id!)
  return { id: ctx.args.id! }
}

// ================================================================ live

interface Room {
  roomId: string
  uid: string
  status: number
}

async function room(b: Bili, input: string): Promise<Room> {
  const init = await api.roomInit(b, await resolveRoom(b, input))
  return { roomId: String(init.room_id), uid: String(init.uid), status: init.live_status as number }
}

export async function liveGet(ctx: Ctx) {
  const b = await bili(ctx)
  const r = await room(b, ctx.args.room!)
  const d = await api.roomInfo(b, r.roomId)
  const info = d.room_info ?? {}
  const host = d.anchor_info?.base_info ?? {}
  return n.live(
    {
      id: r.roomId,
      url: norm.liveUrl(r.roomId),
      title: n.str(info.title),
      status: (info.live_status ?? r.status) === 1 ? 'live' : 'offline',
      host: norm.ref(r.uid, host.uname, host.face),
      cover: n.url(info.cover),
      stats: { viewers: n.count(info.online) },
    },
    d,
  )
}

export async function liveSearch(ctx: Ctx) {
  const b = await bili(ctx)
  const p = page(ctx)
  const d = await api.searchType(b, ctx.args.keyword!, 'totalrank', p, 'live_room')
  const list = (Array.isArray(d.result) ? d.result : (d.result?.live_room ?? [])).map(norm.searchLive)
  return paged(list, p + 1, p < Number(d.numPages ?? 0))
}

export async function liveCategories(ctx: Ctx) {
  const b = await bili(ctx)
  const d = await api.areaList(b)
  return (d.data ?? []).flatMap((p: any) => [
    n.category({ id: n.id(p.id), name: p.name }, p),
    ...(p.list ?? []).map((c: any) => n.category({ id: n.id(c.id), name: c.name, parent_id: n.id(c.parent_id ?? p.id) }, c)),
  ])
}

/** live categories 的 id → 分区页的 (parent_area_id, area_id)：父分区取整个分区（子分区为 0），子分区带上所属父分区。 */
async function liveArea(b: Bili, category: string): Promise<[string, string]> {
  const parents: any[] = (await api.areaList(b)).data ?? []
  for (const p of parents) {
    if (String(p.id) === category) return [category, '0']
    const c = (p.list ?? []).find((x: any) => String(x.id) === category)
    if (c) return [String(c.parent_id ?? p.id), category]
  }
  throw new CatbusError('USAGE', `没有 id 为 ${category} 的直播分区`, { hint: 'catbus bilibili live categories' })
}

// 同一条命令翻页时复用分区解析和 w_webid（分区页 HTML 每条命令只取一次）；缓存随 args 存活，不写入凭证。
const liveAreaSessions = new WeakMap<Ctx['args'], Promise<{ area: [string, string]; webid: string }>>()

function liveAreaSession(b: Bili, ctx: Ctx, category: string) {
  let s = liveAreaSessions.get(ctx.args)
  if (!s) {
    s = (async () => {
      const area = await liveArea(b, category)
      return { area, webid: await api.liveAccessId(b, ...area) }
    })()
    liveAreaSessions.set(ctx.args, s)
  }
  return s
}

export async function liveList(ctx: Ctx) {
  const b = await bili(ctx)
  const p = page(ctx)
  const category = ctx.options.category as string | undefined
  let d: any
  if (category) {
    const { area, webid } = await liveAreaSession(b, ctx, category)
    d = await api.liveAreaList(b, area[0], area[1], p, webid)
  } else {
    d = await api.liveIndexList(b, p)
  }
  const list = (d.list ?? []).map(norm.listLive)
  return paged(list, p + 1, list.length > 0 && Number(d.has_more ?? 0) === 1)
}

export async function liveHistory(ctx: Ctx) {
  const b = await bili(ctx)
  const r = await room(b, ctx.args.room!)
  const d = await api.danmakuHistory(b, r.roomId)
  return [...(d.admin ?? []), ...(d.room ?? [])].map(norm.historyEvent)
}

/** 直播间的礼物面板（上游 get_gift_list 要分区，先取 get_room_info）。 */
async function roomGifts(b: Bili, r: Room) {
  const info = (await api.roomInfo(b, r.roomId)).room_info ?? {}
  return api.giftList(b, r.roomId, info.parent_area_id ?? 0, info.area_id ?? 0, r.uid)
}

export async function liveGifts(ctx: Ctx) {
  const b = await bili(ctx)
  const r = await room(b, ctx.args.room!)
  const d = await roomGifts(b, r)
  const inRoom = new Set((d.gift_data?.room_gift_list?.gold_list ?? []).map((g: any) => String(g.gift_id)))
  const all: any[] = d.gift_config?.base_config?.list ?? []
  return all
    .filter((g) => !inRoom.size || inRoom.has(String(g.id)))
    .map((g) =>
      n.gift(
        {
          id: n.id(g.id),
          name: String(g.name ?? ''),
          price: g.coin_type === 'gold' ? n.price(Number(g.price) / 1000) : { amount: Number(g.price ?? 0), currency: 'BILI_SILVER' },
        },
        g,
      ),
    )
}

export async function liveMedia(ctx: Ctx): Promise<Media[]> {
  const b = await bili(ctx)
  const r = await room(b, ctx.args.room!)
  const d = await api.roomPlayInfo(b, r.roomId)
  const out: Media[] = []
  for (const s of d.playurl_info?.playurl?.stream ?? []) {
    for (const f of s.format ?? []) {
      for (const c of f.codec ?? []) {
        for (const u of c.url_info ?? []) out.push(n.media({ id: `${s.protocol_name}-${f.format_name}-${c.codec_name}-${c.current_qn}`, type: 'video', url: `${u.host}${c.base_url}${u.extra}` }, c))
      }
    }
  }
  return out
}

export async function liveSend(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const r = await room(b, ctx.args.room!)
  const giftId = ctx.options.gift as string | undefined
  if (!giftId) {
    const style: api.LiveDanmakuStyle = danmakuStyle(ctx.options)
    const replyUser = ctx.options.replyUser as string | undefined
    if (replyUser) {
      style.replyMid = await resolveUser(b, replyUser)
      style.replyUname = await userName(b, style.replyMid)
    }
    await api.sendLiveDanmaku(b, r.roomId, ctx.args.text!, style)
    return { id: r.roomId }
  }
  const count = Number(ctx.options.count ?? 1)
  const bag = ((await api.bagList(b, r.roomId))?.list ?? []).find((g: any) => String(g.gift_id) === giftId && g.gift_num >= count)
  if (bag) {
    await api.sendGift(b, r.roomId, r.uid, giftId, count, bag.bag_id, 'silver', 0)
    return { id: r.roomId }
  }
  const list = (await roomGifts(b, r)).gift_config?.base_config?.list ?? []
  const gift = list.find((g: any) => String(g.id) === giftId)
  if (!gift) throw new CatbusError('USAGE', `礼物 ${giftId} 不在这个直播间的礼物列表里`, { hint: `catbus bilibili live gifts ${ctx.args.room}` })
  await api.sendGift(b, r.roomId, r.uid, giftId, count, 0, gift.coin_type, gift.price)
  return { id: r.roomId }
}

/** 直播弹幕回复对象的昵称（上游 send_danmaku 的 reply_uname）：取不到时留空，只带 reply_mid。 */
async function userName(b: Bili, mid: string): Promise<string> {
  try {
    return String((await api.userInfo(b, mid))?.name ?? '')
  } catch (err) {
    b.ctx.log.debug(`取用户 ${mid} 的昵称失败：${(err as Error).message}`)
    return ''
  }
}

export async function liveStart(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const area = ctx.options.category as string | undefined
  if (!area) throw new CatbusError('USAGE', '开播需要 --category（直播分区 id）', { hint: 'catbus bilibili live categories' })
  const roomId = await resolveRoom(b, 'me')
  const d = await api.startLive(b, roomId, area)
  return { id: roomId, push: { url: d.rtmp?.addr ?? null, key: d.rtmp?.code ?? null } }
}

export async function liveStop(ctx: Ctx) {
  const b = await bili(ctx)
  b.requireLogin()
  const roomId = await resolveRoom(b, 'me')
  await api.stopLive(b, roomId)
  return { id: roomId }
}

// ---------------------------------------------------------------- 弹幕长连（上游 live/server.py）

const OP_HEARTBEAT = 2
const OP_HEARTBEAT_REPLY = 3
const OP_MESSAGE = 5
const OP_AUTH = 7

export function pack(body: Uint8Array, op: number, ver = 1): Buffer {
  const head = Buffer.alloc(16)
  head.writeUInt32BE(16 + body.length, 0)
  head.writeUInt16BE(16, 4)
  head.writeUInt16BE(ver, 6)
  head.writeUInt32BE(op, 8)
  head.writeUInt32BE(1, 12)
  return Buffer.concat([head, body])
}

export function unpack(data: Buffer, out: [number, unknown][] = []): [number, unknown][] {
  let offset = 0
  while (offset + 16 <= data.length) {
    const len = data.readUInt32BE(offset)
    const headLen = data.readUInt16BE(offset + 4)
    const ver = data.readUInt16BE(offset + 6)
    const op = data.readUInt32BE(offset + 8)
    const body = data.subarray(offset + headLen, offset + len)
    if (ver === 2) unpack(inflateSync(body), out)
    else if (ver === 3) unpack(brotliDecompressSync(body), out)
    else if (ver === 1) out.push([op, body.length >= 4 ? body.readUInt32BE(0) : 0])
    else out.push([op, body.length ? jsonLoads(body.toString('utf8')) : {}])
    offset += len
  }
  return out
}

export function liveListen(ctx: Ctx) {
  return (async function* () {
    const b = await bili(ctx)
    const r = await room(b, ctx.args.room!)
    const cookie = b.jar.header('https://live.bilibili.com/')
    yield* reconnecting(ctx, async function* () {
      const info = await api.danmuInfo(b, r.roomId)
      const host = info.host_list?.[0]
      if (!host) throw new Error('getDanmuInfo 没有返回接入点')
      const socket = await openSocket(`wss://${host.host}:${host.wss_port}/sub`, {
        headers: { 'User-Agent': PROFILE.ua, Origin: 'https://live.bilibili.com', Cookie: cookie },
        ...(ctx.config.proxy ? { proxy: ctx.config.proxy } : {}),
        signal: ctx.signal,
      })
      const auth = JSON.stringify({ uid: Number(b.mid || 0), roomid: Number(r.roomId), protover: 3, buvid: b.jar.get('buvid3') ?? '', platform: 'web', type: 2, key: info.token })
      await socket.send(pack(Buffer.from(auth), OP_AUTH, 0))
      const heartbeat = () => socket.send(pack(Buffer.from('[object Object]'), OP_HEARTBEAT)).catch(() => {})
      void heartbeat()
      const beat = setInterval(heartbeat, 30_000).unref()
      try {
        for await (const raw of socket.messages) {
          if (typeof raw === 'string') continue
          for (const [op, payload] of unpack(raw)) {
            ctx.log.debug(`ws op=${op} ${op === OP_MESSAGE ? String((payload as { cmd?: string }).cmd) : JSON.stringify(payload)}`)
            if (op === OP_HEARTBEAT_REPLY) yield norm.popularityEvent(Number(payload))
            else if (op === OP_MESSAGE) yield norm.liveEvent(payload)
          }
        }
      } finally {
        clearInterval(beat)
        socket.close()
      }
    })
  })()
}
