import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliCompressSync, deflateSync } from 'node:zlib'
import { afterAll, describe, expect, it } from 'vitest'
import { readCredential, writeCredential } from '../src/core/auth-store.js'
import { CatbusError } from '../src/core/errors.js'
import { fakeResponse, mockSender, type PreparedRequest } from '../src/core/http.js'
import type { Logger } from '../src/core/log.js'
import * as pb from '../src/core/pb.js'
import { deterministic } from '../src/core/rand.js'
import { RAW } from '../src/core/schemas.js'
import bilibili from '../src/platforms/bilibili/index.js'
import * as api from '../src/platforms/bilibili/web/api.js'
import { Bili, bili, check } from '../src/platforms/bilibili/web/client.js'
import * as commands from '../src/platforms/bilibili/web/commands.js'
import { CANVAS_1 } from '../src/platforms/bilibili/web/gaia.js'
import * as geetest from '../src/platforms/bilibili/web/geetest.js'
import * as norm from '../src/platforms/bilibili/web/normalize.js'
import { resolveDynamic, resolveFolder, resolveReplyTarget, resolveRoom } from '../src/platforms/bilibili/web/resolve.js'
import { av2bv, bv2av, encWbi, mixinKey, murmur3Hex } from '../src/platforms/bilibili/web/sign.js'
import { uploadVideo } from '../src/platforms/bilibili/web/upos.js'
import { expectRequests, type GoldenRequest, loadCase, makeCtx, replay } from './golden.js'
import { cli, useTempHome } from './helpers.js'

const COOKIES =
  'buvid3=FAKE-BUVID3-0000infoc; b_nut=1789990000; _uuid=FAKE-UUID-0000infoc; buvid4=FAKE-BUVID4-0000; ' +
  'buvid_fp=0123456789abcdef0123456789abcdef; SESSDATA=fake-sessdata; bili_jct=fakecsrf0123456789abcdef01234567; ' +
  'DedeUserID=10001; DedeUserID__ckMd5=fakeckmd5; bili_ticket=fake.ticket; bili_ticket_expires=1790259200; rpdid=fake|rpdid'
const CSRF = 'fakecsrf0123456789abcdef01234567'
const MIXIN = 'ea1db124af3c7062474693fa704f4ff8'
const BVID = 'BV1GJ411x7h7'
const NOW = 1790000000123

/** 上传类用例的本地文件，内容与 gen.py 的 UPLOAD_DIR 一致。 */
const FIXTURES = mkdtempSync(join(tmpdir(), 'catbus-bili-'))
const COVER_FILE = join(FIXTURES, 'cover.JPG')
const IMAGE_FILE = join(FIXTURES, 'pic.png')
writeFileSync(COVER_FILE, 'fake-jpeg-bytes')
writeFileSync(IMAGE_FILE, Buffer.from('\x89PNG\r\n\x1a\nfake-png', 'latin1'))
afterAll(() => rmSync(FIXTURES, { recursive: true, force: true }))

/** 登录态：与 gen.py 的 BiliAuth.from_cookie + 预置 mixin_key 一致。 */
function loggedCtx(withMixin = true) {
  return makeCtx({ platform: 'bilibili', cookies: COOKIES, cookieDomain: '.bilibili.com', extra: withMixin ? { wbi: { key: MIXIN, at: NOW } } : {} })
}

async function logged<T>(fn: (b: Bili) => Promise<T>, withMixin = true): Promise<T> {
  const b = new Bili(loggedCtx(withMixin))
  await b.init()
  return fn(b)
}

/** 评论翻页游标（假值，与 scripts/golden/bilibili/gen.py 的 REPLY_OFFSET 相同） */
const REPLY_OFFSET = 'CAESEGZha2U+b2Zmc2V0/zE9IgIIAQ=='

/** 用例名 → TS 侧的等价调用。 */
const CASES: Record<string, () => Promise<unknown>> = {
  search_video: () => logged((b) => api.searchType(b, '编程 入门', 'click', 2, 'video')),
  search_user: () => logged((b) => api.searchType(b, 'bilibili', 'totalrank', 1, 'bili_user')),
  search_article: () => logged((b) => api.searchType(b, '专栏 写作', 'pubdate', 2, 'article')),
  video_info_nav: () => logged((b) => api.videoInfo(b, BVID), false),
  video_detail: () => logged((b) => api.videoDetail(b, BVID)),
  user_info: () => logged((b) => api.userInfo(b, '2')),
  user_videos: () => logged((b) => api.userVideos(b, '2', 3, 42, 'click')),
  user_videos_keyword: () => logged((b) => api.userVideos(b, '2', 1, 42, 'pubdate', '教程 入门')),
  replies_p1: () => logged((b) => api.replies(b, 80433022)),
  replies_p2: () => logged((b) => api.replies(b, 80433022, 1, REPLY_OFFSET)),
  replies_article_latest: () => logged((b) => api.replies(b, 12345, 12, '', 2)),
  replies_dynamic_p2: () => logged((b) => api.replies(b, '987654321098765432', 17, REPLY_OFFSET)),
  rcmd_feed: () => logged((b) => api.rcmdFeed(b, 2)),
  rcmd_feed_showlist: () => logged((b) => api.rcmdFeed(b, 3, 12, 'av_113,av_114')),
  popular: () => logged((b) => api.popular(b, 3)),
  play_url: () => logged((b) => api.playUrl(b, BVID, 137649199)),
  player_info: () => logged((b) => api.playerInfo(b, 80433022, 137649199)),
  danmaku_seg: () => logged((b) => api.danmakuSeg(b, 80433022, 137649199, 2)),
  nav: () => logged((b) => api.nav(b)),
  like: () => logged((b) => api.like(b, BVID, true)),
  unlike: () => logged((b) => api.like(b, BVID, false)),
  coin: () => logged((b) => api.addCoin(b, BVID, 2)),
  coin_like: () => logged((b) => api.addCoin(b, BVID, 1, true)),
  favour_add: () => logged((b) => api.favour(b, '80433022', '123')),
  favour_del: () => logged((b) => api.favour(b, '80433022', '', '123,456')),
  fav_folders: () => logged((b) => api.favFolders(b)),
  triple: () => logged((b) => api.triple(b, BVID)),
  reply_add: () => logged((b) => api.addReply(b, '80433022', '好看！ & ok')),
  reply_add_sub: () => logged((b) => api.addReply(b, '80433022', '回复', 1, 555, 555)),
  reply_add_nested: () => logged((b) => api.addReply(b, '80433022', '楼中楼', 1, 555, 666)),
  reply_add_article: () => logged((b) => api.addReply(b, '12345', '专栏评论', 12)),
  reply_delete: () => logged((b) => api.deleteReply(b, '80433022', '555')),
  reply_delete_dynamic: () => logged((b) => api.deleteReply(b, '987654321098765432', '777', 17)),
  video_danmaku: () => logged((b) => api.sendVideoDanmaku(b, '80433022', 137649199, '弹幕', 12500)),
  // 会话内的 rnd 序号接着上一条（第 2 条），与 gen.py 的顺序一致
  video_danmaku_style: () => logged((b) => api.sendVideoDanmaku(b, '80433022', 137649199, '顶部红字', 1000, { color: 16711680, fontsize: 18, mode: 5 })),
  archive_pre: () => logged((b) => api.archivePre(b)),
  my_archives: () => logged((b) => api.myArchives(b, 2)),
  submit_archive: () =>
    logged((b) =>
      api.submitArchive(b, { videos: [{ filename: 'n230101abc', biz_id: 999 }], title: '标题', tid: 17, tag: 'a,b', cover: 'https://x/c.jpg', desc: '描述', private: false }),
    ),
  submit_archive_repost: () =>
    logged((b) =>
      api.submitArchive(b, {
        videos: [
          { filename: 'n230101abc', biz_id: 999 },
          { filename: 'n230101def', title: 'P2', biz_id: 1000 },
        ],
        title: '标题',
        tid: 17,
        tag: 'a',
        copyright: 2,
        source: 'https://example.com/v',
        private: false,
        dynamic: '同步到动态',
        noReprint: 0,
      }),
    ),
  delete_archive: () => logged((b) => api.deleteArchive(b, '80433022')),
  delete_archive_validate: () => logged((b) => api.deleteArchive(b, '80433022', { validate: 'va', challenge: 'ch' })),
  remove_dynamic: () => logged((b) => api.removeDynamic(b, '987654321')),
  post_dynamic: () => logged((b) => api.createDynamic(b, '动态正文', [])),
  article_draft: () => logged((b) => api.saveArticleDraft(b, { title: '专栏', content: '<p>正文</p>', category: 2 })),
  article_submit: () => logged((b) => api.submitArticle(b, '777', { title: '专栏', content: '<p>正文</p>', category: 2 })),
  article_draft_full: () =>
    logged((b) => api.saveArticleDraft(b, { title: '专栏', content: '<p>正文</p>', category: 2, tags: 'a,b', summary: '摘要' }, '777')),
  article_submit_full: () =>
    logged((b) => api.submitArticle(b, '777', { title: '专栏', content: '<p>正文</p>', category: 2, tags: 'a,b', summary: '摘要' })),
  article_draft_view: () => logged((b) => api.articleDraft(b, '777')),
  article_draft_delete: () => logged((b) => api.deleteArticleDraft(b, '777')),
  room_init: () => logged((b) => api.roomInit(b, '6')),
  room_by_mid: () => logged((b) => api.roomByMid(b, '10001')),
  room_info: () => logged((b) => api.roomInfo(b, 21452505)),
  room_play_info: () => logged((b) => api.roomPlayInfo(b, 21452505)),
  danmu_info: () => logged((b) => api.danmuInfo(b, 21452505)),
  danmaku_history: () => logged((b) => api.danmakuHistory(b, 21452505)),
  gift_list: () => logged((b) => api.giftList(b, 21452505, 2, 86, 10002)),
  area_list: () => logged((b) => api.areaList(b)),
  bag_list: () => logged((b) => api.bagList(b, 21452505)),
  send_gift_gold: () => logged((b) => api.sendGift(b, 21452505, 10002, 31036, 2, 0, 'gold', 100)),
  send_gift_bag: () => logged((b) => api.sendGift(b, 21452505, 10002, 1, 1, 555)),
  live_danmaku: () => logged((b) => api.sendLiveDanmaku(b, 21452505, '直播弹幕')),
  live_danmaku_style: () =>
    logged((b) => api.sendLiveDanmaku(b, 21452505, '回复你', { color: 65280, fontsize: 18, mode: 4, replyMid: 10003, replyUname: '观众' })),
  start_live: () => logged((b) => api.startLive(b, 21452505, 86)),
  stop_live: () => logged((b) => api.stopLive(b, 21452505)),
  qrcode_generate: () => logged((b) => api.qrcodeGenerate(b)),
  qrcode_poll: () => logged((b) => api.qrcodePoll(b, 'fakeqrkey', CANVAS_1)),
  captcha: () => logged((b) => api.captcha(b)),
  sms_send: () => logged((b) => api.smsSend(b, '13800000000', { token: 'tk', challenge: 'ch', validate: 'va' })),
  login_key: () => logged((b) => api.loginKey(b)),
  cookie_info: () => logged((b) => api.cookieInfo(b)),
  confirm_refresh: () => logged((b) => api.confirmRefresh(b, 'old-refresh-token')),
  logout: () => logged((b) => api.logout(b)),
  // 上传：upos 三段、投稿封面（扩展名 .JPG → data:image/jpg，同上游）
  upos_upload: () => logged((b) => uploadVideo(b, { data: new Uint8Array(Buffer.from('0123456789')), filename: 'demo.mp4', contentType: 'video/mp4' })),
  upload_cover: () => logged((b) => commands.uploadCover(b, COVER_FILE)),
  // 续期的两步（correspond 的路径是 RSA-OAEP 随机加密，这里用定值）与短信 / 账密登录
  refresh_csrf: () => logged((b) => api.refreshCsrf(b, 'fakecorrespondpath')),
  cookie_refresh: () => logged((b) => api.cookieRefresh(b, 'fake-refresh-csrf', 'old-refresh-token')),
  sms_login: () => logged((b) => api.smsLogin(b, '13800000000', '123456', 'fake-captcha-key')),
  // 账密：gen.py 把 RSA-OAEP 加密换成定值 enc(salt+password)，这里照同样的值传入
  password_login: () =>
    logged(async (b) => {
      const key = await api.loginKey(b)
      return api.passwordLogin(b, 'user@example.com', `enc(${key.data.hash}+fake-password)`, { token: 'tk', challenge: 'ch', validate: 'va' })
    }),
}

describe('bilibili 对拍：请求构造与签名', () => {
  for (const [name, run] of Object.entries(CASES)) {
    it(name, async () => {
      const c = loadCase('bilibili', name)
      const { requests, error } = await replay(c, run)
      if (error) throw error
      expectRequests(requests, c.requests)
    })
  }
})

/**
 * 上游 CurlMime.addpart 没给 content_type，libcurl 按文件扩展名补上（Curl_mime_contenttype：.png → image/png）；
 * catbus 显式给出同一个值。比较前把用例里文件段的 contentType 补成 libcurl 实际发的值。
 */
function withCurlContentType(requests: GoldenRequest[]): GoldenRequest[] {
  return requests.map((r) => (r.multipart ? { ...r, multipart: r.multipart.map((m) => (m.filename?.endsWith('.png') && m.contentType == null ? { ...m, contentType: 'image/png' } : m)) } : r))
}

describe('bilibili 对拍：上传的结果与动态配图', () => {
  it('upos_upload：返回投稿用的 filename、biz_id、key', async () => {
    const c = loadCase('bilibili', 'upos_upload')
    const { result } = await replay(c, CASES.upos_upload!)
    expect(result).toEqual(c.result)
  })

  it('upload_cover / refresh_csrf：取出上游同样的字段', async () => {
    const cover = loadCase('bilibili', 'upload_cover')
    expect((await replay(cover, CASES.upload_cover!)).result).toBe('https://archive.biliimg.com/bfs/archive/fakecover.jpg')
    const csrf = loadCase('bilibili', 'refresh_csrf')
    expect((await replay(csrf, CASES.refresh_csrf!)).result).toBe(csrf.result)
  })

  it('upload_dynamic_image：multipart 的字段与顺序', async () => {
    const c = loadCase('bilibili', 'upload_dynamic_image')
    const { requests, error } = await replay(c, () =>
      logged((b) => api.uploadDynamicImage(b, new Uint8Array(Buffer.from('\x89PNG\r\n\x1a\nfake-png', 'latin1')), 'pic.png', 'image/png')),
    )
    if (error) throw error
    expectRequests(requests, withCurlContentType(c.requests))
  })

  it('post_dynamic_image：dynamic publish --image 先传配图再发动态（上游 post_dynamic）', async () => {
    const c = loadCase('bilibili', 'post_dynamic_image')
    const ctx = { ...loggedCtx(), options: { text: '带图动态', image: [IMAGE_FILE] } }
    const { requests, result, error } = await replay(c, () => commands.dynamicPublish(ctx))
    if (error) throw error
    expectRequests(requests, withCurlContentType(c.requests))
    expect(result).toEqual({ id: '987654321098765432', url: 'https://t.bilibili.com/987654321098765432' })
  })
})

