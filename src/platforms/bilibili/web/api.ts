import { CatbusError } from '../../../core/errors.js'
import { type MultipartPart } from '../../../core/http.js'
import { compactJson, jsonDumps, type Pairs, quote } from '../../../core/py.js'
import * as rand from '../../../core/rand.js'
import { type Bili, check } from './client.js'
import { API, headers, LIVE_API, MEMBER, ORIGIN, PASSPORT, PROFILE } from './profile.js'
import { bv2av, dumps, qvId, randomHex } from './sign.js'

/**
 * 上游 apis/*.py 的请求构造，一个函数对应一个上游方法，字段与顺序照抄（对拍测试逐字节比较）。
 * 返回平台原始 JSON 的 data（`call`）或整个 JSON（`raw`）。
 */

const MAIN = ORIGIN.main
const VIDEO_SPMID = '333.788.0.0'
const STATISTICS = '{"appId":100,"platform":5}'
const STATISTICS_DM = '{"appId":100,"platform":5,"abtest":"","version":""}'

/** 设置 web_location：已有同名参数时原位替换，否则追加（上游 with_web_location）。 */
function withLocation(params: Pairs, value: string): Pairs {
  const i = params.findIndex(([k]) => k === 'web_location')
  if (i >= 0) params[i] = ['web_location', value]
  else params.push(['web_location', value])
  return params
}

// ================================================================ 主站（BiliApi）

export function nav(b: Bili) {
  return b.json({ url: `${API}/x/web-interface/nav`, headers: headers('GET', { accept: '*/*' }).get() })
}

export async function searchType(b: Bili, keyword: string, order = 'totalrank', page = 1, searchType = 'video') {
  const h = headers('GET', { origin: ORIGIN.search }).referer(`https://search.bilibili.com/all?keyword=${quote(keyword)}`)
  const params: Pairs = [
    ['__refresh__', 'true'],
    ['_extra', ''],
    ['ad_resource', '5654'],
    ['category_id', ''],
    ['context', ''],
    ['dynamic_offset', (page - 1) * 24],
    ['from_source', ''],
    ['from_spmid', '333.337'],
    ['gaia_vtoken', ''],
    ['highlight', 1],
    ['keyword', keyword],
    ['order', order],
    ['page', page],
    ['page_size', 42],
    ['platform', 'pc'],
    ['qv_id', qvId()],
    ['search_type', searchType],
    ['single_column', 0],
    ['source_tag', 3],
  ]
  return b.get(`${API}/x/web-interface/wbi/search/type`, { headers: h.get(), query: await b.wbi(withLocation(params, '1430654')) })
}

export async function videoInfo(b: Bili, bvid: string) {
  const h = headers('GET').referer(`${MAIN}/video/${bvid}`)
  return b.get(`${API}/x/web-interface/wbi/view`, { headers: h.get(), query: await b.wbi([['bvid', bvid]]) })
}

/** 稿件完整信息，含相关推荐 `Related`（上游 get_video_detail）。 */
export async function videoDetail(b: Bili, bvid: string, page = 1) {
  const h = headers('GET').referer(`${MAIN}/video/${bvid}`)
  const params = withLocation(
    [
      ['aid', bv2av(bvid)],
      ['p', page],
      ['isGaiaAvoided', 'false'],
      ['platform', 'web'],
    ],
    '1315873',
  )
  return b.get(`${API}/x/web-interface/wbi/view/detail`, { headers: h.get(), query: await b.wbi(params) })
}

export async function playerInfo(b: Bili, aid: string | number, cid: string | number) {
  const h = headers('GET').referer(`${MAIN}/`)
  const params = withLocation(
    [
      ['aid', aid],
      ['cid', cid],
      ['isGaiaAvoided', 'false'],
    ],
    '1315873',
  )
  return b.get(`${API}/x/player/wbi/v2`, { headers: h.get(), query: await b.wbiDm(params) })
}

export async function playUrl(b: Bili, bvid: string, cid: string | number, qn = 80, fnval = 4048) {
  const h = headers('GET').referer(`${MAIN}/video/${bvid}`)
  const params: Pairs = [
    ['avid', bv2av(bvid)],
    ['bvid', bvid],
    ['cid', cid],
    ['qn', qn],
    ['fnver', 0],
    ['fnval', fnval],
    ['fourk', 1],
    ['gaia_source', ''],
    ['from_client', 'BROWSER'],
    ['is_main_page', 'true'],
    ['need_fragment', 'false'],
    ['isGaiaAvoided', 'false'],
    ['session', randomHex(32)],
  ]
  return b.get(`${API}/x/player/wbi/playurl`, { headers: h.get(), query: await b.wbi(withLocation(params, '1315873')) })
}

export async function danmakuSeg(b: Bili, aid: string | number, cid: string | number, segment = 1): Promise<Uint8Array> {
  const h = headers('GET', { accept: '*/*' }).referer(`${MAIN}/`)
  const params = withLocation(
    [
      ['type', 1],
      ['oid', cid],
      ['pid', aid],
      ['segment_index', segment],
      ['pull_mode', 1],
      // 注意：不要传 ps/pe。实测带上 ps=0&pe=120000 时，B 站 seg.so 对
      // segment_index > 1（即 6 分钟之后）的长视频段返回 404（上游 bug）；
      // 去掉 ps/pe 后全部段都能取到，覆盖整段视频时长（每 6 分钟一段）。
    ],
    '1315873',
  )
  return b.bytes({ url: `${API}/x/v2/dm/wbi/web/seg.so`, headers: h.get(), query: await b.wbi(params) })
}

/**
 * 评论区：type 1 视频（oid 为 aid）、12 专栏（cv 号）、17 动态（动态 ID）；mode 3 热门、2 时间。
 * offset 是翻页游标：首页传空串，下一页传上一页响应的 cursor.pagination_reply.next_offset。
 * 旧的页码参数 next 服务端已经不认（cursor.next 恒为 0），只靠它翻页会一直拿到首页。上游 get_replies。
 */
export async function replies(b: Bili, oid: string | number, type = 1, offset = '', mode = 3) {
  const h = headers('GET').referer(`${MAIN}/`)
  const params: Pairs = [
    ['oid', oid],
    ['type', type],
    ['mode', mode],
    ['pagination_str', jsonDumps({ offset }, { separators: [',', ':'] })],
    ['plat', 1],
    ['seek_rpid', ''],
  ]
  return b.get(`${API}/x/v2/reply/wbi/main`, { headers: h.get(), query: await b.wbi(withLocation(params, '1315875')) })
}

/**
 * 非上游：视频、专栏、图文动态根评论的楼中楼（上游 get_replies 只读主评论）。
 * 按只读验证补充 /x/v2/reply/reply：type 1 用 aid、12 用 cv 号的数字、11 用相簿 ID。
 * 固定每页 10 条，--limit 截断与续读由 core 处理，避免改变页大小导致漏读。
 */
export function replyReplies(b: Bili, itemId: string, oid: string, root: string, page = 1, type: 1 | 11 | 12 = 1) {
  const referer = type === 12 ? `${MAIN}/read/${itemId}` : type === 11 ? `${MAIN}/opus/${itemId}` : `${MAIN}/video/${itemId}/`
  const h = headers('GET').referer(referer)
  return b.get(`${API}/x/v2/reply/reply`, {
    headers: h.get(),
    query: [
      ['type', type],
      ['oid', oid],
      ['root', root],
      ['pn', page],
      ['ps', 10],
    ],
  })
}

/** 非上游：按只读验证补充动态详情，用 basic.comment_type / comment_id_str 解析图文动态的相簿评论区。 */
export function dynamicDetail(b: Bili, id: string) {
  return b.get(`${API}/x/polymer/web-dynamic/v1/detail`, {
    headers: headers('GET').referer(`${MAIN}/opus/${id}`).get(),
    query: [['id', id], ['features', 'itemOpusStyle']],
  })
}

export async function userInfo(b: Bili, mid: string) {
  const h = headers('GET', { origin: ORIGIN.space }).referer(`https://space.bilibili.com/${mid}`)
  const params = withLocation(
    [
      ['mid', mid],
      ['token', ''],
      ['platform', 'web'],
    ],
    '1550101',
  )
  return b.get(`${API}/x/space/wbi/acc/info`, { headers: h.get(), query: await b.wbiDm(params) })
}

export async function userVideos(b: Bili, mid: string, page = 1, pageSize = 42, order = 'pubdate', keyword = '') {
  const h = headers('GET', { origin: ORIGIN.space }).referer(`https://space.bilibili.com/${mid}/video`)
  const params = withLocation(
    [
      ['pn', page],
      ['ps', pageSize],
      ['tid', 0],
      ['special_type', ''],
      ['order', order],
      ['mid', mid],
      ['index', 0],
      ['keyword', keyword],
      ['order_avoided', 'true'],
      ['platform', 'web'],
    ],
    '333.1387',
  )
  return b.get(`${API}/x/space/wbi/arc/search`, { headers: h.get(), query: await b.wbiDm(params) })
}

export async function rcmdFeed(b: Bili, freshIdx = 1, ps = 12, lastShowlist = '') {
  const h = headers('GET').referer(`${MAIN}/`)
  const params: Pairs = [
    ['web_location', '1430650'],
    ['y_num', 4],
    ['fresh_type', 4],
    ['feed_version', 'V8'],
    ['fresh_idx_1h', freshIdx],
    ['fetch_row', 4],
    ['fresh_idx', freshIdx],
    ['brush', freshIdx],
    ['device', 'win'],
    ['homepage_ver', 1],
    ['ps', ps],
    ['last_y_num', 5],
    ['screen', PROFILE.browserResolution],
    ['seo_info', ''],
    ['tt_exp', ''],
    ['last_showlist', lastShowlist],
    ['uniq_id', String(rand.randint(10 ** 12, 10 ** 13 - 1))],
  ]
  return b.get(`${API}/x/web-interface/wbi/index/top/feed/rcmd`, { headers: h.get(), query: await b.wbi(params) })
}

export async function popular(b: Bili, page = 1, pageSize = 20) {
  const h = headers('GET').referer(`${MAIN}/v/popular/all/`)
  const params = withLocation(
    [
      ['ps', pageSize],
      ['pn', page],
    ],
    '333.934',
  )
  return b.get(`${API}/x/web-interface/popular`, { headers: h.get(), query: await b.wbi(params) })
}

/**
 * 非上游：热搜榜（`keyword hot`）。上游没有这个接口，按网页端顶栏搜索框的请求补的
 * （bili-header 的 `wbi/search/square`，`platform=web`，web_location 取首页的 spm_prefix），没有对拍。
 * limit 最大 50，再大接口报错。
 */
export async function searchSquare(b: Bili, limit = 50) {
  const h = headers('GET').referer(`${MAIN}/`)
  const params = withLocation(
    [
      ['limit', limit],
      ['platform', 'web'],
    ],
    '333.1007',
  )
  return b.get(`${API}/x/web-interface/wbi/search/square`, { headers: h.get(), query: await b.wbi(params) })
}

/**
 * 关注的人的视频动态流（非上游：上游没有动态流接口，请求按网页端动态页 t.bilibili.com 补的，没有对拍）。
 * `type=video` 只取视频投稿；`offset` 是上一页返回的 `data.offset`，首页不带。
 */
export function followingFeed(b: Bili, offset = '') {
  const h = headers('GET', { origin: ORIGIN.dynamic }).referer(`${ORIGIN.dynamic}/`)
  const query: Pairs = [
    ['type', 'video'],
    ['timezone_offset', -480],
    ['features', 'itemOpusStyle'],
  ]
  if (offset) query.push(['offset', offset])
  return b.get(`${API}/x/polymer/web-dynamic/v1/feed/all`, { headers: h.get(), query })
}

// ================================================================ 个人资料（非上游）

/*
 * 上游没有改资料的接口，请求按网页端个人中心 account.bilibili.com 补的（资料页 /account/setting、头像页 /account/face/upload），没有对拍。
 * 三个写接口返回整个 JSON、不检查业务码：错误码要由 commands 换成可读的说明，昵称重复还放在 data.code 里。
 */

const SETTING_PAGE = `${ORIGIN.account}/account/setting`

/** 当前账号的资料：uname、sign、sex、birthday、nick_free（还能免费改一次昵称）。 */
export function memberAccount(b: Bili) {
  const h = headers('GET', { origin: ORIGIN.account }).referer(SETTING_PAGE)
  return b.get(`${API}/x/member/web/account`, { headers: h.get() })
}

/** 改昵称前的资格：allow 为 false 时不能改，uname_message 是原因（例如冷却期、要绑手机）。 */
export function unameUpdateMessage(b: Bili) {
  const h = headers('GET', { origin: ORIGIN.account }).referer(SETTING_PAGE)
  return b.get(`${API}/x/member/uname/update/message`, { headers: h.get() })
}

/** 资料页的整表提交：昵称、签名、性别、生日一起发，网页端每次都带全。改昵称要扣硬币（nick_free 时免费一次）。 */
export function updateMember(b: Bili, v: { uname: string; usersign: string; sex: string; birthday: string }) {
  const h = headers('FORM', { origin: ORIGIN.account }).referer(SETTING_PAGE)
  const form: Pairs = [
    ['uname', v.uname],
    ['usersign', v.usersign],
    ['sex', v.sex],
    ['birthday', v.birthday],
    ['source', 'profile_web'],
    ['csrf', b.csrf],
  ]
  return b.json({ method: 'POST', url: `${API}/x/member/web/update`, headers: h.get(), form })
}