describe('bilibili 对拍：命令流程', () => {
  it('auth status 头像：nav 的 face（不额外请求），统一成 https', async () => {
    const c = loadCase('bilibili', 'nav')
    const patched = { ...c, responses: [{ ...c.responses[0]!, body: { ...(c.responses[0]!.body as any), data: { ...(c.responses[0]!.body as any).data, face: 'http://i0.hdslb.com/bfs/face/fake.jpg' } } }] }
    const { requests, result, error } = await replay(patched, () => commands.authStatus(loggedCtx()))
    if (error) throw error
    expectRequests(requests, c.requests)
    expect((result as any).user).toEqual({ id: '10001', name: '测试', url: 'https://space.bilibili.com/10001', avatar: 'https://i0.hdslb.com/bfs/face/fake.jpg' })
  })

  it('游客 item get：匿名设备初始化（spi → bili_ticket → 指纹上报）后取稿件详情', async () => {
    const c = loadCase('bilibili', 'guest_item_get')
    const { itemGet } = await import('../src/platforms/bilibili/web/commands.js')
    const ctx = makeCtx({ platform: 'bilibili', account: 'guest', args: { item: BVID } })
    const { requests, result, error } = await replay(c, () => itemGet(ctx))
    if (error) throw error
    expectRequests(requests, c.requests)
    expect((result as any)[RAW]).toEqual(c.result.data)
    expect(result).toMatchObject({ id: BVID, kind: 'video', url: `https://www.bilibili.com/video/${BVID}`, title: '测试视频', author: { id: '10001', name: 'UP' } })
    // 设备 cookie 留在游客凭证里，下次直接复用
    expect(ctx.credential.scopes.main!.cookies.map((x) => x.name)).toContain('buvid3')
  })
})

/** 登录态下跑一条命令，按 URL 路由回复假响应，返回结果与发出的请求 URL。 */
async function runCommand(
  name: keyof typeof commands,
  init: { args?: Record<string, string>; options?: Record<string, unknown>; cursor?: string | null },
  route: (url: string, body: unknown) => unknown,
) {
  const urls: string[] = []
  const bodies: unknown[] = []
  const requests: PreparedRequest[] = []
  const restoreRand = deterministic({ now: NOW })
  const restore = mockSender((p) => {
    requests.push(p)
    urls.push(p.url)
    bodies.push(p.body == null ? null : Buffer.from(p.body).toString('utf8'))
    return fakeResponse(route(p.url, p.body) as object, { headers: [['content-type', 'application/json']], url: p.url })
  })
  try {
    const ctx = { ...loggedCtx(), args: init.args ?? {}, options: init.options ?? {}, cursor: init.cursor ?? null }
    const run = commands[name] as (c: typeof ctx) => Promise<any>
    let result: any
    let error: unknown
    try {
      result = await run(ctx)
    } catch (err) {
      error = err
    }
    return { result, error, urls, bodies, requests }
  } finally {
    restore()
    restoreRand()
  }
}

const ok = (data: unknown) => ({ code: 0, message: '0', data })

/** 直播首页 / 分区列表：真实响应裁剪，直播间、主播、图片地址都换成了虚构值。 */
const LIVE_FIXTURES = join(import.meta.dirname, 'fixtures', 'bilibili')
const liveFixture = (name: string) => JSON.parse(readFileSync(join(LIVE_FIXTURES, name), 'utf8'))

// 非上游楼中楼接口：只用虚构评论、用户、视频 aid 和专栏 ID。
const THREAD_ITEM = 'av100001'
const THREAD_BVID = av2bv('100001')
const THREAD_ROOT = '70001'
const threadReply = (rpid: number, parent = 70001) => ({
  rpid,
  root: 70001,
  parent,
  content: { message: `测试回复 ${rpid}` },
  member: { mid: 10002, uname: '测试用户' },
  ctime: 1700000000,
  like: 3,
  rcount: 0,
})
const threadPage = (pn: number, count = 21) => ({
  page: { num: pn, size: 10, count },
  replies: Array.from({ length: Math.max(0, Math.min(10, count - (pn - 1) * 10)) }, (_, i) => threadReply(71001 + (pn - 1) * 10 + i)),
})
const DRAW_ID = '100000000000000001'
const DRAW_OID = '200000000000000002'
const drawDetail = { item: { type: 'DYNAMIC_TYPE_DRAW', basic: { comment_type: 11, comment_id_str: DRAW_OID } } }

describe('bilibili comment replies：非上游楼中楼', () => {
  it('使用 aid、根评论和固定页大小，带视频 Referer 与会话 Cookie；保留直接父 ID 和 raw', async () => {
    const raw = threadReply(71002, 71001)
    const { result, requests, error } = await runCommand('commentReplies', { args: { item: `https://www.bilibili.com/video/${THREAD_BVID}/`, comment: THREAD_ROOT } }, () =>
      ok({ page: { num: 1, size: 10, count: 21 }, replies: [raw] }),
    )
    expect(error).toBeUndefined()
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ method: 'GET', url: 'https://api.bilibili.com/x/v2/reply/reply?type=1&oid=100001&root=70001&pn=1&ps=10', body: null })
    expect(requests[0]!.headers).toContainEqual(['referer', `https://www.bilibili.com/video/${THREAD_BVID}/`])
    expect(requests[0]!.cookies).toContainEqual(['SESSDATA', 'fake-sessdata'])
    expect(result.data[0]).toEqual({
      id: '71002', item_id: THREAD_BVID, parent_id: '71001',
      author: { id: '10002', name: '测试用户', url: 'https://space.bilibili.com/10002', avatar: null },
      text: '测试回复 71002', media: [], created_at: '2023-11-15T06:13:20+08:00', stats: { likes: 3, replies: 0 },
    })
    expect(result.data[0][RAW]).toEqual(raw)
    expect(result.page).toEqual({ cursor: '2', has_more: true })
  })

  it.each([1, 2, 3])('第 %i 页：按 count 判断下一页，末页不再返回游标', async (pn) => {
    const { result, urls } = await runCommand('commentReplies', { args: { item: THREAD_ITEM, comment: THREAD_ROOT }, cursor: pn === 1 ? null : String(pn) }, () => ok(threadPage(pn)))
    expect(urls[0]).toContain(`&pn=${pn}&ps=10`)
    expect(result.data).toHaveLength(pn === 3 ? 1 : 10)
    expect(result.data[0].id).toBe(String(71001 + (pn - 1) * 10))
    expect(result.page).toEqual({ cursor: pn < 3 ? String(pn + 1) : null, has_more: pn < 3 })
  })

  it.each([0, 10, 20])('回复数 %i：空楼或整页末尾立即结束', async (count) => {
    const pn = Math.max(1, count / 10)
    const { result } = await runCommand('commentReplies', { args: { item: THREAD_ITEM, comment: THREAD_ROOT }, cursor: String(pn) }, () => ok(threadPage(pn, count)))
    expect(result.page).toEqual({ cursor: null, has_more: false })
  })

  it('replies=null 时停止，即使 count 仍大于当前页', async () => {
    const { result } = await runCommand('commentReplies', { args: { item: THREAD_ITEM, comment: THREAD_ROOT } }, () => ok({ page: { count: 21, size: 10 }, replies: null }))
    expect(result).toEqual({ data: [], page: { cursor: null, has_more: false } })
  })

  it.each(['cv100001', 'https://www.bilibili.com/read/cv100001', 'https://www.bilibili.com/read/mobile?id=100001'])('专栏 %s：type=12，保留 cv item_id、直接父 ID 与分页', async (item) => {
    const { result, requests, error } = await runCommand('commentReplies', { args: { item, comment: THREAD_ROOT }, cursor: '2' }, () =>
      ok({ page: { num: 2, size: 10, count: 21 }, replies: [threadReply(71012, 71011)] }),
    )
    expect(error).toBeUndefined()
    expect(requests).toHaveLength(1)
    expect(requests[0]).toMatchObject({ method: 'GET', url: 'https://api.bilibili.com/x/v2/reply/reply?type=12&oid=100001&root=70001&pn=2&ps=10' })
    expect(requests[0]!.headers).toContainEqual(['referer', 'https://www.bilibili.com/read/cv100001'])
    expect(result.data[0]).toMatchObject({ id: '71012', item_id: 'cv100001', parent_id: '71011' })
    expect(result.data[0][RAW]).toEqual(threadReply(71012, 71011))
    expect(result.page).toEqual({ cursor: '3', has_more: true })
  })

  it.each(['DYNAMIC_TYPE_WORD', 'DYNAMIC_TYPE_FORWARD'])('拒绝尚未验证的 %s 楼中楼', async (type) => {
    const { error, urls } = await runCommand('commentReplies', { args: { item: `dyn:${DRAW_ID}`, comment: THREAD_ROOT } }, () => ok({ item: { type } }))
    expect(error).toMatchObject({ code: 'UNSUPPORTED', hint: expect.stringContaining('尚未验证') })
    expect(urls).toHaveLength(1)
    expect(urls[0]).toContain('/x/polymer/web-dynamic/v1/detail?')
  })

  it.each([`dyn:${DRAW_ID}`, DRAW_ID, `https://www.bilibili.com/opus/${DRAW_ID}`, `https://t.bilibili.com/${DRAW_ID}`])('图文动态 %s：详情中的相簿 ID 作为 oid，item_id 仍为动态 ID', async (item) => {
    const raw = threadReply(71002, 71001)
    const { result, requests, error } = await runCommand('commentReplies', { args: { item, comment: THREAD_ROOT } }, (url) =>
      url.includes('/web-dynamic/v1/detail') ? ok(drawDetail) : ok({ page: { size: 10, count: 2 }, replies: [raw] }),
    )
    expect(error).toBeUndefined()
    expect(requests).toHaveLength(2)
    expect(requests[0]!.url).toBe(`https://api.bilibili.com/x/polymer/web-dynamic/v1/detail?id=${DRAW_ID}&features=itemOpusStyle`)
    expect(requests[0]!.headers).toContainEqual(['referer', `https://www.bilibili.com/opus/${DRAW_ID}`])
    expect(requests[1]!.url).toBe(`https://api.bilibili.com/x/v2/reply/reply?type=11&oid=${DRAW_OID}&root=70001&pn=1&ps=10`)
    expect(requests[1]!.headers).toContainEqual(['referer', `https://www.bilibili.com/opus/${DRAW_ID}`])
    expect(result.data[0]).toMatchObject({ item_id: DRAW_ID, parent_id: '71001' })
    expect(result.data[0][RAW]).toEqual(raw)
    expect(result.page).toEqual({ cursor: null, has_more: false })
  })

  it('图文动态 comment list 同样解析相簿评论区，根评论可供 comment replies 使用', async () => {
    const { result, urls, error } = await runCommand('commentList', { args: { item: `https://www.bilibili.com/opus/${DRAW_ID}` } }, (url) =>
      url.includes('/web-dynamic/v1/detail') ? ok(drawDetail) : ok({ replies: [threadReply(70001, 0)], cursor: { is_end: true } }),
    )
    expect(error).toBeUndefined()
    expect(urls).toHaveLength(2)
    expect(urls[1]).toContain(`/x/v2/reply/wbi/main?oid=${DRAW_OID}&type=11&`)
    expect(result.data[0]).toMatchObject({ id: THREAD_ROOT, item_id: DRAW_ID, parent_id: null })
  })

  it.each(['DYNAMIC_TYPE_WORD', 'DYNAMIC_TYPE_FORWARD'])('%s 的主评论仍用 type=17 和动态 ID', async (type) => {
    const { result, urls, error } = await runCommand('commentList', { args: { item: `dyn:${DRAW_ID}` } }, (url) =>
      url.includes('/web-dynamic/v1/detail') ? ok({ item: { type } }) : ok({ replies: [threadReply(70001, 0)], cursor: { is_end: true } }),
    )
    expect(error).toBeUndefined()
    expect(urls[1]).toContain(`/x/v2/reply/wbi/main?oid=${DRAW_ID}&type=17&`)
    expect(result.data[0]).toMatchObject({ id: THREAD_ROOT, item_id: DRAW_ID })
  })

  it.each([{}, { item: { type: 'DYNAMIC_TYPE_DRAW' } }, { item: { type: 'DYNAMIC_TYPE_DRAW', basic: { comment_type: 11 } } }, { item: { type: 'DYNAMIC_TYPE_DRAW', basic: { comment_type: 17, comment_id_str: DRAW_ID } } }])('图文详情缺少相簿评论区信息时报错，不误用动态 ID', async (detail) => {
    const { error, urls } = await runCommand('commentReplies', { args: { item: `dyn:${DRAW_ID}`, comment: THREAD_ROOT } }, () => ok(detail))
    expect(error).toMatchObject({ code: 'UPSTREAM' })
    expect(urls).toHaveLength(1)
  })

  it.each(['commentList', 'commentReplies'] as const)('%s 不把未支持的动态类型误当作 type=17', async (name) => {
    const { error, urls } = await runCommand(name, { args: { item: `dyn:${DRAW_ID}`, comment: THREAD_ROOT } }, () => ok({ item: { type: 'DYNAMIC_TYPE_AV' } }))
    expect(error).toMatchObject({ code: 'UNSUPPORTED' })
    expect(urls).toHaveLength(1)
  })

  it.each([[-101, 'AUTH_EXPIRED'], [10031, 'RISK_CONTROL'], [12002, 'UPSTREAM']])('动态图文详情的业务码 %i 不得降级为错误的 type=17 请求', async (code, expected) => {
    const { error, urls } = await runCommand('commentReplies', { args: { item: `dyn:${DRAW_ID}`, comment: THREAD_ROOT } }, () => ({ code, message: '测试错误' }))
    expect(error).toMatchObject({ code: expected })
    expect(urls).toHaveLength(1)
  })

  it.each(['bad', '0', '-1', '1.5'])('拒绝无效游标 %s', async (cursor) => {
    const { error, urls } = await runCommand('commentReplies', { args: { item: THREAD_ITEM, comment: THREAD_ROOT }, cursor }, () => ok({}))
    expect(error).toMatchObject({ code: 'USAGE' })
    expect(urls).toEqual([])
  })

  it('根评论必须是数字 ID', async () => {
    const { error, urls } = await runCommand('commentReplies', { args: { item: THREAD_ITEM, comment: 'bad' } }, () => ok({}))
    expect(error).toMatchObject({ code: 'USAGE' })
    expect(urls).toEqual([])
  })

  it.each([
    [-101, 'AUTH_EXPIRED', undefined],
    [-352, 'RISK_CONTROL', 'blocked'],
    [-509, 'RISK_CONTROL', 'rate_limit'],
    [10031, 'RISK_CONTROL', 'captcha'],
    [12002, 'UPSTREAM', undefined],
  ])('业务码 %i 沿用会话层错误映射', async (code, expected, kind) => {
    const { error } = await runCommand('commentReplies', { args: { item: THREAD_ITEM, comment: THREAD_ROOT } }, () => ({ code, message: '测试错误' }))
    expect(error).toMatchObject({ code: expected })
    if (expected !== 'AUTH_EXPIRED') expect(error).toMatchObject({ detail: { code, ...(kind ? { kind } : {}) } })
  })
})