/** 只改签名，提交后要审核。 */
export function updateSign(b: Bili, sign: string) {
  const h = headers('FORM', { origin: ORIGIN.account }).referer(SETTING_PAGE)
  const form: Pairs = [
    ['user_sign', sign],
    ['csrf', b.csrf],
  ]
  return b.json({ method: 'POST', url: `${API}/x/member/web/sign/update`, headers: h.get(), form })
}

/** 换头像：图片直接 multipart 上传，不用先传 bfs。 */
export function updateFace(b: Bili, data: Uint8Array, filename: string, contentType: string) {
  const h = headers('GET', { origin: ORIGIN.account }).referer(`${ORIGIN.account}/account/face/upload`)
  const multipart: MultipartPart[] = [
    { name: 'dopost', data: 'save' },
    { name: 'DisplayRank', data: '10000' },
    { name: 'face', filename, data, contentType },
  ]
  return b.json({ method: 'POST', url: `${API}/x/member/web/face/update`, headers: h.get(), query: [['csrf', b.csrf]], multipart, timeout: 120 })
}

// ================================================================ 互动（BiliInteractApi）

function playerFields(paused = false, played = 0): Pairs {
  return [
    ['eab_x', paused ? 2 : 1],
    ['ramval', played],
    ['source', 'web_normal'],
    ['ga', 1],
  ]
}

export function like(b: Bili, bvid: string, on = true) {
  const h = headers('FORM').referer(`${MAIN}/video/${bvid}`)
  const form: Pairs = [
    ['aid', bv2av(bvid)],
    ['like', on ? 1 : 2],
    ['from_spmid', ''],
    ['spmid', VIDEO_SPMID],
    ['statistics', STATISTICS],
    ...playerFields(),
    ['csrf', b.csrf],
  ]
  return b.post(`${API}/x/web-interface/archive/like`, { headers: h.get(), form })
}

export function addCoin(b: Bili, bvid: string, num = 1, alsoLike = false) {
  const h = headers('FORM').referer(`${MAIN}/video/${bvid}`)
  const form: Pairs = [
    ['aid', bv2av(bvid)],
    ['multiply', num],
    ['select_like', alsoLike ? 1 : 0],
    ['cross_domain', 'true'],
    ['from_spmid', ''],
    ['spmid', VIDEO_SPMID],
    ['statistics', STATISTICS],
    ...playerFields(),
    ['csrf', b.csrf],
  ]
  return b.post(`${API}/x/web-interface/coin/add`, { headers: h.get(), form })
}

/** 我创建的收藏夹（上游 get_fav_folders），data.list[].id 即收藏时用的 media_id。 */
export function favFolders(b: Bili, mid?: string) {
  const h = headers('GET').referer(`${MAIN}/`)
  const query: Pairs = [
    ['up_mid', mid ?? b.mid],
    ['web_location', '333.999'],
  ]
  return b.get(`${API}/x/v3/fav/folder/created/list-all`, { headers: h.get(), query })
}

/**
 * 非上游：同一个接口多带 `type=2&rid=<aid>`（网页端收藏弹窗的请求），每项多一个 fav_state（这个稿件在不在该收藏夹里）。
 * 只给 `item uncollect` 不带 --folder 时找「收着它的收藏夹」用，没有对拍。
 */
export function favFoldersOf(b: Bili, aid: string) {
  const h = headers('GET').referer(`${MAIN}/`)
  const query: Pairs = [
    ['up_mid', b.mid],
    ['type', 2],
    ['rid', aid],
    ['web_location', '333.999'],
  ]
  return b.get(`${API}/x/v3/fav/folder/created/list-all`, { headers: h.get(), query })
}

/**
 * 非上游：收藏夹内容（`folder items`）。上游没有这个接口，按网页端收藏夹页的请求补的，没有对拍。
 * media_id 是收藏夹 ID（folder list 的 id）。
 */
export function favResources(b: Bili, mediaId: string, page = 1, pageSize = 20) {
  const h = headers('GET').referer('https://space.bilibili.com/')
  const query: Pairs = [
    ['media_id', mediaId],
    ['pn', page],
    ['ps', pageSize],
    ['keyword', ''],
    ['order', 'mtime'],
    ['type', 0],
    ['tid', 0],
    ['platform', 'web'],
    ['web_location', '333.1387'],
  ]
  return b.get(`${API}/x/v3/fav/resource/list`, { headers: h.get(), query })
}

export async function favour(b: Bili, aid: string, addMediaIds = '', delMediaIds = '') {
  if (!addMediaIds && !delMediaIds) {
    const folders = (await favFolders(b))?.list ?? []
    if (!folders.length) throw new CatbusError('UPSTREAM', '没有可用的收藏夹', { hint: '先在网页端建一个收藏夹，或者用 --folder 指定' })
    addMediaIds = String(folders[0].id)
  }
  const h = headers('FORM').referer(`${MAIN}/`)
  const form: Pairs = [
    ['rid', aid],
    ['type', 2],
  ]
  if (addMediaIds) form.push(['add_media_ids', addMediaIds])
  if (delMediaIds) form.push(['del_media_ids', delMediaIds])
  form.push(['platform', 'web'], ['from_spmid', ''], ['spmid', VIDEO_SPMID], ['statistics', STATISTICS], ['csrf', b.csrf])
  return b.post(`${API}/x/v3/fav/resource/deal`, { headers: h.get(), form })
}

export function triple(b: Bili, bvid: string) {
  const h = headers('FORM').referer(`${MAIN}/video/${bvid}`)
  const form: Pairs = [
    ['aid', bv2av(bvid)],
    ['from_spmid', ''],
    ['spmid', VIDEO_SPMID],
    ['statistics', STATISTICS],
    ...playerFields(),
    ['csrf', b.csrf],
  ]
  return b.post(`${API}/x/web-interface/archive/like/triple`, { headers: h.get(), form })
}

/** 发评论；回复楼中楼时 root 为根评论、parent 为被回复的那条，parent 缺省同 root。 */
export async function addReply(b: Bili, oid: string, message: string, type = 1, root: string | number = '', parent: string | number = '') {
  const h = headers('FORM').referer(`${MAIN}/`)
  const query = await b.wbiDm([])
  const form: Pairs = [
    ['plat', 1],
    ['oid', oid],
    ['type', type],
    ['message', message],
    ['at_name_to_mid', '{}'],
  ]
  if (root) form.push(['root', root], ['parent', parent || root])
  form.push(['gaia_source', 'main_web'], ['csrf', b.csrf], ['statistics', STATISTICS])
  return b.post(`${API}/x/v2/reply/add`, { headers: h.get(), query, form })
}

/** 非上游：投票网页在评论场景使用 x/vote 和 release_scene=reply。 */
export async function createVote(b: Bili, info: {
  title: string; desc: string; type: number; duration: number; vote_publisher: number
  options: { opt_desc: string; img_url?: string }[]
}) {
  const h = headers('POST', { origin: ORIGIN.dynamic }).referer(`${ORIGIN.dynamic}/`)
  // 创建没有幂等键；网关错误可能发生在服务端已创建之后。
  const body = await b.json({
    method: 'POST', url: `${API}/x/vote/create`,
    headers: h.get(),
    query: [['csrf', b.csrf]],
    json: { vote_info: { ...info, choice_cnt: 1, only_fans_level: 0, release_scene: 'reply' } },
  }, 0)
  check(b.ctx, body)
  return body.data
}

export function voteInfo(b: Bili, id: string) {
  const h = headers('GET', { origin: ORIGIN.dynamic }).referer(`${ORIGIN.dynamic}/`)
  return b.get(`${API}/x/vote/vote_info`, { headers: h.get(), query: [['vote_id', id]] })
}

export function deleteReply(b: Bili, oid: string, rpid: string, type = 1) {
  const h = headers('FORM').referer(`${MAIN}/`)
  const form: Pairs = [
    ['oid', oid],
    ['type', type],
    ['rpid', rpid],
    ['csrf', b.csrf],
  ]
  return b.post(`${API}/x/v2/reply/del`, { headers: h.get(), form })
}

/** 我的合集列表（创作中心「合集管理」，按修改时间倒序）。 */
export function seasons(b: Bili, pn: number, ps: number) {
  const h = headers('GET', { origin: ORIGIN.member, sameOrigin: true }).referer(UPLOAD_PAGE)
  return b.get(`${MEMBER}/x2/creative/web/seasons`, {
    headers: h.get(),
    query: [
      ['pn', pn],
      ['ps', ps],
      ['order', 'mtime'],
      ['sort', 'desc'],
    ],
  })
}

/** 合集小节里的视频（`season/section`），排序要用。 */
export function seasonSection(b: Bili, seasonId: number) {
  const h = headers('GET', { origin: ORIGIN.member, sameOrigin: true }).referer(UPLOAD_PAGE)
  return b.get(`${MEMBER}/x2/creative/web/season/section`, { headers: h.get(), query: [['id', seasonId]] })
}

/** 重排小节顺序（`season/section/edit`）：sorts 里给出 id 与 sort（1 开始）。 */
export function editSectionSorts(
  b: Bili,
  section: { id: number; seasonId: number; title: string; type?: number },
  sorts: { id: number; sort: number }[],
) {
  const h = headers('POST', { origin: ORIGIN.member, sameOrigin: true }).referer(UPLOAD_PAGE)
  return b.post(`${MEMBER}/x2/creative/web/season/section/edit`, {
    headers: h.get(),
    query: [['csrf', b.csrf]],
    json: { section: { type: 1, ...section }, sorts },
  })
}

/** 把稿件加进合集的小节（`season/section/episodes/add`）。 */
export function addSeasonEpisodes(b: Bili, sectionId: number, episodes: { aid: number; cid: number; title: string }[]) {
  const h = headers('POST', { origin: ORIGIN.member, sameOrigin: true }).referer(UPLOAD_PAGE)
  return b.post(`${MEMBER}/x2/creative/web/season/section/episodes/add`, {
    headers: h.get(),
    query: [['csrf', b.csrf]],
    json: { sectionId, episodes: episodes.map((e) => ({ aid: e.aid, cid: e.cid, title: e.title, charging_pay: 0 })) },
  })
}

/** 稿件分 P 的 cid（加合集要用；只读，自己或别人已发布的稿件都能查）。 */
export function archiveVideos(b: Bili, aid: number) {
  const h = headers('GET', { origin: ORIGIN.member, sameOrigin: true }).referer(UPLOAD_PAGE)
  return b.get(`${MEMBER}/x/web/archive/videos`, { headers: h.get(), query: [['aid', aid]] })
}

/** 置顶 / 取消置顶一级评论（`x/v2/reply/top`）。只能在自己管理的评论区里操作，且只能置顶一级评论。 */
export function pinReply(b: Bili, oid: string, rpid: string, on: boolean, type = 1) {
  const h = headers('FORM').referer(`${MAIN}/`)
  const form: Pairs = [
    ['type', type],
    ['oid', oid],
    ['rpid', rpid],
    ['action', on ? 1 : 0],
    ['csrf', b.csrf],
  ]
  return b.post(`${API}/x/v2/reply/top`, { headers: h.get(), form })
}

/** 弹幕的 rnd：会话内自增序号（上游 itertools.count(1)），每条命令从 1 开始。 */
let dmSeq = 0

export interface DanmakuStyle {
  /** 十进制颜色，默认白色。 */
  color?: number
  fontsize?: number
  /** 1 滚动、4 底部、5 顶部。 */
  mode?: number
}

export async function sendVideoDanmaku(b: Bili, aid: string, cid: string | number, message: string, progress = 0, style: DanmakuStyle = {}) {
  const h = headers('FORM').referer(`${MAIN}/`)
  const query = await b.wbiDm([
    ['web_location', '1315873'],
    ['csrf', b.csrf],
  ])
  const form: Pairs = [
    ['color', style.color ?? 16777215],
    ['fontsize', style.fontsize ?? 25],
    ['pool', 0],
    ['mode', style.mode ?? 1],
    ['type', 1],
    ['oid', cid],
    ['msg', message],
    ['aid', aid],
    ['progress', progress],
    ['rnd', ++dmSeq],
    ['plat', 1],
    ['checkbox_type', 0],
    ['colorful', ''],
    ['gaiasource', 'main_web'],
    ['polaris_app_id', 100],
    ['polaris_platform', 5],
    ['spmid', VIDEO_SPMID],
    ['from_spmid', VIDEO_SPMID],
    ['statistics', STATISTICS_DM],
    ['csrf', b.csrf],
  ]
  return b.post(`${API}/x/v2/dm/post`, { headers: h.get(), query, form })
}

// ================================================================ 创作（BiliCreatorApi）

const UPLOAD_PAGE = 'https://member.bilibili.com/platform/upload/video/frame'

export function archivePre(b: Bili) {
  const h = headers('GET', { origin: ORIGIN.member, sameOrigin: true }).referer(UPLOAD_PAGE)
  return b.get(`${MEMBER}/x/vupre/web/archive/pre`, {
    headers: h.get(),
    query: [
      ['lang', 'cn'],
      ['t', rand.now()],
    ],
  })
}

export function myArchives(b: Bili, page = 1, pageSize = 20, status = 'is_pubing,pubed,not_pubed') {
  const h = headers('GET', { origin: ORIGIN.member, sameOrigin: true })
  return b.get(`${MEMBER}/x/web/archives`, {
    headers: h.get(),
    query: [
      ['status', status],
      ['pn', page],
      ['ps', pageSize],
      ['coop', 1],
      ['interactive', 1],
    ],
  })
}