describe.each([
  { kind: '视频', item: THREAD_ITEM, type: '1', oid: '100001', referer: `https://www.bilibili.com/video/${THREAD_BVID}/` },
  { kind: '专栏', item: 'cv100001', type: '12', oid: '100001', referer: 'https://www.bilibili.com/read/cv100001' },
  { kind: '图文动态', item: `https://www.bilibili.com/opus/${DRAW_ID}`, type: '11', oid: DRAW_OID, referer: `https://www.bilibili.com/opus/${DRAW_ID}` },
])('bilibili comment replies：$kind CLI 分页与输出', ({ item, type, oid, referer }) => {
  useTempHome()

  async function withThread(run: (pages: number[], details: string[]) => Promise<void>) {
    await writeCredential(loggedCtx().credential)
    const pages: number[] = []
    const details: string[] = []
    const restoreRand = deterministic({ now: NOW })
    const restore = mockSender((p) => {
      const u = new URL(p.url)
      if (type === '11' && u.pathname === '/x/polymer/web-dynamic/v1/detail') {
        details.push(p.url)
        return fakeResponse(ok(drawDetail), { headers: [['content-type', 'application/json']], url: p.url })
      }
      expect(u.pathname).toBe('/x/v2/reply/reply')
      expect(u.searchParams.get('type')).toBe(type)
      expect(u.searchParams.get('oid')).toBe(oid)
      expect(u.searchParams.get('ps')).toBe('10')
      expect(p.headers).toContainEqual(['referer', referer])
      const pn = Number(u.searchParams.get('pn'))
      pages.push(pn)
      return fakeResponse(ok(threadPage(pn)), { headers: [['content-type', 'application/json']], url: p.url })
    })
    try {
      await run(pages, details)
    } finally {
      restore()
      restoreRand()
    }
  }

  const read = (...options: string[]) => cli('bilibili', 'comment', 'replies', item, THREAD_ROOT, '-a', 'default', '-q', ...options)

  if (type === '11') {
    it('跨页只读取一次动态详情，新命令重新解析；不把解析结果写入凭证', async () => {
      await withThread(async (pages, details) => {
        const first = await read('--all')
        expect(first.code).toBe(0)
        expect(pages).toEqual([1, 2, 3])
        expect(details).toHaveLength(1)
        expect((await read()).code).toBe(0)
        expect(details).toHaveLength(2)
        expect((await readCredential('bilibili', 'web', 'default'))?.extra).toEqual({ wbi: { key: MIXIN, at: NOW } })
      })
    })
  }

  it('默认一页；--cursor 续页；--limit 截断后续读不遗漏、不重复', async () => {
    await withThread(async (pages) => {
      const first = await read()
      expect(first.code).toBe(0)
      expect(first.env).toMatchObject({ ok: true, resource: 'comment', action: 'replies', account: 'default', page: { cursor: '2', has_more: true } })
      expect(first.env.data).toHaveLength(10)
      const second = await read('--cursor', first.env.page.cursor, '--limit', '5')
      expect(second.code).toBe(0)
      expect(second.env.page).toEqual({ cursor: '2#skip=5', has_more: true })
      const rest = await read('--cursor', second.env.page.cursor, '--all')
      expect(rest.code).toBe(0)
      const ids = [...first.env.data, ...second.env.data, ...rest.env.data].map((v: any) => v.id)
      expect(ids).toEqual(Array.from({ length: 21 }, (_, i) => String(71001 + i)))
      expect(rest.env.page).toEqual({ cursor: null, has_more: false })
      expect(pages).toEqual([1, 2, 2, 3])
    })
  })

  it('--limit 跨页截断，首页截断也可续读', async () => {
    await withThread(async () => {
      const limited = await read('--limit', '12')
      expect(limited.code).toBe(0)
      expect(limited.env.data).toHaveLength(12)
      expect(limited.env.page).toEqual({ cursor: '2#skip=2', has_more: true })
      const first = await read('--limit', '1')
      expect(first.env.page.cursor).toBe('#skip=1')
      const rest = await read('--cursor', first.env.page.cursor, '--all')
      expect(rest.env.data.map((v: any) => v.id)).toEqual(Array.from({ length: 20 }, (_, i) => String(71002 + i)))
    })
  })

  it('--all -o jsonl --raw 输出所有原始回复，stderr 摘要保留分页信息', async () => {
    await withThread(async (pages) => {
      const result = await read('--all', '-o', 'jsonl', '--raw')
      expect(result.code).toBe(0)
      const rows = result.stdout.trim().split('\n').map((line) => JSON.parse(line))
      expect(rows).toEqual([1, 2, 3].flatMap((pn) => threadPage(pn).replies))
      expect(JSON.parse(result.stderr)).toMatchObject({ ok: true, data: null, page: { cursor: null, has_more: false }, error: null })
      expect(pages).toEqual([1, 2, 3])
    })
  })
})

describe('bilibili 命令：本次补齐的能力', () => {
  it('item related：取 view/detail 的 Related，归一化成稿件', async () => {
    const related = { bvid: 'BV17x411w7KC', aid: 170001, title: '相关', pic: 'http://i0.hdslb.com/r.jpg', owner: { mid: 3, name: 'R' }, stat: { view: 9 }, pubdate: 1 }
    const { result, urls } = await runCommand('itemRelated', { args: { item: BVID } }, () => ok({ View: {}, Related: [related, { aid: 1 }] }))
    expect(urls[0]).toContain('/x/web-interface/wbi/view/detail?aid=80433022&p=1')
    expect(result.page).toEqual({ cursor: null, has_more: false })
    expect(result.data).toHaveLength(1)
    expect(result.data[0]).toMatchObject({ id: 'BV17x411w7KC', kind: 'video', title: '相关', cover: 'https://i0.hdslb.com/r.jpg', author: { id: '3', name: 'R' } })
  })

  it('item search --type article：走专栏搜索，id 为 cv 号', async () => {
    const v = { type: 'article', id: 42, mid: 7, title: '<em class="keyword">专栏</em>标题', desc: 'a &amp; b', image_urls: ['//i0.hdslb.com/c.jpg'], pub_time: 1700000000, view: 5, like: 6, reply: 7 }
    const { result, urls } = await runCommand('itemSearch', { args: { keyword: '专栏' }, options: { type: 'article', sort: 'latest' } }, () => ok({ result: [v], numPages: 1 }))
    expect(urls[0]).toMatch(/order=pubdate&.*search_type=article/)
    expect(result.data[0]).toMatchObject({
      id: 'cv42',
      kind: 'article',
      url: 'https://www.bilibili.com/read/cv42',
      title: '专栏标题',
      text: 'a & b',
      author: { id: '7' },
      cover: 'https://i0.hdslb.com/c.jpg',
      stats: { views: 5, likes: 6, comments: 7 },
    })
  })

  it('comment list：按参数识别评论区类型，--sort latest 用 mode=2', async () => {
    const { result, urls } = await runCommand('commentList', { args: { item: 'https://www.bilibili.com/read/cv12345' }, options: { sort: 'latest' } }, () =>
      ok({ replies: [{ rpid: 1, content: { message: 'hi' }, member: { mid: 2, uname: 'u' } }], cursor: { is_end: true } }),
    )
    expect(urls[0]).toContain('/x/v2/reply/wbi/main?oid=12345&type=12&mode=2&')
    expect(result.data[0]).toMatchObject({ id: '1', item_id: 'cv12345', text: 'hi' })
  })

  it('comment list 翻页：游标是 next_offset~页序号，next_offset 不变也照样往下翻', async () => {
    const item = 'https://www.bilibili.com/read/cv12345'
    const reply = (rpid: number) => ({ rpid, content: { message: `c${rpid}` }, member: { mid: 2, uname: 'u' } })
    const offsetOf = (url: string) => JSON.parse(new URL(url).searchParams.get('pagination_str')!).offset
    const p1 = await runCommand('commentList', { args: { item } }, () =>
      ok({ top_replies: [reply(9)], replies: [reply(1)], cursor: { is_end: false, next: 0, pagination_reply: { next_offset: 'OFF1' } } }),
    )
    expect(offsetOf(p1.urls[0]!)).toBe('')
    expect(p1.urls[0]).not.toContain('next=')
    expect(p1.result.data.map((c: any) => c.id)).toEqual(['9', '1'])
    expect(p1.result.page).toEqual({ cursor: 'OFF1~1', has_more: true })
    // 热门评论的进度记在服务端：next_offset 原样返回时，页序号照样前进，core 不会当成游标没变而停下
    const p2 = await runCommand('commentList', { args: { item }, cursor: 'OFF1~1' }, () =>
      ok({ top_replies: [reply(9)], replies: [reply(2)], cursor: { is_end: false, pagination_reply: { next_offset: 'OFF1' } } }),
    )
    expect(offsetOf(p2.urls[0]!)).toBe('OFF1')
    expect(p2.result.data.map((c: any) => c.id)).toEqual(['2'])
    expect(p2.result.page).toEqual({ cursor: 'OFF1~2', has_more: true })
    const end = await runCommand('commentList', { args: { item }, cursor: 'OFF1~2' }, () =>
      ok({ replies: [reply(3)], cursor: { is_end: true, pagination_reply: { next_offset: 'OFF2' } } }),
    )
    expect(end.result.page.has_more).toBe(false)
  })

  it('comment add --reply-to --root：root 与 parent 分开', async () => {
    const { bodies } = await runCommand('commentAdd', { args: { item: 'https://t.bilibili.com/987654321098765432', text: '回' }, options: { replyTo: '666', root: '555' } }, () =>
      ok({ rpid: 9 }),
    )
    expect(bodies[0]).toContain('oid=987654321098765432&type=17&')
    expect(bodies[0]).toContain('&root=555&parent=666&')
  })

  it('item collect / uncollect --folder：指定收藏夹，不再查收藏夹列表', async () => {
    const add = await runCommand('itemCollect', { args: { item: BVID }, options: { folder: '11,22' } }, () => ok({}))
    expect(add.urls).toHaveLength(1)
    expect(add.bodies[0]).toContain('rid=80433022&type=2&add_media_ids=11%2C22&')
    const del = await runCommand('itemUncollect', { args: { item: BVID }, options: { folder: '33' } }, () => ok({}))
    expect(del.urls).toHaveLength(1)
    expect(del.bodies[0]).toContain('&del_media_ids=33&')
  })

  it('item delete：人机验证时报 RISK_CONTROL，hint 说明原因', async () => {
    const { error } = await runCommand('itemDelete', { args: { item: BVID } }, () => ({ code: 340022, message: '验证码错误' }))
    expect(error).toBeInstanceOf(CatbusError)
    expect((error as CatbusError).code).toBe('RISK_CONTROL')
    expect((error as CatbusError).detail).toMatchObject({ kind: 'captcha', code: 340022 })
    expect((error as CatbusError).hint).toContain('极验')
  })

  it('live get：传主播空间链接时先按 get_room_by_mid 换成房间号', async () => {
    const { result, urls } = await runCommand('liveGet', { args: { room: 'https://space.bilibili.com/10002' } }, (url) => {
      if (url.includes('getRoomInfoOld')) return ok({ roomid: 21452505, roomStatus: 1 })
      if (url.includes('room_init')) return ok({ room_id: 21452505, uid: 10002, live_status: 1 })
      return ok({ room_info: { title: '直播', live_status: 1 }, anchor_info: { base_info: { uname: '主播' } } })
    })
    expect(urls[0]).toBe('https://api.live.bilibili.com/room/v1/Room/getRoomInfoOld?mid=10002')
    expect(urls[1]).toBe('https://api.live.bilibili.com/room/v1/Room/room_init?id=21452505')
    expect(result).toMatchObject({ id: '21452505', status: 'live', host: { id: '10002', name: '主播' } })
  })

  it('live get：主播没开通直播间时报 UPSTREAM', async () => {
    const { error } = await runCommand('liveGet', { args: { room: 'uid:10002' } }, () => ok({ roomStatus: 0 }))
    expect((error as CatbusError).code).toBe('UPSTREAM')
  })

  it('feed list：游标带上一批的 last_showlist', async () => {
    const items = [
      { goto: 'av', id: 113, bvid: 'BV1a', is_followed: 0, owner: {} },
      { goto: 'av', id: 114, bvid: 'BV1b', is_followed: 1, owner: {} },
      { goto: 'live', id: 5, owner: {} },
    ]
    const first = await runCommand('feedList', {}, () => ok({ item: items }))
    expect(first.urls[0]).toContain('last_showlist=&')
    expect(first.result.page.cursor).toBe('2:av_113,av_n_114')
    expect(first.result.data.map((v: any) => v.id)).toEqual(['BV1a', 'BV1b'])
    const next = await runCommand('feedList', { cursor: first.result.page.cursor }, () => ok({ item: [] }))
    expect(next.urls[0]).toContain('fresh_idx=2&brush=2&')
    expect(next.urls[0]).toContain('last_showlist=av_113%2Cav_n_114&')
  })

  it('article publish --draft：只存草稿；draft get 归一化成 Item', async () => {
    const pub = await runCommand('articlePublish', { options: { title: 'T', text: '<p>x</p>', tag: ['a', 'b'], summary: 'S', draft: true } }, () => ok({ aid: 777 }))
    expect(pub.urls).toHaveLength(1)
    expect(pub.bodies[0]).toContain('summary=S&banner_url=&category=0&tags=a%2Cb&')
    expect(pub.result).toEqual({ id: '777', url: null })
    const got = await runCommand('draftGet', { args: { id: '777' } }, () => ok({ id: 777, title: 'T', content: '<p>x</p>', summary: 'S', ctime: 1700000000 }))
    expect(got.result).toMatchObject({ id: '777', kind: 'article', title: 'T', text: '<p>x</p>', status: 'draft', author: { id: '10001' } })
  })
})