export function uploadCover(b: Bili, data: Uint8Array, suffix: string) {
  const h = headers('FORM', { origin: ORIGIN.member, sameOrigin: true })
  const form: Pairs = [
    ['cover', `data:image/${suffix};base64,${Buffer.from(data).toString('base64')}`],
    ['csrf', b.csrf],
  ]
  return b.post(`${MEMBER}/x/vu/web/cover/up`, { headers: h.get(), form })
}

export interface PublishVote {
  question: string
  choices: string[]
  progress: number
}

/** 投稿编辑器 preConfig 使用上传得到的 CID，尚无稿件 AID。 */
export function preconfigureVote(b: Bili, cid: unknown, vote: PublishVote) {
  if (!/^[1-9]\d*$/.test(String(cid))) throw new CatbusError('UPSTREAM', '上传响应缺少有效 CID，无法配置投票弹幕')
  const [optionA, optionB, optionC, optionD] = vote.choices
  const data = {
    question: vote.question, optionA, optionB, optionC, optionD,
    duration: 7000, posX_2: 97, posY_2: 85, pub_dynamic: false, has_self_def: '0',
  }
  return b.post(`${API}/x/v2/dm/command/post`, {
    headers: headers('FORM').get(),
    form: [['type', 9], ['cid', String(cid)], ['progress', vote.progress], ['plat', 10], ['data', JSON.stringify(data)], ['csrf', b.csrf]],
  })
}

export interface ArchiveInput {
  /** 每项一个分 P。 */
  videos: { filename: string; title?: string; desc?: string; biz_id?: unknown }[]
  title: string
  tid: number
  tag: string
  /** 播放页封面（16:9）。 */
  cover?: string
  /** 稿件列表页封面（4:3），B 站双封面里的另一张；不传则沿用平台原有那张。 */
  cover43?: string
  desc?: string
  /** 1 自制、2 转载。 */
  copyright?: number
  /** 转载来源，copyright 为 2 时必填。 */
  source?: string
  private?: boolean
  /** 0 公开、1 仅自己可见；编辑时用原稿的值，避免把私密稿改公开。 */
  onlySelf?: number
  /** 正式话题 ID 与名称（须同时指定）。 */
  topicId?: number
  topicName?: string
  /** 同步到动态的文案。 */
  dynamic?: string
  /** 定时发布的时间戳（unix 秒）；B 站要求 2 小时后、15 天内。 */
  dtime?: number
  /** 1 禁止转载。 */
  noReprint?: number
}

/**
 * 编辑页的稿件数据（创作中心「编辑稿件」页首屏）：`archive` 带 title / tid / tag / desc / cover / cover43，
 * `videos` 带每个分 P 的 filename 与 cid —— `x/vu/web/edit` 要求 filename 来自上传记录，只改资料也绕不开它。
 */
export function archiveView(b: Bili, aid: number) {
  const h = headers('GET', { origin: ORIGIN.member, sameOrigin: true }).referer(UPLOAD_PAGE)
  return b.get(`${MEMBER}/x/vupre/web/archive/view`, { headers: h.get(), query: [['topic_grey', 1], ['aid', aid]] })
}

/** 编辑已投稿件（含更换视频）。videos 里的 cid 是上传返回的 biz_id。 */
export function editArchive(b: Bili, a: ArchiveInput & { aid: number }) {
  const h = headers('POST', { origin: ORIGIN.member, sameOrigin: true }).referer(UPLOAD_PAGE)
  const body = {
    aid: a.aid,
    copyright: a.copyright ?? 1,
    source: a.source ?? '',
    cover: a.cover ?? '',
    ...(a.cover43 ? { cover43: a.cover43 } : {}),
    title: a.title,
    tid: a.tid,
    tag: a.tag,
    desc: a.desc ?? '',
    desc_format_id: 0,
    dynamic: a.dynamic ?? '',
    recreate: -1,
    interactive: 0,
    act_reserve_create: 0,
    no_reprint: a.noReprint ?? 1,
    subtitle: { open: 0, lan: '' },
    ...(a.dtime !== undefined ? { dtime: a.dtime } : {}),
    videos: a.videos.map((v) => ({ filename: v.filename, title: v.title || a.title, desc: v.desc ?? '', cid: v.biz_id ?? null })),
    is_only_self: a.onlySelf ?? 0,
    web_os: 1,
    csrf: b.csrf,
  }
  return b.post(`${MEMBER}/x/vu/web/edit`, {
    headers: h.get(),
    query: [
      ['t', rand.now()],
      ['csrf', b.csrf],
    ],
    json: body,
  })
}

export function submitArchive(b: Bili, a: ArchiveInput) {
  const h = headers('POST', { origin: ORIGIN.member, sameOrigin: true }).referer(UPLOAD_PAGE)
  const body = {
    copyright: a.copyright ?? 1,
    source: a.source ?? '',
    cover: a.cover ?? '',
    ...(a.cover43 ? { cover43: a.cover43 } : {}),
    title: a.title,
    tid: a.tid,
    tag: a.tag,
    desc: a.desc ?? '',
    desc_format_id: 0,
    dynamic: a.dynamic ?? '',
    recreate: -1,
    interactive: 0,
    no_reprint: a.noReprint ?? 1,
    subtitle: { open: 0, lan: '' },
    ...(a.dtime !== undefined ? { dtime: a.dtime } : {}),
    videos: a.videos.map((v) => ({ filename: v.filename, title: v.title || a.title, desc: v.desc ?? '', cid: v.biz_id ?? null })),
    human_type2: 0,
    topic_id: a.topicId ?? 0,
    mission_id: 0,
    topic_name: a.topicName ?? '',
    topic_from: '',
    act_reserve_create: 0,
    is_only_self: a.private === false ? 0 : 1,
    web_os: 2,
    csrf: b.csrf,
  }
  return b.post(`${MEMBER}/x/vu/web/add/v3`, {
    headers: h.get(),
    query: [
      ['web_location', '333.1024'],
      ['t', rand.now()],
      ['csrf', b.csrf],
    ],
    json: body,
  })
}

/** 撤稿。平台要求先过极验，不带验证结果固定返回 340022（上游 delete_archive）。 */
export function deleteArchive(b: Bili, aid: string, gt?: { validate: string; seccode?: string; challenge?: string }) {
  const h = headers('FORM', { origin: ORIGIN.member, sameOrigin: true }).referer('https://member.bilibili.com/platform/upload-manager/article')
  const form: Pairs = [
    ['aid', aid],
    ['csrf', b.csrf],
  ]
  if (gt?.validate) form.push(['validate', gt.validate], ['seccode', gt.seccode || `${gt.validate}|jordan`], ['challenge', gt.challenge ?? ''])
  return b.post(`${MEMBER}/x/web/archive/delete`, { headers: h.get(), form })
}

export function uploadDynamicImage(b: Bili, data: Uint8Array, filename: string, contentType: string) {
  const h = headers('GET', { origin: ORIGIN.dynamic })
  const multipart: MultipartPart[] = [
    { name: 'file_up', filename, data, contentType },
    { name: 'biz', data: 'new_dyn' },
    { name: 'category', data: 'daily' },
    { name: 'csrf', data: b.csrf },
  ]
  return b.post(`${API}/x/dynamic/feed/draw/upload_bfs`, { headers: h.get(), multipart, timeout: 120 })
}

export interface DynPic {
  img_src: string
  img_width: number
  img_height: number
  img_size: number
}

export function createDynamic(b: Bili, text: string, pics: DynPic[]) {
  const h = headers('POST', { origin: ORIGIN.dynamic })
  const dynReq: Record<string, unknown> = {
    content: { contents: [{ raw_text: text, type: 1, biz_id: '' }] },
    scene: pics.length ? 2 : 1,
    attach_card: null,
    upload_id: `${b.mid}_${rand.nowSeconds()}_${rand.randint(1000, 9999)}`,
    meta: { app_meta: { from: 'create.dynamic.web', mobi_app: 'web' } },
  }
  if (pics.length) dynReq.pics = pics
  return b.post(`${API}/x/dynamic/feed/create/dyn`, {
    headers: h.get(),
    query: [
      ['platform', 'web'],
      ['csrf', b.csrf],
    ],
    json: { dyn_req: dynReq },
  })
}

export function removeDynamic(b: Bili, id: string) {
  const h = headers('POST', { origin: ORIGIN.dynamic })
  return b.post(`${API}/x/dynamic/feed/operate/remove`, { headers: h.get(), query: [['csrf', b.csrf]], json: { dyn_id_str: id } })
}

export interface ArticleInput {
  title: string
  /** HTML 正文。 */
  content: string
  /** 专栏分区 ID，默认 0。 */
  category?: number
  /** 逗号分隔。 */
  tags?: string
  summary?: string
}

/** 上游 save_article_draft / submit_article 的表单：banner_url（封面）固定为空串，上游没有专栏封面。 */
function articleForm(b: Bili, a: ArticleInput): Pairs {
  return [
    ['title', a.title],
    ['content', a.content],
    ['summary', a.summary ?? ''],
    ['banner_url', ''],
    ['category', a.category ?? 0],
    ['tags', a.tags ?? ''],
    ['list_id', 0],
    ['reprint', 0],
    ['media_id', 0],
    ['spoiler', 0],
    ['original', 1],
    ['csrf', b.csrf],
  ]
}

const EDITOR = 'https://member.bilibili.com/read/editor/'

/** 保存专栏草稿；传 aid 时更新已有草稿。返回的 aid 是草稿 ID。 */
export function saveArticleDraft(b: Bili, a: ArticleInput, aid?: string) {
  const h = headers('FORM').referer(EDITOR)
  const form = articleForm(b, a)
  if (aid) form.push(['aid', aid])
  return b.post(`${API}/x/article/creative/draft/addupdate`, { headers: h.get(), form })
}

export function submitArticle(b: Bili, aid: string, a: ArticleInput) {
  const h = headers('FORM').referer(EDITOR)
  return b.post(`${API}/x/article/creative/article/submit`, { headers: h.get(), form: [['aid', aid], ...articleForm(b, a)] })
}

/** 按 ID 读专栏草稿（上游 get_article_draft）。 */
export function articleDraft(b: Bili, aid: string) {
  return b.get(`${API}/x/article/creative/draft/view`, { headers: headers('GET').referer(EDITOR).get(), query: [['aid', aid]] })
}

export function deleteArticleDraft(b: Bili, aid: string) {
  const form: Pairs = [
    ['aid', aid],
    ['csrf', b.csrf],
  ]
  return b.post(`${API}/x/article/creative/draft/delete`, { headers: headers('FORM').referer(EDITOR).get(), form })
}

// ================================================================ 直播（BiliLiveApi）

const LIVE = ORIGIN.live

export function roomInit(b: Bili, roomId: string) {
  const h = headers('GET', { origin: LIVE }).referer(`${LIVE}/${roomId}`)
  return b.get(`${LIVE_API}/room/v1/Room/room_init`, { headers: h.get(), query: [['id', roomId]] })
}

export function roomByMid(b: Bili, mid: string) {
  return b.get(`${LIVE_API}/room/v1/Room/getRoomInfoOld`, { headers: headers('GET', { origin: LIVE }).get(), query: [['mid', mid]] })
}

export async function roomInfo(b: Bili, roomId: string | number) {
  const h = headers('GET', { origin: LIVE }).referer(`${LIVE}/${roomId}`)
  const params = withLocation([['room_id', roomId]], '444.8')
  return b.get(`${LIVE_API}/xlive/web-room/v1/index/getInfoByRoom`, { headers: h.get(), query: await b.wbi(params) })
}

export async function roomPlayInfo(b: Bili, roomId: string | number, qn = 0) {
  const h = headers('GET', { origin: LIVE }).referer(`${LIVE}/${roomId}`)
  const params: Pairs = [
    ['room_id', roomId],
    ['protocol', '0,1'],
    ['format', '0,1,2'],
    ['codec', '0,1,2'],
    ['qn', qn],
    ['platform', 'web'],
    ['ptype', 8],
    ['dolby', 5],
    ['panorama', 1],
    ['eotf', '0,1,2'],
    ['supported_drms', '0,1,2,3'],
    ['req_reason', 0],
  ]
  return b.get(`${LIVE_API}/xlive/web-room/v2/index/getRoomPlayInfo`, { headers: h.get(), query: await b.wbi(withLocation(params, '444.8')) })
}

export async function danmuInfo(b: Bili, roomId: string | number) {
  const h = headers('GET', { origin: LIVE }).referer(`${LIVE}/${roomId}`)
  const params = withLocation(
    [
      ['id', roomId],
      ['type', 0],
    ],
    '444.8',
  )
  return b.get(`${LIVE_API}/xlive/web-room/v1/index/getDanmuInfo`, { headers: h.get(), query: await b.wbi(params) })
}

export function danmakuHistory(b: Bili, roomId: string | number) {
  const h = headers('GET', { origin: LIVE }).referer(`${LIVE}/${roomId}`)
  return b.get(`${LIVE_API}/xlive/web-room/v1/dM/gethistory`, {
    headers: h.get(),
    query: [
      ['roomid', roomId],
      ['room_type', 0],
    ],
  })
}