const web = () => {
  const ep = bilibili.endpoints.web
  if (ep === 'planned') throw new Error('web 是 planned')
  return ep
}

const ROOM = { room_id: 21452505, uid: 10002, live_status: 1 }
const GIFTS = {
  gift_data: { room_gift_list: { gold_list: [{ gift_id: 1 }, { gift_id: 31036 }] } },
  gift_config: {
    base_config: {
      list: [
        { id: 1, name: '辣条', price: 100, coin_type: 'silver' },
        { id: 31036, name: '小花花', price: 100, coin_type: 'gold' },
        { id: 9, name: '别的房间', price: 1000, coin_type: 'gold' },
      ],
    },
  },
}

/** 直播间命令的路由：room_init、getInfoByRoom、礼物面板，其余交给 extra。 */
function liveRoute(extra: (url: string) => unknown = () => ok({})) {
  return (url: string) => {
    if (url.includes('room_init')) return ok(ROOM)
    if (url.includes('getInfoByRoom')) return ok({ room_info: { parent_area_id: 2, area_id: 86 } })
    if (url.includes('roomGiftList')) return ok(GIFTS)
    return extra(url)
  }
}

describe('bilibili 命令：审查修复', () => {
  it('comment list 动态：业务错误说明相簿评论区的解析', async () => {
    const { error } = await runCommand('commentList', { args: { item: 'https://t.bilibili.com/987654321098765432' } }, () => ({ code: 12002, message: '评论区已关闭' }))
    expect(error).toMatchObject({ code: 'UPSTREAM', hint: expect.stringContaining('通过动态详情获取相簿 ID') })
    // 稿件的评论区不带这条 hint
    const video = await runCommand('commentList', { args: { item: BVID } }, () => ({ code: 12002, message: '评论区已关闭' }))
    expect((video.error as CatbusError).hint).toBeNull()
  })

  it('comment list / add / delete：读图文动态使用非上游解析，写操作保留既有范围', () => {
    expect(web().commands.get('comment list')).toMatchObject({ upstream: 'partial', note: expect.stringContaining('非上游动态详情') })
    for (const key of ['comment add', 'comment delete']) {
      expect(web().commands.get(key)).toMatchObject({ upstream: 'partial', note: expect.stringContaining('动态只支持纯文字和转发') })
    }
  })

  it('dynamic delete：接受 dynamic publish 输出的 url', async () => {
    const { result, bodies } = await runCommand('dynamicDelete', { args: { id: 'https://t.bilibili.com/987654321098765432' } }, () => ok({}))
    expect(bodies[0]).toBe('{"dyn_id_str":"987654321098765432"}')
    expect(result).toEqual({ id: '987654321098765432' })
  })

  it('folder items：接受 folder list 输出的 url，只留稿件（非上游，没有对拍）', async () => {
    const media = { id: 1, type: 2, bvid: BVID, title: 'T', intro: 'I', upper: { mid: 2, name: 'U' }, pubtime: 1700000000, cover: 'http://i0.hdslb.com/c.jpg', cnt_info: { play: 3, collect: 4 } }
    const { result, urls } = await runCommand('folderItems', { args: { folder: 'https://space.bilibili.com/10001/favlist?fid=123456' }, cursor: '2' }, () =>
      ok({ medias: [media, { id: 2, type: 12, title: '音频' }], has_more: true }),
    )
    expect(urls).toEqual(['https://api.bilibili.com/x/v3/fav/resource/list?media_id=123456&pn=2&ps=20&keyword=&order=mtime&type=0&tid=0&platform=web&web_location=333.1387'])
    expect(result.page).toEqual({ cursor: '3', has_more: true })
    expect(result.data).toHaveLength(1)
    expect(result.data[0]).toMatchObject({ id: BVID, kind: 'video', title: 'T', author: { id: '2', name: 'U' }, cover: 'https://i0.hdslb.com/c.jpg', stats: { views: 3, collects: 4 } })
    expect(web().commands.get('folder items')).toMatchObject({ upstream: 'partial', note: expect.stringContaining('非上游') })
  })

  it('keyword hot：网页端搜索框的热搜，heat 取 heat_score，不含置顶词（非上游，没有对拍）', async () => {
    const trending = {
      title: 'bilibili热搜',
      list: [
        { keyword: '热词一', show_name: '热词一', heat_score: 19184860 },
        { keyword: '', show_name: '只有展示名', heat_score: '1.2万' },
        { keyword: '', show_name: '' },
      ],
      top_list: [{ keyword: '置顶词', heat_score: 0 }],
    }
    const { result, urls, requests } = await runCommand('keywordHot', {}, (url) => (url.includes('search/square') ? ok({ trending }) : ok({})))
    const square = urls.find((u) => u.includes('search/square'))!
    expect(square).toBe('https://api.bilibili.com/x/web-interface/wbi/search/square?limit=50&platform=web&web_location=333.1007&w_rid=00944996ef74fab3b147864142c50715&wts=1790000000')
    expect(requests.find((r) => r.url === square)!.headers).toContainEqual(['referer', 'https://www.bilibili.com/'])
    expect(result).toEqual([
      { text: '热词一', heat: 19184860 },
      { text: '只有展示名', heat: 12000 },
    ])
    expect(web().commands.get('keyword hot')).toMatchObject({ upstream: 'partial', note: expect.stringContaining('非上游') })
  })

  it('feed list --kind following：关注的人的视频动态，游标是接口的 offset，跳过没有 bvid 的动态（非上游，没有对拍）', async () => {
    const FEED = 'https://api.bilibili.com/x/polymer/web-dynamic/v1/feed/all?type=video&timezone_offset=-480&features=itemOpusStyle'
    const dyn = (bvid: string | null) => ({
      id_str: '1',
      type: bvid ? 'DYNAMIC_TYPE_AV' : 'DYNAMIC_TYPE_FORWARD',
      modules: {
        // 真机：收藏、投币在这个流里是 null（20/20 条），点赞 / 评论 / 转发有 count
        module_stat: { like: { count: 32 }, comment: { count: 3 }, forward: { count: 1 }, favorite: null, coin: null },
        module_author: { mid: 2, name: 'U', pub_ts: '1700000000' },
        module_dynamic: { major: bvid ? { type: 'MAJOR_TYPE_ARCHIVE', archive: { bvid, title: 'T', desc: 'D', cover: 'http://i0.hdslb.com/c.jpg', stat: { play: '1.2万', danmaku: '3' } } } : null },
      },
    })
    const first = await runCommand('feedList', { options: { kind: 'following' } }, () => ok({ items: [dyn(BVID), dyn(null)], offset: '1000000000000000001', has_more: true }))
    expect(first.urls).toEqual([FEED])
    expect(first.result.page).toEqual({ cursor: '1000000000000000001', has_more: true })
    expect(first.result.data).toHaveLength(1)
    expect(first.result.data[0]).toMatchObject({
      id: BVID,
      kind: 'video',
      title: 'T',
      text: 'D',
      author: { id: '2', name: 'U' },
      cover: 'https://i0.hdslb.com/c.jpg',
      created_at: '2023-11-15T06:13:20+08:00',
      stats: { views: 12000, likes: 32, comments: 3, collects: null, shares: 1 },
    })
    // 续翻：offset 原样带上
    const next = await runCommand('feedList', { options: { kind: 'following' }, cursor: first.result.page.cursor }, () => ok({ items: [dyn(BVID)], offset: '1000000000000000000', has_more: false }))
    expect(next.urls[0]).toBe(`${FEED}&offset=1000000000000000001`)
    expect(next.result.page).toEqual({ cursor: null, has_more: false })
    // 这一批一条动态都没有时停下，免得 --all 空翻
    const empty = await runCommand('feedList', { options: { kind: 'following' } }, () => ok({ items: [], offset: 'x', has_more: true }))
    expect(empty.result.page).toEqual({ cursor: null, has_more: false })
    expect(web().commands.get('feed list')).toMatchObject({ upstream: 'partial', note: expect.stringContaining('非上游') })
  })

  it('item uncollect 不带 --folder：按 fav_state 找收着它的收藏夹', async () => {
    const { urls, bodies, result } = await runCommand('itemUncollect', { args: { item: BVID } }, (url) =>
      url.includes('list-all') ? ok({ list: [{ id: 11, fav_state: 0 }, { id: 22, fav_state: 1 }, { id: 33, fav_state: 1 }] }) : ok({}),
    )
    expect(urls[0]).toBe('https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=10001&type=2&rid=80433022&web_location=333.999')
    expect(bodies[1]).toContain('rid=80433022&type=2&del_media_ids=22%2C33&')
    expect(result).toEqual({ id: BVID })
  })

  it('item uncollect 不带 --folder：没有 fav_state 时从全部收藏夹移出；都没收着时不发请求', async () => {
    const all = await runCommand('itemUncollect', { args: { item: BVID } }, (url) => (url.includes('list-all') ? ok({ list: [{ id: 11 }, { id: 22 }] }) : ok({})))
    expect(all.bodies[1]).toContain('&del_media_ids=11%2C22&')
    const none = await runCommand('itemUncollect', { args: { item: BVID } }, () => ok({ list: [{ id: 11, fav_state: 0 }] }))
    expect(none.urls).toHaveLength(1)
    expect(none.result).toEqual({ id: BVID })
  })

  it('item collect：一个收藏夹都没有时报 UPSTREAM', async () => {
    const { error } = await runCommand('itemCollect', { args: { item: BVID } }, () => ok({ list: [] }))
    expect(error).toMatchObject({ code: 'UPSTREAM', message: '没有可用的收藏夹' })
  })

  it('item search --type article --sort collects：专栏没有「收藏多」，报 UNSUPPORTED 不发请求', async () => {
    const { error, urls } = await runCommand('itemSearch', { args: { keyword: '专栏' }, options: { type: 'article', sort: 'collects' } }, () => ok({}))
    expect(error).toMatchObject({ code: 'UNSUPPORTED' })
    expect(urls).toHaveLength(0)
    const video = await runCommand('itemSearch', { args: { keyword: '视频' }, options: { sort: 'collects' } }, () => ok({ result: [], numPages: 0 }))
    expect(video.urls[0]).toMatch(/order=stow&.*search_type=video/)
  })

  it('feed list：推荐流这一批为空时 has_more 为 false', async () => {
    const { result } = await runCommand('feedList', { cursor: '3:av_1' }, () => ok({ item: [] }))
    expect(result.page).toEqual({ cursor: null, has_more: false })
  })

  it('item media：DASH 取最高画质的视频轨（同画质取码率高的）和码率最高的音频轨（含 flac）', async () => {
    const dash = {
      duration: 10,
      video: [
        { id: 64, bandwidth: 900, baseUrl: 'https://v/64' },
        { id: 80, bandwidth: 100, baseUrl: 'https://v/80-low' },
        { id: 80, bandwidth: 300, base_url: 'https://v/80-high', width: 1920, height: 1080 },
      ],
      audio: [
        { id: 30216, bandwidth: 10, baseUrl: 'https://a/64k' },
        { id: 30280, bandwidth: 30, baseUrl: 'https://a/192k' },
      ],
      flac: { audio: { id: 30251, bandwidth: 900, baseUrl: 'https://a/flac' } },
    }
    const { result } = await runCommand('itemMedia', { args: { item: BVID } }, (url) => (url.includes('/wbi/view') ? ok({ bvid: BVID, cid: 1 }) : ok({ dash })))
    expect(result).toMatchObject([
      { id: '80', type: 'video', url: 'https://v/80-high', width: 1920, height: 1080, duration: 10 },
      { id: '30251', type: 'audio', url: 'https://a/flac', duration: 10 },
    ])
    const old = await runCommand('itemMedia', { args: { item: BVID } }, (url) =>
      url.includes('/wbi/view') ? ok({ bvid: BVID, cid: 1 }) : ok({ durl: [{ order: 1, url: 'https://v/1.flv', length: 5000 }] }),
    )
    expect(old.result).toMatchObject([{ id: '1', type: 'video', url: 'https://v/1.flv', duration: 5 }])

    // --all-tracks：全部视频轨按画质、码率从高到低，全部音频轨（含杜比全景声）按码率从高到低
    const withDolby = { ...dash, dolby: { type: 1, audio: [{ id: 30250, bandwidth: 500, baseUrl: 'https://a/dolby' }] } }
    const all = await runCommand('itemMedia', { args: { item: BVID }, options: { allTracks: true } }, (url) =>
      url.includes('/wbi/view') ? ok({ bvid: BVID, cid: 1 }) : ok({ dash: withDolby }),
    )
    expect(all.result.map((m: any) => [m.type, m.url])).toEqual([
      ['video', 'https://v/80-high'],
      ['video', 'https://v/80-low'],
      ['video', 'https://v/64'],
      ['audio', 'https://a/flac'],
      ['audio', 'https://a/dolby'],
      ['audio', 'https://a/192k'],
      ['audio', 'https://a/64k'],
    ])
    expect(all.result[0][RAW]).toEqual(dash.video[2])
    // 不带选项时不变：杜比全景声不参与挑最高码率的那一路
    const best = await runCommand('itemMedia', { args: { item: BVID } }, (url) => (url.includes('/wbi/view') ? ok({ bvid: BVID, cid: 1 }) : ok({ dash: withDolby })))
    expect(best.result.map((m: any) => m.url)).toEqual(['https://v/80-high', 'https://a/flac'])
  })

  it('item subtitles：字幕 JSON 按行归一化', async () => {
    const { result } = await runCommand('itemSubtitles', { args: { item: BVID } }, (url) => {
      if (url.includes('/wbi/view')) return ok({ bvid: BVID, cid: 1 })
      if (url.includes('/player/wbi/v2')) return ok({ subtitle: { subtitles: [{ lan: 'zh-CN', lan_doc: '中文', subtitle_url: '//aisubtitle.hdslb.com/bfs/x.json' }] } })
      return { body: [{ from: 0, to: 1.5, content: '你好' }] }
    })
    expect(result).toEqual([{ lang: 'zh-CN', name: '中文', url: 'https://aisubtitle.hdslb.com/bfs/x.json', lines: [{ from: 0, to: 1.5, text: '你好' }] }])
  })

  it('live gifts：只留本房间的礼物，金瓜子按 1000:1 换成元，银瓜子原样', async () => {
    const { result } = await runCommand('liveGifts', { args: { room: '21452505' } }, liveRoute())
    expect(result.map((g: any) => [g.id, g.name, g.price])).toEqual([
      ['1', '辣条', { amount: 100, currency: 'BILI_SILVER' }],
      ['31036', '小花花', { amount: 0.1, currency: 'CNY' }],
    ])
  })

  it('live list：不带 --category 走直播首页推荐（getListV2，按页翻、不签名）', async () => {
    const index = liveFixture('live-index.json')
    const { result, urls, requests } = await runCommand('liveList', {}, () => index)
    expect(urls).toEqual(['https://api.live.bilibili.com/xlive/web-interface/v1/index/getListV2?platform=web&page=1&web_location=444.7'])
    expect(requests[0]!.headers).toContainEqual(['origin', 'https://live.bilibili.com'])
    expect(result.page).toEqual({ cursor: '2', has_more: true })
    expect(result.data).toEqual([
      {
        id: '900001',
        url: 'https://live.bilibili.com/900001',
        title: '测试直播间标题1',
        status: 'live',
        host: { id: '920001', name: '测试主播1', url: 'https://space.bilibili.com/920001', avatar: 'https://i0.hdslb.com/bfs/face/fake1.jpg' },
        cover: 'https://i0.hdslb.com/bfs/live/fake_cover_1.jpg',
        stats: { viewers: 12345 },
      },
      {
        id: '900002',
        url: 'https://live.bilibili.com/900002',
        title: '测试直播间标题2',
        status: 'live',
        host: { id: '920002', name: '测试主播2', url: 'https://space.bilibili.com/920002', avatar: 'https://i0.hdslb.com/bfs/face/fake2.jpg' },
        cover: null,
        stats: { viewers: 678 },
      },
    ])
    expect(result.data[0][RAW]).toEqual(index.data.list[0])

    const next = await runCommand('liveList', { cursor: '3' }, () => ok({ list: [], has_more: 0 }))
    expect(next.urls[0]).toContain('&page=3&')
    expect(next.result.page).toEqual({ cursor: null, has_more: false })
  })

  it.each([
    ['父分区', '2', '2', '0'],
    ['子分区', '329', '2', '329'],
  ])('live list --category %s：按 live categories 解析出 (父, 子)，取分区页的 access_id 作 w_webid 再 wbi 签名', async (_kind, category, parent, area) => {
    const route = (url: string) => {
      if (url.includes('/getWebAreaList')) return liveFixture('live-area-list.json')
      if (url.startsWith('https://live.bilibili.com/p/eden/area-tags')) return readFileSync(join(LIVE_FIXTURES, 'live-area-page.html'), 'utf8')
      return liveFixture('live-area.json')
    }
    const { result, urls, requests } = await runCommand('liveList', { options: { category }, cursor: '2' }, route)
    expect(urls).toHaveLength(3)
    expect(urls[0]).toBe('https://api.live.bilibili.com/xlive/web-interface/v1/index/getWebAreaList?source_id=2')
    expect(urls[1]).toBe(`https://live.bilibili.com/p/eden/area-tags?parentAreaId=${parent}&areaId=${area}`)
    expect(requests[1]!.headers).toContainEqual(['referer', 'https://live.bilibili.com/'])
    expect(urls[2]).toMatch(
      new RegExp(
        `^https://api\\.live\\.bilibili\\.com/xlive/web-interface/v1/second/getList\\?platform=web&parent_area_id=${parent}&area_id=${area}` +
          '&sort_type=&page=2&vajra_business_key=&web_location=444\\.253&w_webid=fake\\.webid\\.token&w_rid=[0-9a-f]{32}&wts=1790000000$',
      ),
    )
    expect(result.page).toEqual({ cursor: '3', has_more: true })
    expect(result.data.map((l: any) => [l.id, l.host.name, l.cover, l.stats.viewers])).toEqual([
      ['800001', '测试主播1', 'https://i0.hdslb.com/bfs/live/fake_user_cover_1.jpg', 12345],
      ['800002', '测试主播2', 'https://i0.hdslb.com/bfs/live/fake_cover_2.jpg', 678],
    ])
  })

  it('live list --category：不存在的分区报 USAGE，提示 live categories，不请求列表', async () => {
    const { error, urls } = await runCommand('liveList', { options: { category: '99999' } }, () => liveFixture('live-area-list.json'))
    expect(error).toMatchObject({ code: 'USAGE', hint: 'catbus bilibili live categories' })
    expect(urls).toHaveLength(1)
  })

  it('live send：弹幕和送礼都返回直播间 id', async () => {
    const chat = await runCommand('liveSend', { args: { room: '21452505', text: '你好' } }, liveRoute(() => ok({ mode_info: { extra: '{"id_str":"abc"}' } })))
    expect(chat.result).toEqual({ id: '21452505' })
  })

  it('live send --gift：背包里够数时走背包，否则按礼物面板的价格付费送', async () => {
    const bag = await runCommand('liveSend', { args: { room: '21452505' }, options: { gift: '1', count: 2 } }, liveRoute((url) =>
      url.includes('bag_list') ? ok({ list: [{ gift_id: 1, gift_num: 1, bag_id: 111 }, { gift_id: 1, gift_num: 5, bag_id: 555 }] }) : ok({}),
    ))
    expect(bag.urls.at(-1)).toContain('/xlive/revenue/v2/gift/sendBagMultiUser?')
    expect(bag.urls.at(-1)).toContain('gift_id=1&ruid=10002&send_ruid=0&gift_num=2&coin_type=silver&bag_id=555&')
    expect(bag.result).toEqual({ id: '21452505' })

    const paid = await runCommand('liveSend', { args: { room: '21452505' }, options: { gift: '31036' } }, liveRoute((url) => (url.includes('bag_list') ? ok({ list: [] }) : ok({}))))
    expect(paid.urls.at(-1)).toContain('/xlive/revenue/v2/gift/sendGoldMultiUser?')
    expect(paid.urls.at(-1)).toContain('gift_id=31036&ruid=10002&send_ruid=0&gift_num=1&coin_type=gold&bag_id=0&')
    expect(paid.urls.at(-1)).toContain('&price=100&')
    expect(paid.result).toEqual({ id: '21452505' })

    const missing = await runCommand('liveSend', { args: { room: '21452505' }, options: { gift: '404' } }, liveRoute((url) => (url.includes('bag_list') ? ok({ list: [] }) : ok({}))))
    expect(missing.error).toMatchObject({ code: 'USAGE' })
  })

  it('live start / stop：自己的直播间用 resolveRoom(me)', async () => {
    const { result, urls } = await runCommand('liveStart', { options: { category: '86' } }, (url) =>
      url.includes('getRoomInfoOld') ? ok({ roomid: 6, roomStatus: 1 }) : ok({ rtmp: { addr: 'rtmp://live-push/', code: 'k' } }),
    )
    expect(urls[0]).toBe('https://api.live.bilibili.com/room/v1/Room/getRoomInfoOld?mid=10001')
    expect(result).toEqual({ id: '6', push: { url: 'rtmp://live-push/', key: 'k' } })
    const none = await runCommand('liveStop', {}, () => ok({ roomStatus: 0 }))
    expect(none.error).toMatchObject({ code: 'UPSTREAM', message: '这个账号还没有开通直播间' })
  })

  it('article publish：没有 --cover（上游没有专栏封面），--category 是数字的专栏分区', () => {
    const cmd = web().commands.get('article publish')!
    expect(Object.keys(cmd.options)).not.toContain('cover')
    expect(cmd.options.category!.safeParse('3').success).toBe(true)
    expect(cmd.options.category!.safeParse('abc').success).toBe(false)
  })
})