export async function giftList(b: Bili, roomId: string | number, areaParentId: number | string, areaId: number | string, ruid: string | number) {
  const h = headers('GET', { origin: LIVE }).referer(`${LIVE}/${roomId}`)
  const params: Pairs = [
    ['platform', 'pc'],
    ['room_id', roomId],
    ['area_parent_id', areaParentId],
    ['area_id', areaId],
    ['source', 'live'],
    ['build', 0],
    ['ruid', ruid],
    ['base_version', 0],
    ['receive_users', ''],
  ]
  return b.get(`${LIVE_API}/xlive/web-room/v1/giftPanel/roomGiftList`, { headers: h.get(), query: await b.wbi(withLocation(params, '444.8')) })
}

export function areaList(b: Bili) {
  return b.get(`${LIVE_API}/xlive/web-interface/v1/index/getWebAreaList`, { headers: headers('GET', { origin: LIVE }).get(), query: [['source_id', 2]] })
}

/** 直播首页的推荐列表（非上游：按网页端 live.bilibili.com 首页补的，按页翻，不签名）。 */
export function liveIndexList(b: Bili, page: number) {
  return b.get(`${LIVE_API}/xlive/web-interface/v1/index/getListV2`, {
    headers: headers('GET', { origin: LIVE }).get(),
    query: [
      ['platform', 'web'],
      ['page', page],
      ['web_location', '444.7'],
    ],
  })
}

/** 直播分区页的地址：子分区为 0 时是整个父分区。 */
export const liveAreaPage = (parentAreaId: string | number, areaId: string | number) => `${LIVE}/p/eden/area-tags?parentAreaId=${parentAreaId}&areaId=${areaId}`

/**
 * 分区页 HTML 里 `window._render_data_.access_id`：second/getList 的 w_webid，缺了报 -352。
 * 是 gaia 签发的 JWT（绑定 buvid 与 UA，有效 1 天），取不到时返回空串，由接口自己报错。
 */
export async function liveAccessId(b: Bili, parentAreaId: string | number, areaId: string | number): Promise<string> {
  const h = headers('DOC').set('sec-fetch-site', 'same-origin')
  h.insertBefore('accept-encoding', 'referer', `${LIVE}/`)
  const res = await b.request({ url: liveAreaPage(parentAreaId, areaId), headers: h.get() })
  if (res.status !== 200) return ''
  return /"access_id"\s*:\s*"([^"]+)"/.exec(await res.text())?.[1] ?? ''
}

/** 分区的直播间列表（非上游：按网页端分区页 /p/eden/area-tags 补的）。子分区为 0 时是整个父分区；带 w_webid 后 wbi 签名。 */
export async function liveAreaList(b: Bili, parentAreaId: string | number, areaId: string | number, page: number, webid: string) {
  const params: Pairs = [
    ['platform', 'web'],
    ['parent_area_id', parentAreaId],
    ['area_id', areaId],
    ['sort_type', ''],
    ['page', page],
    ['vajra_business_key', ''],
    ['web_location', '444.253'],
    ['w_webid', webid],
  ]
  return b.get(`${LIVE_API}/xlive/web-interface/v1/second/getList`, { headers: headers('GET', { origin: LIVE }).get(), query: await b.wbi(params) })
}

export function bagList(b: Bili, roomId: string | number) {
  const h = headers('GET', { origin: LIVE }).referer(`${LIVE}/${roomId}`)
  return b.get(`${LIVE_API}/xlive/web-room/v1/gift/bag_list`, {
    headers: h.get(),
    query: [
      ['t', rand.now()],
      ['room_id', roomId],
    ],
  })
}

export function sendGift(
  b: Bili,
  roomId: string | number,
  ruid: string | number,
  giftId: string | number,
  giftNum = 1,
  bagId: string | number = 0,
  coinType = 'silver',
  price = 0,
) {
  const path = bagId && bagId !== '0' ? '/xlive/revenue/v2/gift/sendBagMultiUser' : coinType === 'gold' ? '/xlive/revenue/v2/gift/sendGoldMultiUser' : '/xlive/revenue/v2/gift/sendSilverMultiUser'
  const h = headers('FORM', { origin: LIVE }).referer(`${LIVE}/${roomId}`)
  const query: Pairs = [
    ['uid', b.mid],
    ['gift_id', giftId],
    ['ruid', ruid],
    ['send_ruid', 0],
    ['gift_num', giftNum],
    ['coin_type', coinType],
    ['bag_id', bagId],
    ['platform', 'pc'],
    ['biz_code', 'Live'],
    ['biz_id', roomId],
    ['storm_beat_id', 0],
    ['metadata', ''],
    ['price', price],
    ['receive_users', dumps([{ uid: Number(ruid) }])],
    ['all_flag', 1],
    [
      'live_statistics',
      dumps({
        pc_client: 'pc_web',
        jumpfrom: '-99998',
        room_category: '-99998',
        source_event: 0,
        official_channel: { program_room_id: '-99998', program_up_id: '-99998' },
      }),
    ],
    ['statistics', dumps({ platform: 5, pc_client: 'pc_web', appId: 100 })],
    ['web_location', '444.8'],
    ['csrf_token', b.csrf],
    ['csrf', b.csrf],
    ['visit_id', ''],
  ]
  return b.post(`${LIVE_API}${path}`, { headers: h.get(), query })
}

export interface LiveDanmakuStyle extends DanmakuStyle {
  /** 回复某位观众。 */
  replyMid?: string | number
  replyUname?: string
}

export async function sendLiveDanmaku(b: Bili, roomId: string | number, msg: string, style: LiveDanmakuStyle = {}) {
  const h = headers('GET', { origin: LIVE }).referer(`${LIVE}/${roomId}`)
  const query = await b.wbi([['web_location', '444.8']])
  const fields: [string, string | number][] = [
    ['bubble', 0],
    ['msg', msg],
    ['color', style.color ?? 16777215],
    ['mode', style.mode ?? 1],
    ['room_type', 0],
    ['jumpfrom', 0],
    ['reply_mid', style.replyMid ?? 0],
    ['reply_attr', 0],
    ['replay_dmid', ''],
    ['statistics', STATISTICS],
    ['reply_type', 0],
    ['reply_uname', style.replyUname ?? ''],
    ['data_extend', dumps({ trackid: '-99998' })],
    ['fontsize', style.fontsize ?? 25],
    ['rnd', rand.nowSeconds()],
    ['roomid', roomId],
    ['csrf', b.csrf],
    ['csrf_token', b.csrf],
  ]
  const multipart: MultipartPart[] = fields.map(([name, value]) => ({ name, data: String(value) }))
  return b.post(`${LIVE_API}/msg/send`, { headers: h.get(), query, multipart })
}

export function startLive(b: Bili, roomId: string | number, areaV2: string | number, platform = 'pc_link') {
  const h = headers('FORM', { origin: LIVE }).referer(`${LIVE}/${roomId}`)
  const form: Pairs = [
    ['room_id', roomId],
    ['platform', platform],
    ['area_v2', areaV2],
    ['backup_stream', 0],
    ['csrf', b.csrf],
    ['csrf_token', b.csrf],
  ]
  return b.post(`${LIVE_API}/room/v1/Room/startLive`, { headers: h.get(), form })
}

export function stopLive(b: Bili, roomId: string | number, platform = 'pc_link') {
  const h = headers('FORM', { origin: LIVE }).referer(`${LIVE}/${roomId}`)
  const form: Pairs = [
    ['room_id', roomId],
    ['platform', platform],
    ['csrf', b.csrf],
    ['csrf_token', b.csrf],
  ]
  return b.post(`${LIVE_API}/room/v1/Room/stopLive`, { headers: h.get(), form })
}

// ================================================================ 登录（BiliLoginApi）

const LOCALE_JSON = compactJson({ c_locale: { language: 'zh', region: 'CN' }, always_translate: true })

function passportParams(params: Pairs): Pairs {
  const merged = [...params]
  if (!merged.some(([k]) => k === 'web_location')) merged.push(['web_location', '333.1228'])
  merged.push(['x-bili-redirect', 1], ['x-bili-locale-json', LOCALE_JSON])
  return merged
}

const PASSPORT_BARE: Pairs = [
  ['x-bili-redirect', 1],
  ['x-bili-locale-json', LOCALE_JSON],
]

function passportHeaders(type: 'GET' | 'FORM' = 'GET') {
  return headers(type, { origin: PASSPORT, accept: '*/*', sameOrigin: true }).set('accept-language', 'zh-CN,zh;q=0.9').referer(`${PASSPORT}/login`).get()
}

export function qrcodeGenerate(b: Bili) {
  return b.json<{ url: string; qrcode_key: string }>({
    url: `${PASSPORT}/x/passport-login/web/qrcode/generate`,
    headers: passportHeaders(),
    query: passportParams([
      ['source', 'main_web'],
      ['go_url', ''],
    ]),
  })
}

export function qrcodePoll(b: Bili, qrcodeKey: string, bRet: string) {
  const query = passportParams([
    ['qrcode_key', qrcodeKey],
    ['source', 'main_web'],
  ])
  if (bRet) query.push(['b_ret', bRet])
  return b.json<{ code: number; message: string; refresh_token?: string }>({
    url: `${PASSPORT}/x/passport-login/web/qrcode/poll`,
    headers: passportHeaders(),
    query,
  })
}

export function captcha(b: Bili) {
  return b.json<{ token: string; geetest: { gt: string; challenge: string } }>({
    url: `${PASSPORT}/x/passport-login/captcha`,
    headers: passportHeaders(),
    query: passportParams([['source', 'main-fe']]),
  })
}

export interface Geetest {
  token: string
  challenge: string
  validate: string
  seccode?: string
}

export function smsSend(b: Bili, tel: string, gt: Geetest, cid = 86) {
  const form: Pairs = [
    ['source', 'main_web'],
    ['tel', tel],
    ['cid', cid],
    ['go_url', ''],
    ['token', gt.token],
    ['validate', gt.validate],
    ['seccode', gt.seccode || `${gt.validate}|jordan`],
    ['challenge', gt.challenge],
  ]
  return b.json<{ captcha_key: string }>({
    method: 'POST',
    url: `${PASSPORT}/x/passport-login/web/sms/send`,
    headers: passportHeaders('FORM'),
    query: PASSPORT_BARE,
    form,
  })
}

export function smsLogin(b: Bili, tel: string, code: string, captchaKey: string, cid = 86) {
  const form: Pairs = [
    ['source', 'main_web'],
    ['captcha_key', captchaKey],
    ['cid', cid],
    ['tel', tel],
    ['code', code],
    ['go_url', ''],
  ]
  return b.json<{ refresh_token?: string }>({
    method: 'POST',
    url: `${PASSPORT}/x/passport-login/web/login/sms`,
    headers: passportHeaders('FORM'),
    query: PASSPORT_BARE,
    form,
  })
}

export function loginKey(b: Bili) {
  const h = headers('GET', { origin: PASSPORT }).referer(`${PASSPORT}/login`)
  return b.json<{ hash: string; key: string }>({ url: `${PASSPORT}/x/passport-login/web/key`, headers: h.get() })
}

export function passwordLogin(b: Bili, username: string, encPassword: string, gt: Geetest) {
  const h = headers('FORM', { origin: PASSPORT }).referer(`${PASSPORT}/login`)
  const form: Pairs = [
    ['username', username],
    ['password', encPassword],
    ['keep', 0],
    ['token', gt.token],
    ['challenge', gt.challenge],
    ['validate', gt.validate],
    ['seccode', gt.seccode || `${gt.validate}|jordan`],
    ['source', 'main-fe-header'],
    ['go_url', 'https://www.bilibili.com/'],
  ]
  return b.json<{ refresh_token?: string }>({ method: 'POST', url: `${PASSPORT}/x/passport-login/web/login`, headers: h.get(), form })
}

export function cookieInfo(b: Bili) {
  return b.json<{ refresh: boolean; timestamp: number }>({
    url: `${PASSPORT}/x/passport-login/web/cookie/info`,
    headers: headers('GET', { origin: PASSPORT }).get(),
    query: [
      ['web_location', '333.788'],
      ['csrf', b.csrf],
    ],
  })
}

export async function refreshCsrf(b: Bili, correspondPath: string): Promise<string> {
  const h = headers('DOC').remove('sec-fetch-user').set('sec-fetch-site', 'same-origin').set('sec-fetch-dest', 'iframe')
  h.insertBefore('accept-encoding', 'referer', 'https://www.bilibili.com/')
  const res = await b.request({ url: `https://www.bilibili.com/correspond/1/${correspondPath}`, headers: h.get() })
  if (res.status !== 200) return ''
  return /id="1-name"[^>]*>\s*([^<\s]+)\s*</.exec(await res.text())?.[1] ?? ''
}

export function cookieRefresh(b: Bili, refreshCsrf: string, refreshToken: string) {
  const form: Pairs = [
    ['csrf', b.csrf],
    ['refresh_csrf', refreshCsrf],
    ['source', 'main_web'],
    ['refresh_token', refreshToken],
  ]
  return b.json<{ refresh_token?: string }>({ method: 'POST', url: `${PASSPORT}/x/passport-login/web/cookie/refresh`, headers: headers('FORM').get(), form })
}

export function confirmRefresh(b: Bili, oldRefreshToken: string) {
  const form: Pairs = [
    ['csrf', b.csrf],
    ['refresh_token', oldRefreshToken],
  ]
  return b.json({ method: 'POST', url: `${PASSPORT}/x/passport-login/web/confirm/refresh`, headers: headers('FORM').get(), form })
}

export function logout(b: Bili) {
  return b.json({ method: 'POST', url: `${PASSPORT}/login/exit/v2`, headers: headers('FORM', { origin: PASSPORT }).get(), form: [['biliCSRF', b.csrf]] })
}