/** 捕获 warn / info 的 logger。 */
function captureLog(): Logger & { lines: string[] } {
  const lines: string[] = []
  return { lines, debug() {}, info: (m) => lines.push(`info ${m}`), warn: (m) => lines.push(`warn ${m}`) }
}

describe('bilibili 续期（上游 refresh_cookies）', () => {
  /** 按 URL 回复续期链路；refresh 为 cookie/refresh 的回复。 */
  async function run(refresh: { setCookie: boolean; token?: string }, confirmCode = 0) {
    const ctx = loggedCtx()
    ctx.credential.scopes.main!.tokens.refresh_token = 'old-refresh-token'
    const log = captureLog()
    ctx.log = log
    const urls: string[] = []
    const bodies: (string | null)[] = []
    const restoreRand = deterministic({ now: NOW })
    const json = (body: object, headers: [string, string][] = []) => fakeResponse(body, { headers: [['content-type', 'application/json'], ...headers] })
    const restore = mockSender((p) => {
      urls.push(p.url)
      bodies.push(p.body == null ? null : Buffer.from(p.body).toString('utf8'))
      if (p.url.includes('cookie/info')) return json({ code: 0, data: { refresh: true, timestamp: NOW } })
      if (p.url.includes('/correspond/1/')) return fakeResponse('<div id="1-name">fake-refresh-csrf</div>', { headers: [['content-type', 'text/html']] })
      if (p.url.includes('cookie/refresh')) {
        const cookies: [string, string][] = refresh.setCookie
          ? [
              ['set-cookie', 'SESSDATA=new-sessdata; Path=/; Domain=bilibili.com'],
              ['set-cookie', 'bili_jct=newcsrf; Path=/; Domain=bilibili.com'],
            ]
          : []
        return json({ code: 0, data: refresh.token ? { refresh_token: refresh.token } : {} }, cookies)
      }
      return json({ code: confirmCode, message: confirmCode ? '确认失败' : '0' })
    })
    try {
      const b = await bili(ctx)
      return { b, ctx, log, urls, bodies }
    } finally {
      restore()
      restoreRand()
    }
  }

  it('换到新 SESSDATA 后用新 csrf、旧 refresh_token 确认，保存新的 refresh_token', async () => {
    const { b, ctx, log, urls, bodies } = await run({ setCookie: true, token: 'new-refresh-token' })
    expect(urls.map((u) => new URL(u).pathname)).toEqual([
      '/x/passport-login/web/cookie/info',
      expect.stringMatching(/^\/correspond\/1\/[0-9a-f]+$/),
      '/x/passport-login/web/cookie/refresh',
      '/x/passport-login/web/confirm/refresh',
    ])
    expect(bodies[2]).toBe('csrf=fakecsrf0123456789abcdef01234567&refresh_csrf=fake-refresh-csrf&source=main_web&refresh_token=old-refresh-token')
    expect(bodies[3]).toBe('csrf=newcsrf&refresh_token=old-refresh-token')
    expect(b.jar.get('SESSDATA')).toBe('new-sessdata')
    expect(ctx.credential.scopes.main!.tokens.refresh_token).toBe('new-refresh-token')
    expect(log.lines).toEqual(['info 登录态已自动续期'])
  })

  it('响应没带新 SESSDATA：不确认、不动 refresh_token，只警告', async () => {
    const { ctx, log, urls } = await run({ setCookie: false, token: 'new-refresh-token' })
    expect(urls).toHaveLength(3)
    expect(ctx.credential.scopes.main!.tokens.refresh_token).toBe('old-refresh-token')
    expect(log.lines).toEqual([expect.stringMatching(/^warn 登录态续期失败：.*没有带新的 SESSDATA/)])
  })

  it('确认失败：新 Cookie 照样保存，警告旧会话没有失效；响应没有新 refresh_token 时删掉旧的', async () => {
    const { ctx, log } = await run({ setCookie: true }, -101)
    expect(ctx.credential.scopes.main!.tokens.refresh_token).toBeUndefined()
    expect(log.lines).toEqual([expect.stringContaining('warn 续期响应没有新的 refresh_token'), expect.stringContaining('warn 登录态已续期，但确认更新失败')])
  })
})

describe('bilibili 纯算', () => {
  it('评论区类型：稿件 1、专栏 12、动态 17', async () => {
    const b = new Bili(loggedCtx())
    const t = (s: string) => resolveReplyTarget(b, s)
    expect(await t(BVID)).toEqual({ type: 1, oid: '80433022', itemId: BVID })
    expect(await t('av170001')).toEqual({ type: 1, oid: '170001', itemId: 'BV17x411w7KC' })
    expect(await t('cv12345')).toEqual({ type: 12, oid: '12345', itemId: 'cv12345' })
    expect(await t('https://www.bilibili.com/read/cv12345?spm=1')).toEqual({ type: 12, oid: '12345', itemId: 'cv12345' })
    expect(await t('https://www.bilibili.com/read/mobile?id=12345')).toMatchObject({ type: 12, oid: '12345' })
    expect(await t('https://t.bilibili.com/987654321098765432')).toEqual({ type: 17, oid: '987654321098765432', itemId: '987654321098765432' })
    expect(await t('https://www.bilibili.com/opus/987654321098765432')).toMatchObject({ type: 17 })
    expect(await t('987654321098765432')).toMatchObject({ type: 17 })
    expect(await t('2251799813685247')).toMatchObject({ type: 1, oid: '2251799813685247' })
    await expect(t('什么')).rejects.toMatchObject({ code: 'USAGE', hint: expect.stringContaining('动态链接或动态 ID') })
  })

  it('动态与收藏夹参数：ID、链接都接受', async () => {
    const b = new Bili(loggedCtx())
    for (const s of ['987654321098765432', 'https://t.bilibili.com/987654321098765432?share=1', 'https://www.bilibili.com/opus/987654321098765432', 'dyn:987654321098765432']) {
      expect(await resolveDynamic(b, s)).toBe('987654321098765432')
    }
    await expect(resolveDynamic(b, 'abc')).rejects.toMatchObject({ code: 'USAGE' })
    for (const s of ['123456', 'https://space.bilibili.com/10001/favlist?fid=123456&ftype=create', 'https://www.bilibili.com/medialist/detail/ml123456', 'ml123456']) {
      expect(await resolveFolder(b, s)).toBe('123456')
    }
    await expect(resolveFolder(b, 'https://space.bilibili.com/10001/favlist')).rejects.toMatchObject({ code: 'USAGE' })
  })

  it('业务码：请求过于频繁和 -412 为 rate_limit，-352 为 blocked', () => {
    const kind = (code: number) => {
      try {
        check(loggedCtx(), { code, message: 'x', data: null })
      } catch (err) {
        return [(err as CatbusError).code, ((err as CatbusError).detail as { kind: string }).kind]
      }
    }
    expect(kind(-509)).toEqual(['RISK_CONTROL', 'rate_limit'])
    expect(kind(-799)).toEqual(['RISK_CONTROL', 'rate_limit'])
    expect(kind(-412)).toEqual(['RISK_CONTROL', 'rate_limit'])
    expect(kind(-352)).toEqual(['RISK_CONTROL', 'blocked'])
    expect(kind(340022)).toEqual(['RISK_CONTROL', 'captcha'])
  })

  it('稿件审核状态：state ≥ 0 已发布，打回 / 审核中按码表，其余为 null', () => {
    const status = (state: number) => norm.archive({ Archive: { bvid: BVID, state } }).status
    expect([0, 1].map(status)).toEqual(['published', 'published'])
    expect([-2, -4, -16, -100].map(status)).toEqual(['rejected', 'rejected', 'rejected', 'rejected'])
    expect([-1, -6, -30, -40].map(status)).toEqual(['reviewing', 'reviewing', 'reviewing', 'reviewing'])
    expect(status(-999)).toBeNull()
  })

  it('视频弹幕 protobuf：idStr 优先，offset 为秒，按 ctime 出时间', () => {
    const W = pb.protobuf.Writer
    const elem = (id: number, progress: number, text: string, ctime: number, idStr?: string) => {
      const w = W.create().uint32(8).int64(id).uint32(16).int32(progress).uint32(58).string(text).uint32(64).int64(ctime)
      if (idStr) w.uint32(98).string(idStr)
      return w.finish()
    }
    const reply = W.create()
    for (const e of [elem(1, 12500, '第一条', 1700000000, '1234567890123456789'), elem(42, 0, '第二条', 1700000001)]) reply.uint32(10).bytes(e)
    expect(commands.decodeDanmaku(reply.finish(), BVID)).toEqual([
      { id: '1234567890123456789', item_id: BVID, offset: 12.5, text: '第一条', created_at: '2023-11-15T06:13:20+08:00' },
      { id: '42', item_id: BVID, offset: 0, text: '第二条', created_at: '2023-11-15T06:13:21+08:00' },
    ])
  })

  it('视频弹幕 --raw：挂上原始字段（类型、字号、颜色），取不到的为 null', () => {
    const W = pb.protobuf.Writer
    // id=1 progress=2 mode=3 fontsize=4 color=5 content=7 ctime=8 pool=11 idStr=12
    const e = W.create().uint32(8).int64(7).uint32(16).int32(3000).uint32(24).int32(5).uint32(32).int32(25).uint32(40).uint32(16711680)
    e.uint32(58).string('顶部红字').uint32(64).int64(1700000000).uint32(88).int32(1).uint32(98).string('77')
    const reply = W.create().uint32(10).bytes(e.finish())
    const [d] = commands.decodeDanmaku(reply.finish(), BVID)
    expect(d).toMatchObject({ id: '77', offset: 3, text: '顶部红字' })
    expect((d as any)[RAW]).toEqual({
      id: '7',
      progress: 3000,
      mode: 5,
      fontsize: 25,
      color: 16711680,
      midHash: null,
      content: '顶部红字',
      ctime: 1700000000,
      weight: null,
      pool: 1,
      idStr: '77',
      attr: null,
    })
  })

  it('直播长连 pack / unpack：头 16 字节；zlib（ver 2）、brotli（ver 3）嵌套解开，op 3 为人气值', () => {
    const head = commands.pack(Buffer.from('ab'), 7, 0)
    expect([...head.subarray(0, 16)]).toEqual([0, 0, 0, 18, 0, 16, 0, 0, 0, 0, 0, 7, 0, 0, 0, 1])
    const chat = { cmd: 'DANMU_MSG', info: [[0, 1, 25, 16777215, 1700000000000], '弹幕', [7, '观众']] }
    const like = { cmd: 'LIKE_INFO_V3_CLICK', data: { uid: 8, uname: '点赞的' } }
    const plain = Buffer.concat([commands.pack(Buffer.from(JSON.stringify(chat)), 5, 0), commands.pack(Buffer.from(JSON.stringify(like)), 5, 0)])
    const zlib = commands.pack(deflateSync(plain), 5, 2)
    const brotli = commands.pack(brotliCompressSync(zlib), 5, 3)
    const heartbeat = commands.pack(Buffer.from([0, 0, 0x30, 0x39]), 3, 1)
    expect(commands.unpack(Buffer.concat([brotli, heartbeat]))).toEqual([
      [5, chat],
      [5, like],
      [3, 12345],
    ])
  })

  it('直播进场消息 INTERACT_WORD：1 进场，2 / 4 / 5 关注，3 分享为 other', () => {
    const t = (msg_type: number) => norm.liveEvent({ cmd: 'INTERACT_WORD', data: { msg_type, uid: 1, uname: 'u', timestamp: 1700000000 } })
    expect([1, 2, 4, 5].map((x) => t(x).type)).toEqual(['enter', 'follow', 'follow', 'follow'])
    expect(t(3)).toMatchObject({ type: 'other', text: '分享直播间', user: { id: '1' } })
    expect(t(9)).toMatchObject({ type: 'other', text: 'INTERACT_WORD' })
  })

  it('直播间：纯数字与直播间链接不查主播', async () => {
    const b = new Bili(loggedCtx())
    expect(await resolveRoom(b, '6')).toBe('6')
    expect(await resolveRoom(b, 'https://live.bilibili.com/h5/21452505?x=1')).toBe('21452505')
    await expect(resolveRoom(b, 'abc')).rejects.toMatchObject({ code: 'USAGE' })
  })

  it('弹幕样式：颜色、字号、位置', () => {
    expect(commands.danmakuStyle({})).toEqual({})
    expect(commands.danmakuStyle({ color: '#FF0000', fontSize: 18, position: 'top' })).toEqual({ color: 16711680, fontsize: 18, mode: 5 })
    expect(commands.danmakuStyle({ color: '65280', position: 'bottom' })).toEqual({ color: 65280, mode: 4 })
  })

  it('推荐流游标：兼容只有页号的旧游标', () => {
    expect(commands.parseFeedCursor(null)).toEqual({ page: 1, showlist: '' })
    expect(commands.parseFeedCursor('3')).toEqual({ page: 3, showlist: '' })
    expect(commands.parseFeedCursor('4:av_1,av_n_2')).toEqual({ page: 4, showlist: 'av_1,av_n_2' })
  })

  it('直播长连：人气值与未映射的 cmd 输出为 other', () => {
    expect(norm.popularityEvent(1234)).toMatchObject({ type: 'other', text: '人气值 1234', user: null })
    expect(norm.liveEvent({ cmd: 'WATCHED_CHANGE', data: { num: 12000, text_large: '1.2万人看过' } })).toMatchObject({ type: 'other', text: '1.2万人看过' })
    expect(norm.liveEvent({ cmd: 'ONLINE_RANK_COUNT', data: { count: 3 } })).toMatchObject({ type: 'other', text: '在线 3', user: null, stats: { viewers: 3, likes: null } })
    expect(norm.liveEvent({ cmd: 'ONLINE_RANK_COUNT', data: { count: 3, online_count: 1520, online_count_text: '1520' } })).toMatchObject({ stats: { viewers: 1520 } })
    expect(norm.liveEvent({ cmd: 'LIKE_INFO_V3_UPDATE', data: { click_count: 8765 } })).toMatchObject({ type: 'other', text: '点赞 8765', stats: { viewers: null, likes: 8765 } })
    expect(norm.liveEvent({ cmd: 'DANMU_MSG', info: [[0, 1, 25, 0, 1700000000000], '弹幕', [7, '观众']] })).toMatchObject({ stats: null })
    expect(norm.liveEvent({ cmd: 'GUARD_BUY', data: { uid: 5, username: 'g', gift_name: '舰长', num: 1, start_time: 1700000000 } })).toMatchObject({
      type: 'gift',
      user: { id: '5', name: 'g' },
      gift: { name: '舰长', count: 1 },
    })
    expect(norm.liveEvent({ cmd: 'DANMU_MSG:4:0:2:2:2:0', info: [[0, 1, 25, 16777215, 1700000000000], '弹幕', [7, '观众']] })).toMatchObject({
      type: 'chat',
      text: '弹幕',
      user: { id: '7', name: '观众' },
    })
  })

  it('av / bv 互转', () => {
    expect(av2bv(170001)).toBe('BV17x411w7KC')
    expect(bv2av('BV17x411w7KC')).toBe('170001')
    expect(bv2av(av2bv('80433022'))).toBe('80433022')
  })

  it('WBI：签名串排序、剔除 !\'()*，发出的参数保持原顺序', () => {
    const key = mixinKey('https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png', 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png')
    expect(key).toBe(MIXIN)
    const signed = encWbi(
      [
        ['foo', '114'],
        ['bar', '514'],
        ['zab', 1919810],
      ],
      key,
      1702204169,
    )
    expect(signed).toEqual([
      ['foo', '114'],
      ['bar', '514'],
      ['zab', 1919810],
      ['w_rid', '8f6f2b5b3d485fe1886cec6a0be8c5d4'],
      ['wts', 1702204169],
    ])
  })

  it('murmur3_x64_128', () => {
    expect(murmur3Hex('')).toBe(murmur3Hex(''))
    expect(murmur3Hex('hello world', 31)).toMatch(/^[0-9a-f]{32}$/)
  })

  it('极验自定义 base64 与 tt 混淆', () => {
    expect(geetest.customB64(Buffer.from('abc'))).toHaveLength(4)
    expect(geetest.customB64(Buffer.from('ab')).endsWith('.')).toBe(true)
    expect(geetest.csCipher('abcdef', null, '')).toBe('abcdef')
  })
})

describe('bilibili 评论置顶', () => {
  it('comment pin / unpin：只发 type、oid、rpid、action 与 csrf', async () => {
    const pin = await runCommand('commentPin', { args: { item: BVID, comment: '123456' } }, () => ({ code: 0, message: '0', ttl: 1 }))
    expect(pin.error).toBeUndefined()
    expect(pin.urls[0]).toBe('https://api.bilibili.com/x/v2/reply/top')
    expect(Object.fromEntries(new URLSearchParams(pin.bodies[0] as string))).toEqual({
      type: '1',
      oid: '80433022',
      rpid: '123456',
      action: '1',
      csrf: 'fakecsrf0123456789abcdef01234567',
    })
    expect(pin.result).toEqual({ id: '123456' })

    const unpin = await runCommand('commentUnpin', { args: { item: BVID, comment: '123456' } }, () => ({ code: 0, message: '0', ttl: 1 }))
    expect(unpin.error).toBeUndefined()
    expect(new URLSearchParams(unpin.bodies[0] as string).get('action')).toBe('0')
  })

  it('专栏走 type=12，动态走 type=17', async () => {
    const cv = await runCommand('commentPin', { args: { item: 'https://www.bilibili.com/read/cv12345', comment: '9' } }, () => ({ code: 0, message: '0', ttl: 1 }))
    expect(new URLSearchParams(cv.bodies[0] as string).get('type')).toBe('12')
    const dyn = await runCommand('commentPin', { args: { item: 'dyn:987654321098765432', comment: '9' } }, () => ({ code: 0, message: '0', ttl: 1 }))
    expect(new URLSearchParams(dyn.bodies[0] as string).get('type')).toBe('17')
  })
})

describe('bilibili user update（非上游，没有对拍）', () => {
  const ACCOUNT = 'https://api.bilibili.com/x/member/web/account'
  const MESSAGE = 'https://api.bilibili.com/x/member/uname/update/message'
  const space = (over: object = {}) => ({ mid: 10001, name: '旧名', face: 'http://i0.hdslb.com/bfs/face/a.jpg', sign: '旧签名', ...over })
  const route = (over: Record<string, unknown> = {}) => (url: string) => {
    for (const [k, v] of Object.entries(over)) if (url.includes(k)) return v
    if (url.startsWith(MESSAGE)) return ok({ allow: true, uname_message: '' })
    if (url.startsWith(ACCOUNT)) return ok({ mid: 10001, uname: '旧名', sign: '旧签名', sex: '男', birthday: '2000-01-02', nick_free: false })
    if (url.includes('/x/space/wbi/acc/info')) return ok(space())
    return { code: 0, message: '0', ttl: 1 }
  }

  it('只给 --bio：走签名接口，不碰昵称；返回自己的资料，签名用提交的值', async () => {
    const { urls, bodies, result, error } = await runCommand('userUpdate', { options: { bio: '新签名' } }, route())
    expect(error).toBeUndefined()
    expect(urls[0]).toBe('https://api.bilibili.com/x/member/web/sign/update')
    expect(bodies[0]).toBe(`user_sign=${encodeURIComponent('新签名')}&csrf=${CSRF}`)
    expect(urls.some((u) => u.includes('/x/member/web/update') || u.startsWith(MESSAGE))).toBe(false)
    expect(urls).toHaveLength(2)
    expect(urls[1]).toContain('/x/space/wbi/acc/info?mid=10001')
    // 签名要审核：空间资料还是旧的，返回的是提交的值
    expect(result).toMatchObject({ id: '10001', name: '旧名', bio: '新签名', url: 'https://space.bilibili.com/10001' })
  })

  it('--name：先查资格，再把当前的性别、生日连同签名整表提交', async () => {
    const { urls, bodies, error } = await runCommand('userUpdate', { options: { name: '新名' } }, route())
    expect(error).toBeUndefined()
    expect(urls.slice(0, 3)).toEqual([MESSAGE, ACCOUNT, 'https://api.bilibili.com/x/member/web/update'])
    expect(bodies[2]).toBe(`uname=${encodeURIComponent('新名')}&usersign=${encodeURIComponent('旧签名')}&sex=${encodeURIComponent('男')}&birthday=2000-01-02&source=profile_web&csrf=${CSRF}`)
    // 同时给 --bio 时签名跟着整表一起提交，不再单独调签名接口
    const both = await runCommand('userUpdate', { options: { name: '新名', bio: '新签名' } }, route())
    expect(both.bodies[2]).toContain(`usersign=${encodeURIComponent('新签名')}`)
    expect(both.urls.some((u) => u.includes('sign/update'))).toBe(false)
  })

  it('--name：不允许改名时不提交；昵称重复（data.code 40014）报 UPSTREAM，hint 给推荐昵称', async () => {
    const denied = await runCommand('userUpdate', { options: { name: '新名' } }, route({ [MESSAGE]: ok({ allow: false, uname_message: '30 天内只能改一次' }) }))
    expect(denied.error).toMatchObject({ code: 'UPSTREAM', message: expect.stringContaining('30 天内只能改一次') })
    expect(denied.urls).toEqual([MESSAGE])
    const taken = await runCommand('userUpdate', { options: { name: '新名' } }, route({ '/x/member/web/update': ok({ code: 40014, name_list: ['新名_1', '新名2026'] }) }))
    expect(taken.error).toMatchObject({ code: 'UPSTREAM', message: '昵称已被占用', hint: '可用的昵称：新名_1、新名2026', detail: { code: 40014 } })
    const long = await runCommand('userUpdate', { options: { bio: 'x'.repeat(80) } }, route({ 'sign/update': { code: 40022, message: '签名过长' } }))
    expect(long.error).toMatchObject({ code: 'UPSTREAM', message: '签名太长，最多 70 字', detail: { code: 40022 } })
    // data.code 不在表里时用 data.message，不用顶层的 '0'
    const other = await runCommand('userUpdate', { options: { name: '新名' } }, route({ '/x/member/web/update': ok({ code: 40099, message: '昵称不合规' }) }))
    expect(other.error).toMatchObject({ code: 'UPSTREAM', message: '昵称不合规', detail: { code: 40099 } })
  })

  it('--avatar：图片 multipart 直传，csrf 在 query 里；格式不对报 USAGE，不发请求', async () => {
    const { requests, result, error } = await runCommand(
      'userUpdate',
      { options: { avatar: IMAGE_FILE } },
      route({ 'face/update': { code: 0, message: 'OK', ttl: 1, data: 'http://i2.hdslb.com/bfs/face/new.jpg' } }),
    )
    expect(error).toBeUndefined()
    expect(requests[0]!.url).toBe(`https://api.bilibili.com/x/member/web/face/update?csrf=${CSRF}`)
    // 头像用接口返回的新地址，不等空间资料刷新
    expect(result.avatar).toBe('https://i2.hdslb.com/bfs/face/new.jpg')
    expect(requests[0]!.multipart!.map((m) => [m.name, m.filename ?? null, m.contentType ?? null])).toEqual([
      ['dopost', null, null],
      ['DisplayRank', null, null],
      ['face', 'pic.png', 'image/png'],
    ])
    const txt = join(FIXTURES, 'face.txt')
    writeFileSync(txt, 'not an image')
    const bad = await runCommand('userUpdate', { options: { avatar: txt } }, route())
    expect(bad.error).toMatchObject({ code: 'USAGE' })
    expect(bad.urls).toEqual([])
  })

  it('注册表：非上游，带 --name 时需要确认', () => {
    const c = web().commands.get('user update')!
    expect(c).toMatchObject({ upstream: 'partial', note: expect.stringContaining('非上游') })
    const confirm = c.confirm as (o: object) => boolean
    expect([confirm({ bio: 'x' }), confirm({ avatar: 'a.png' }), confirm({ name: 'n' })]).toEqual([false, false, true])
  })
})

describe('bilibili 定时发布', () => {
  it('submitArchive：给了 dtime 才写进 body', async () => {
    const requests: PreparedRequest[] = []
    const restore = mockSender((p) => {
      requests.push(p)
      return fakeResponse({ code: 0, message: '0', data: { bvid: BVID } }, { headers: [['content-type', 'application/json']], url: p.url })
    })
    try {
      await logged((b) => api.submitArchive(b, { videos: [{ filename: 'n1', biz_id: 9 }], title: 't', tid: 17, tag: 'a', dtime: 1790090000 }))
      await logged((b) => api.submitArchive(b, { videos: [{ filename: 'n1', biz_id: 9 }], title: 't', tid: 17, tag: 'a' }))
    } finally {
      restore()
    }
    const bodies = requests.map((p) => JSON.parse(Buffer.from(p.body as Uint8Array).toString('utf8')))
    expect(bodies[0].dtime).toBe(1790090000)
    expect(bodies[1]).not.toHaveProperty('dtime')
  })

  it('item publish：--schedule 早于 2 小时后时报 USAGE，不发请求', async () => {
    const soon = new Date(NOW + 3600_000).toISOString()
    const { error, urls } = await runCommand(
      'itemPublish',
      { options: { video: COVER_FILE, title: 't', tag: ['a'], category: '17', schedule: soon } },
      () => ({ code: 0, message: '0', data: { bvid: BVID } }),
    )
    expect(error).toMatchObject({ code: 'USAGE' })
    expect(urls).toEqual([])
  })
})

describe('bilibili 投稿话题', () => {
  it('投稿请求携带话题 ID 与名称，未指定时保留原来的默认值', async () => {
    const requests: PreparedRequest[] = []
    const restore = mockSender((p) => {
      requests.push(p)
      return fakeResponse({ code: 0, message: '0', data: { bvid: BVID } }, { headers: [['content-type', 'application/json']], url: p.url })
    })
    const base = { videos: [{ filename: 'n1', biz_id: 9 }], title: 't', tid: 17, tag: 'a' }
    try {
      await logged((b) => api.submitArchive(b, { ...base, topicId: 1255303, topicName: 'AI IN ALL！' }))
      await logged((b) => api.submitArchive(b, base))
    } finally { restore() }
    const bodies = requests.map((p) => JSON.parse(Buffer.from(p.body as Uint8Array).toString('utf8')))
    expect(bodies[0]).toMatchObject({ topic_id: 1255303, topic_name: 'AI IN ALL！' })
    expect(bodies[1]).toMatchObject({ topic_id: 0, topic_name: '' })
  })

  it('投稿命令将话题参数传到最终提交请求', async () => {
    const { error, bodies } = await runCommand('itemPublish', {
      options: { video: COVER_FILE, title: 't', tag: ['a'], category: '17', topic: ['1255303'], topicName: 'AI IN ALL！' },
    }, (url) => {
      if (url.includes('/preupload?')) return { OK: 1, endpoint: 'https://upload.example', upos_uri: 'upos://demo/test.mp4', auth: 'fake', biz_id: 9, chunk_size: 1024 }
      if (url.includes('uploads&')) return { OK: 1, upload_id: 'fake-upload' }
      if (url.startsWith('https://upload.example/')) return { OK: 1 }
      if (url.includes('/x/vu/web/add/v3')) return { code: 0, message: '0', data: { bvid: BVID } }
      return { code: 0, message: '0', data: {} }
    })
    expect(error).toBeUndefined()
    const body = bodies.find((b) => typeof b === 'string' && b.includes('"topic_id"'))
    expect(JSON.parse(String(body))).toMatchObject({ topic_id: 1255303, topic_name: 'AI IN ALL！' })
  })

  it('无效的话题参数在上传前报错', async () => {
    for (const options of [
      { topic: ['1255303'] }, { topicName: 'AI IN ALL！' },
      { topic: ['abc'], topicName: 'AI IN ALL！' }, { topic: ['1', '2'], topicName: '话题' },
      { topic: ['0'], topicName: '话题' }, { topic: ['9007199254740992'], topicName: '话题' },
      { topic: ['1255303'], topicName: '  ' },
    ]) {
      const { error, urls } = await runCommand('itemPublish', { options: { video: COVER_FILE, title: 't', tag: ['a'], category: '17', ...options } }, () => ({}))
      expect(error, JSON.stringify(options)).toMatchObject({ code: 'USAGE' })
      expect(urls).toEqual([])
    }
  })

  it('投稿命令暴露话题选项', () => {
    const c = web().commands.get('item publish')!
    expect(c.options).toHaveProperty('topic')
    expect(c.options).toHaveProperty('topicName')
  })
})

describe('bilibili 双封面（16:9 + 4:3）与只改资料', () => {
  const VIEW = 'https://member.bilibili.com/x/vupre/web/archive/view'
  const COVER_UP = 'https://member.bilibili.com/x/vu/web/cover/up'
  const EDIT = 'https://member.bilibili.com/x/vu/web/edit'
  /** 原稿的定时发布时间（unix 秒），编辑不给 --schedule 时应当沿用。 */
  const DTIME = 1790090000

  /** 编辑页数据按请求里的 aid 回；分 P 带 filename 与 cid，x/vu/web/edit 需要这两项。 */
  const route = (extra: Record<string, unknown> = {}) => (url: string) => {
    for (const [k, v] of Object.entries(extra)) if (url.includes(k)) return v
    if (url.startsWith(VIEW)) {
      const aid = Number(new URL(url).searchParams.get('aid'))
      return ok({
        archive: { aid, bvid: BVID, title: '旧标题', tid: 231, tag: '旧标签', desc: '旧简介', cover: 'https://x/old16x9.jpg', cover43: 'https://x/old4x3.jpg', copyright: 1, is_only_self: 1, dtime: DTIME },
        videos: [{ cid: 43291905898, filename: 'n230101abc', index: 1, title: '旧标题', desc: '', duration: 0 }],
      })
    }
    if (url === COVER_UP) return ok({ url: 'https://archive.biliimg.com/bfs/archive/new.jpg' })
    if (url.startsWith(EDIT)) return ok({ bvid: BVID })
    return { code: 0, message: '0', ttl: 1 }
  }

  const editBody = (bodies: unknown[]) => {
    const raw = bodies.find((b) => typeof b === 'string' && b.includes('"videos"'))
    return JSON.parse(String(raw))
  }

  it('不给 --video：沿用原稿分 P，只换 16:9 与 4:3 两张封面', async () => {
    const { bodies, urls, error } = await runCommand('itemEdit', { args: { item: BVID }, options: { cover: COVER_FILE, cover43: COVER_FILE } }, route())
    expect(error).toBeUndefined()
    const body = editBody(bodies)
    expect(body).toMatchObject({ aid: expect.any(Number), cover: 'https://archive.biliimg.com/bfs/archive/new.jpg', cover43: 'https://archive.biliimg.com/bfs/archive/new.jpg' })
    expect(body.videos).toEqual([{ filename: 'n230101abc', title: '旧标题', desc: '', cid: 43291905898 }])
    // 两张封面各上传一次，没有上传视频
    expect(urls.filter((u) => u === COVER_UP)).toHaveLength(2)
    expect(urls.some((u) => u.includes('upos'))).toBe(false)
  })

  it('只改标题：封面沿用原稿的 16:9 与 4:3，不上传任何封面', async () => {
    const { bodies, urls, error } = await runCommand('itemEdit', { args: { item: BVID }, options: { title: '新标题' } }, route())
    expect(error).toBeUndefined()
    const body = editBody(bodies)
    expect(body).toMatchObject({ title: '新标题', cover: 'https://x/old16x9.jpg', cover43: 'https://x/old4x3.jpg', is_only_self: 1 })
    expect(urls).not.toContain(COVER_UP)
  })

  it('什么都不给：报 USAGE，不发请求', async () => {
    const { error, urls } = await runCommand('itemEdit', { args: { item: BVID }, options: {} }, route())
    expect(error).toMatchObject({ code: 'USAGE' })
    expect(urls).toEqual([])
  })

  it('submitArchive / editArchive：不给 4:3 封面时不写 cover43（保持原请求形状）', async () => {
    const requests: PreparedRequest[] = []
    const restore = mockSender((p) => {
      requests.push(p)
      return fakeResponse({ code: 0, message: '0', data: { bvid: BVID } }, { headers: [['content-type', 'application/json']], url: p.url })
    })
    try {
      await logged((b) => api.submitArchive(b, { videos: [{ filename: 'n1', biz_id: 9 }], title: 't', tid: 17, tag: 'a', cover: 'https://x/c.jpg' }))
      await logged((b) => api.submitArchive(b, { videos: [{ filename: 'n1', biz_id: 9 }], title: 't', tid: 17, tag: 'a', cover: 'https://x/c.jpg', cover43: 'https://x/c43.jpg' }))
      await logged((b) => api.editArchive(b, { aid: 1, videos: [{ filename: '', biz_id: 9 }], title: 't', tid: 17, tag: 'a', cover: 'https://x/c.jpg', cover43: 'https://x/c43.jpg' }))
    } finally {
      restore()
    }
    const bodies = requests.map((p) => JSON.parse(Buffer.from(p.body as Uint8Array).toString('utf8')))
    expect(bodies[0]).not.toHaveProperty('cover43')
    expect(bodies[1]).toMatchObject({ cover: 'https://x/c.jpg', cover43: 'https://x/c43.jpg' })
    expect(bodies[2]).toMatchObject({ aid: 1, cover43: 'https://x/c43.jpg' })
  })

  it('--schedule：不给时沿用原稿的定时，none 取消定时', async () => {
    const keep = await runCommand('itemEdit', { args: { item: BVID }, options: { title: '新标题' } }, route())
    expect(editBody(keep.bodies).dtime).toBe(DTIME)
    const cancel = await runCommand('itemEdit', { args: { item: BVID }, options: { schedule: 'none' } }, route())
    expect(editBody(cancel.bodies).dtime).toBe(0)
  })
})

describe('bilibili 合集（series）', () => {
  const SEASONS = 'https://member.bilibili.com/x2/creative/web/seasons'
  const ADD = 'https://member.bilibili.com/x2/creative/web/season/section/episodes/add'

  const route = (over: { seasons?: unknown } = {}) => (url: string) => {
    if (url.startsWith(SEASONS)) {
      return over.seasons ?? ok({
        total: 1,
        seasons: [
          {
            season: { id: 9514897, title: '鲸鱼娘打工日记', ep_num: 14 },
            sections: { sections: [{ id: 10660317, type: 1, title: '正片', epCount: 14 }] },
          },
        ],
      })
    }
    if (url.includes('/x/web/archive/videos')) return ok({ archive: { aid: 80433022, bvid: BVID, title: '旧标题' }, videos: [{ cid: 43455154355, index: 1, title: '旧标题' }] })
    if (url.startsWith(ADD)) return ok({})
    return { code: 0, message: '0', ttl: 1 }
  }

  it('series list：id / 标题 / 集数 / 链接，只能列自己的', async () => {
    const { result, error } = await runCommand('seriesList', {}, route())
    expect(error).toBeUndefined()
    expect(result.data).toEqual([{ id: '9514897', name: '鲸鱼娘打工日记', count: 14, url: expect.stringContaining('/channel/collectiondetail?sid=9514897') }])
    expect(result.page).toEqual({ cursor: null, has_more: false })
    const other = await runCommand('seriesList', { args: { user: '2' } }, route())
    expect(other.error).toMatchObject({ code: 'UNSUPPORTED' })
  })

  it('series add：按合集 ID 找到小节，用 season/switch 挂稿', async () => {
    const { bodies, error, result } = await runCommand('seriesAdd', { args: { series: '9514897', item: BVID } }, route())
    expect(error).toBeUndefined()
    expect(result).toEqual({ id: BVID })
    const addBody = bodies.map((b) => String(b)).find((b) => b.includes('sectionId'))
    expect(JSON.parse(String(addBody))).toEqual({ sectionId: 10660317, episodes: [{ aid: 80433022, cid: 43455154355, title: '旧标题', charging_pay: 0 }] })
  })

  it('series add：合集链接也能识别，找不到合集时报 USAGE', async () => {
    const link = 'https://space.bilibili.com/1/channel/collectiondetail?sid=9514897'
    const hit = await runCommand('seriesAdd', { args: { series: link, item: BVID } }, route())
    expect(hit.error).toBeUndefined()
    const miss = await runCommand('seriesAdd', { args: { series: '404', item: BVID } }, route())
    expect(miss.error).toMatchObject({ code: 'USAGE' })
    expect(miss.urls.every((u) => !u.includes('episodes/add'))).toBe(true)
  })
})

describe('bilibili：列表里的视频时长（normalize）', () => {
  it('durationOf 认秒数和「mm:ss」「h:mm:ss」，取不到为 null', async () => {
    const { durationOf } = await import('../src/platforms/bilibili/web/normalize.js')
    expect(durationOf(411)).toBe(411)
    expect(durationOf('28:24')).toBe(1704)
    expect(durationOf('1:02:03')).toBe(3723)
    expect(durationOf('0:00')).toBeNull()
    expect(durationOf('')).toBeNull()
    expect(durationOf('ab:cd')).toBeNull()
    expect(durationOf(null)).toBeNull()
  })

  it('各列表的视频卡片带一条 url 为 null、只有时长的视频 Media', async () => {
    const norm = await import('../src/platforms/bilibili/web/normalize.js')
    const media = (it: { media: unknown[] }) => JSON.parse(JSON.stringify(it.media))
    const one = (duration: number, width: number | null = null, height: number | null = null) => [{ id: null, type: 'video', url: null, width, height, duration }]
    expect(media(norm.searchVideo({ bvid: 'BV1', duration: '28:24' }))).toEqual(one(1704))
    expect(media(norm.spaceVideo({ bvid: 'BV1', length: '03:04' }))).toEqual(one(184))
    expect(media(norm.feedVideo({ bvid: 'BV1', duration: 14381 }))).toEqual(one(14381))
    expect(media(norm.favVideo({ bvid: 'BV1', duration: 46 }))).toEqual(one(46))
    expect(media(norm.followingVideo({ modules: { module_dynamic: { major: { archive: { bvid: 'BV1', duration_text: '02:22' } } } } })!)).toEqual(one(142))
    // view：竖屏稿件 dimension.rotate=1 时宽高对调
    expect(media(norm.video({ bvid: 'BV1', duration: 60, dimension: { width: 1920, height: 1080, rotate: 1 } }))).toEqual(one(60, 1080, 1920))
    expect(media(norm.archive({ Archive: { bvid: 'BV1', duration: 30, dimension: { width: 1920, height: 1080, rotate: 0 } } }))).toEqual(one(30, 1920, 1080))
    // 没有时长时仍是空数组
    expect(norm.searchVideo({ bvid: 'BV1' }).media).toEqual([])
  })
})

describe('bilibili live list：CLI 分页', () => {
  useTempHome()

  it('--category --all 翻到 has_more 为 0；分区页 HTML 每条命令只取一次，新命令重新取', async () => {
    await writeCredential(loggedCtx().credential)
    const area = liveFixture('live-area.json')
    const pages: number[] = []
    const htmls: string[] = []
    const restoreRand = deterministic({ now: NOW })
    const restore = mockSender((p) => {
      const json = (body: object) => fakeResponse(body, { headers: [['content-type', 'application/json']], url: p.url })
      if (p.url.includes('/getWebAreaList')) return json(liveFixture('live-area-list.json'))
      if (p.url.startsWith('https://live.bilibili.com/p/eden/area-tags')) {
        htmls.push(p.url)
        return fakeResponse(readFileSync(join(LIVE_FIXTURES, 'live-area-page.html'), 'utf8'), { headers: [['content-type', 'text/html']], url: p.url })
      }
      const u = new URL(p.url)
      expect(u.pathname).toBe('/xlive/web-interface/v1/second/getList')
      expect(u.searchParams.get('w_webid')).toBe('fake.webid.token')
      const pn = Number(u.searchParams.get('page'))
      pages.push(pn)
      const list = area.data.list.map((v: any) => ({ ...v, roomid: v.roomid + pn * 10 }))
      return json(ok({ ...area.data, list, has_more: pn < 3 ? 1 : 0 }))
    })
    try {
      const all = await cli('bilibili', 'live', 'list', '--category', '86', '-a', 'default', '-q', '--all')
      expect(all.code).toBe(0)
      expect(all.env).toMatchObject({ ok: true, resource: 'live', action: 'list', page: { cursor: null, has_more: false } })
      expect(all.env.data.map((l: any) => l.id)).toEqual(['800011', '800012', '800021', '800022', '800031', '800032'])
      expect(pages).toEqual([1, 2, 3])
      expect(htmls).toEqual(['https://live.bilibili.com/p/eden/area-tags?parentAreaId=2&areaId=86'])

      const limited = await cli('bilibili', 'live', 'list', '--category', '86', '-a', 'default', '-q', '--limit', '3')
      expect(limited.env.data).toHaveLength(3)
      expect(limited.env.page).toEqual({ cursor: '2#skip=1', has_more: true })
      expect(htmls).toHaveLength(2)
    } finally {
      restore()
      restoreRand()
    }
  })
})

describe('bilibili 评论区投票', () => {
  useTempHome()
  const options = { title: '选张头像', option: ['蓝', '绿'], duration: '48h' }
  const voteUrl = 'https://t.bilibili.com/vote/h5/index/#/result?vote_id=123'

  it('文字投票仅创建一次，返回可用于评论的入口', async () => {
    const { urls, bodies, result, error } = await runCommand('voteCreate', { options }, () => ok({ vote_id: 123 }))
    expect(error).toBeUndefined()
    expect(urls).toEqual(['https://api.bilibili.com/x/vote/create?csrf=fakecsrf0123456789abcdef01234567'])
    expect(JSON.parse(String(bodies[0]))).toEqual({ vote_info: {
      title: '选张头像', desc: '', type: 0, duration: 172800, vote_publisher: 10001,
      options: [{ opt_desc: '蓝' }, { opt_desc: '绿' }], choice_cnt: 1, only_fans_level: 0, release_scene: 'reply',
    } })
    expect(result).toEqual({ id: '123', url: voteUrl })
  })

  it('图片与选项按顺序配对，从绝对截止时刻算剩余时间', async () => {
    let uploads = 0
    const { urls, bodies, requests, error } = await runCommand('voteCreate', { options: {
      ...options, duration: undefined, endsAt: new Date(NOW + 900_000).toISOString(), image: [IMAGE_FILE, COVER_FILE],
    } }, (url) => url.includes('/upload_bfs') ? ok({ image_url: `image-${++uploads}` }) : ok({ vote_id: 123 }))
    expect(error).toBeUndefined()
    expect(uploads).toBe(2)
    expect(urls).toHaveLength(3)
    expect(requests[0]?.multipart?.[0]?.filename).toBe('pic.png')
    expect(requests[1]?.multipart?.[0]?.filename).toBe('cover.JPG')
    expect(JSON.parse(String(bodies[2])).vote_info).toMatchObject({
      type: 1, duration: 900, options: [{ opt_desc: '蓝', img_url: 'image-1' }, { opt_desc: '绿', img_url: 'image-2' }],
    })
  })

  it('截止时间已过或图片上传失败时不创建投票', async () => {
    const expired = await runCommand('voteCreate', { options: { ...options, endsAt: new Date(NOW - 1).toISOString() } }, () => ok({}))
    expect(expired.error).toMatchObject({ code: 'USAGE' })
    expect(expired.urls).toEqual([])
    const failed = await runCommand('voteCreate', { options: { ...options, image: [IMAGE_FILE, IMAGE_FILE] } }, () => ok({}))
    expect(failed.error).toMatchObject({ code: 'UPSTREAM' })
    expect(failed.urls).toHaveLength(1)
    expect(failed.urls[0]).toContain('/upload_bfs')
  })

  it.each([
    ['--duration', '48h', '--image', 'one.png'],
    ['--duration', '48h', '--ends-at', '2030-04-03T18:00:00+08:00'],
    ['--ends-at', '2030-04-03T18:00:00'],
    [],
  ])('CLI 校验图片数与互斥截止参数 %j', async (...flags) => {
    const r = await cli('bilibili', 'vote', 'create', '--title', '选张头像', '--option', '蓝', '--option', '绿', ...flags, '-q')
    expect(r.env.error.code).toBe('USAGE')
  })

  it('查询读取服务端票数和截止时间，未返回的零票按网页规则显示', async () => {
    const { urls, result, error } = await runCommand('voteGet', { args: { vote: '123' } }, () => ok({ vote_info: {
      vote_id: 123, title: '选张头像', end_time: 1795930905, join_num: 4,
      options: [{ opt_idx: 1, opt_desc: '蓝', img_url: 'image-1', cnt: 4 }, { opt_idx: 2, opt_desc: '绿' }],
    } }))
    expect(error).toBeUndefined()
    expect(urls).toEqual(['https://api.bilibili.com/x/vote/vote_info?vote_id=123'])
    expect(result).toEqual({ id: '123', url: voteUrl, title: '选张头像', description: null,
      ends_at: expect.any(String), participants: 4, options: [
        { id: '1', text: '蓝', image: 'image-1', votes: 4 }, { id: '2', text: '绿', image: null, votes: 0 },
      ],
    })
    expect(Date.parse(result.ends_at)).toBe(1795930905000)
  })

  it('保留评论全文与上期链接，末尾的投票入口随评论 ID 一同返回', async () => {
    const original = '请投票\n上一期｜https://www.bilibili.com/video/' + BVID + '/'
    const { result, bodies, error } = await runCommand('commentAdd', { args: { item: BVID, text: original }, options: { vote: '123' } }, () => ok({ rpid_str: '456' }))
    const text = original + '\n\n投票｜' + voteUrl
    expect(error).toBeUndefined()
    expect(new URLSearchParams(String(bodies[0])).get('message')).toBe(text)
    expect(result).toMatchObject({ id: '456', text })
  })
})

describe('bilibili 投稿投票弹幕', () => {
  const publish = { video: join(FIXTURES, 'vote.mp4'), title: '投票', tag: ['测试'], category: '17' }
  const poll = { voteQuestion: '选哪个？', voteOption: ['甲', '乙', '丙', '丁'], voteOffset: 12.345 }

  it.each([
    { voteOffset: 1 }, { voteQuestion: '问题' }, { ...poll, voteOption: [' 甲', '甲'] },
    { ...poll, voteQuestion: '长'.repeat(13) }, { ...poll, voteOption: ['a;b', '乙'] },
    { ...poll, voteOption: ['甲', '乙', '丙', '丁', '戊'] }, { ...poll, voteOffset: -1 },
  ])('无效配置在上传前返回 USAGE', async (options) => {
    const result = await runCommand('itemPublish', { options: { ...publish, ...options } }, () => ({}))
    expect(result.error).toMatchObject({ code: 'USAGE' })
    expect(result.urls).toEqual([])
  })

  it('两个选项且未指定时间时从零秒显示；普通投稿直接交稿', async () => {
    writeFileSync(publish.video, '0123456789')
    for (const withVote of [false, true]) {
      const upload = loadCase('bilibili', 'upos_upload').responses.slice()
      const options = withVote ? { ...publish, voteQuestion: '选哪个？', voteOption: ['甲', '乙'] } : publish
      const { urls, bodies, error } = await runCommand('itemPublish', { options }, (url) => {
        if (upload.length) return upload.shift()!.body
        return url.includes('/command/post') ? ok({ idStr: '12345' }) : ok({ bvid: BVID })
      })
      expect(error).toBeUndefined()
      const cards = urls.filter((url) => url.endsWith('/command/post'))
      expect(cards).toHaveLength(withVote ? 1 : 0)
      if (withVote) {
        const form = new URLSearchParams(String(bodies[urls.indexOf(cards[0]!)]))
        expect(form.get('progress')).toBe('0')
        expect(JSON.parse(form.get('data')!)).not.toHaveProperty('optionC')
      }
    }
  })

  it('投稿同时带话题和弹幕投票时，预配置投票后保留稿件话题', async () => {
    writeFileSync(publish.video, '0123456789')
    const upload = loadCase('bilibili', 'upos_upload').responses.slice()
    const options = { ...publish, ...poll, topic: ['1255303'], topicName: 'AI IN ALL！' }
    const { urls, bodies, error } = await runCommand('itemPublish', { options }, (url) => {
      if (upload.length) return upload.shift()!.body
      return url.includes('/command/post') ? ok({ idStr: '12345' }) : ok({ bvid: BVID })
    })
    expect(error).toBeUndefined()
    expect(urls.at(-2)).toContain('/command/post')
    expect(urls.at(-1)).toContain('/add')
    expect(JSON.parse(String(bodies.at(-1)))).toMatchObject({ topic_id: 1255303, topic_name: 'AI IN ALL！' })
  })

  it.each([true, false])('按上传 CID 预配置投票，成功才提交稿件（成功=%s）', async (success) => {
    writeFileSync(publish.video, '0123456789')
    const upload = loadCase('bilibili', 'upos_upload').responses.slice()
    const { urls, bodies, result, error } = await runCommand('itemPublish', { options: { ...publish, ...poll } }, (url) => {
      if (upload.length) return upload.shift()!.body
      if (url.includes('/command/post')) return success ? ok({ idStr: '12345' }) : { code: -400, message: '投票配置失败' }
      return ok({ bvid: BVID, aid: 80433022 })
    })
    const index = urls.indexOf('https://api.bilibili.com/x/v2/dm/command/post')
    expect(index).toBe(loadCase('bilibili', 'upos_upload').responses.length)
    const form = new URLSearchParams(String(bodies[index]))
    expect(Object.fromEntries(form)).toEqual({
      type: '9', plat: '10', cid: '999', progress: '12345', csrf: CSRF, data: expect.any(String),
    })
    expect(JSON.parse(form.get('data')!)).toEqual({
      duration: 7000, posX_2: 97, posY_2: 85, question: '选哪个？', optionA: '甲', optionB: '乙',
      optionC: '丙', optionD: '丁', pub_dynamic: false, has_self_def: '0',
    })
    if (success) {
      expect(error).toBeUndefined()
      expect(result.id).toBe(BVID)
      expect(urls[index + 1]).toContain('/add')
    } else {
      expect(error).toBeDefined()
      expect(urls).toHaveLength(index + 1)
    }
  })
})
