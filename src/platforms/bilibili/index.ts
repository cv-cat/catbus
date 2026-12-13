import { z } from 'zod'
import { CATEGORY, filter, PUBLISH, STREAM, visibility } from '../../core/options.js'
import { type CommandDecl, definePlatform, handlers } from '../../core/registry.js'
import { type Args, type Options, VOCAB } from '../../core/vocab.js'

/** 懒加载 web 端的 handler：只有执行到这条命令时才加载实现。 */
const { h, impl } = handlers(() => import('./web/commands.js'))

const item = { name: 'item', summary: '稿件：BV 号、av 号或 URL' }
/** 评论区可以是稿件、专栏或动态，按参数形态识别（AGENTS 4.8：参数由平台归一化）。 */
const replyTarget = { name: 'item', summary: '稿件（BV 号、av 号、视频链接）、专栏（cv 号、专栏链接）或动态（动态链接、动态 ID；只支持纯文字和转发动态）' }
const readReplyTarget = { name: 'item', summary: '稿件（BV 号、av 号、aid、视频链接）、专栏（cv 号、专栏链接）或动态（链接、ID）' }
/** 动态的评论区（type 17）只对纯文字和转发动态成立，图文动态挂在相簿上，上游没有查相簿 ID 的接口。 */
const DYNAMIC_REPLY_NOTE = '动态只支持纯文字和转发：图文动态（带图）的评论区挂在相簿上，上游没有查相簿 ID 的接口；稿件、专栏不受影响'
/** 直播间参数也接受主播，按 get_room_by_mid 换成房间号。 */
const room = { name: 'room', summary: '直播间：房间号或 URL；也可以传主播（空间链接、uid:<mid>、me）' }
const draftId = { name: 'id', summary: '草稿 ID（article publish 返回的 id）' }
const FOLDER = z
  .string()
  .regex(/^\d+(,\d+)*$/, '收藏夹 id 是数字，多个用逗号分隔')
  .optional()
  .describe('收藏夹 id，多个用逗号分隔；取值来自 folder list')
const withRoom = (rest: CommandDecl['args'] = []) => ({ args: [room, ...(rest ?? [])] })

/** 弹幕样式（上游 send_danmaku 的 color / fontsize / mode），视频弹幕和直播弹幕共用。 */
const DANMAKU_STYLE = {
  color: z
    .string()
    .regex(/^(#[0-9a-fA-F]{6}|\d+)$/, '格式为 #RRGGBB 或十进制数')
    .optional()
    .describe('颜色：#RRGGBB 或十进制，默认白色'),
  fontSize: z.number().int().positive().optional().describe('字号：18 小、25 标准（默认）'),
  position: z.enum(['scroll', 'top', 'bottom']).optional().describe('位置：scroll 滚动（默认）、top 顶部、bottom 底部'),
}

const LIVE_STYLE_KEYS = ['color', 'fontSize', 'position', 'replyUser'] as const

function liveSendCheck(a: Args, o: Options): string | undefined {
  const base = VOCAB['live send']!.check?.(a, o)
  if (base) return base
  if (o.gift != null && LIVE_STYLE_KEYS.some((k) => o[k] != null)) return '--color、--font-size、--position、--reply-user 只用于发弹幕，不能和 --gift 一起用'
}

export default definePlatform({
  id: 'bilibili',
  name: 'B 站',
  aliases: ['bili', 'b'],
  item: '稿件',
  endpoints: {
    web: {
      login: { methods: ['qrcode', 'sms', 'password', 'cookie'], default: 'qrcode' },
      logout: h('serverLogout'),
      commands: {
        'auth login': impl('full', 'authLogin'),
        'auth status': impl('full', 'authStatus'),

        'user get': impl('full', 'userGet'),
        'user search': impl('full', 'userSearch'),
        'user items': impl('full', 'userItems', {
          options: { sort: filter.sort('latest', 'views', 'collects'), keyword: z.string().optional().describe('只看投稿里匹配关键词的') },
        }),
        'user collects': 'none',
        'user followers': 'none',
        'user following': 'none',
        'user follow': 'none',
        'user unfollow': 'none',
        'user update': impl('partial', 'userUpdate', {
          note: '非上游：上游没有改资料的接口，请求按网页端个人中心 account.bilibili.com 补的，没有对拍。改昵称每次扣 6 个硬币（从没设过昵称的账号免费一次），需要确认；签名最多 70 字，改完要审核；头像只收 png / jpg，不超过 2MB',
          confirm: (o: Record<string, unknown>) => o.name != null,
        }),

        'item get': impl('full', 'itemGet'),
        'item search': impl('full', 'itemSearch', {
          options: { sort: filter.sort('general', 'views', 'latest', 'collects'), type: filter.type('video', 'article') },
        }),
        'item related': impl('full', 'itemRelated'),
        'item list': impl('full', 'itemList'),
        'item media': impl('full', 'itemMedia', {
          options: { allTracks: z.boolean().optional().describe('返回 DASH 的全部轨道（各画质、编码的视频轨和全部音频轨），不只挑最高画质的一路') },
        }),
        'item download': impl('full', 'itemDownload'),
        'item like': impl('full', 'itemLike'),
        'item unlike': impl('full', 'itemUnlike'),
        'item collect': impl('full', 'itemCollect', { options: { folder: FOLDER } }),
        'item uncollect': impl('full', 'itemUncollect', { options: { folder: FOLDER } }),
        'item publish': impl('full', 'itemPublish', {
          supports: ['title', 'text', 'video', 'cover', 'tag', 'topic', 'category', 'visibility', 'schedule'],
          options: {
            topicName: z.string().optional().describe('话题名称；与 --topic <话题 ID> 同时提供，B 站一次只支持一个话题'),
            voteQuestion: z.string().optional().describe('视频内投票弹幕的问题，最多 12 个汉字'),
            voteOption: z.array(z.string()).optional().describe('投票选项，可重复 2–4 次，每项最多 6 个汉字'),
            voteOffset: z.number().nonnegative().optional().describe('投票弹幕出现的秒数，可含小数，默认 0'),
            cover43: z.string().optional().describe('4:3 封面图片路径（稿件列表页）；B 站双封面，和 --cover 各给一张'),
            series: z.string().optional().describe('发布后加进合集（合集 ID 或合集链接）；挂到合集第一个小节下'),
            visibility: visibility('public', 'private'),
            source: z.string().optional().describe('转载来源；给出时按转载投稿，不给为自制'),
            dynamic: z.string().optional().describe('同步到动态的文案'),
            allowReprint: z.boolean().optional().describe('允许转载，默认禁止'),
          },
        }),
        'item edit': impl('full', 'itemEdit', {
          summary: '编辑稿件：更换视频，或改标题、简介、封面（16:9 / 4:3）、定时、标签、分区',
          args: [item],
          auth: 'required',
          output: 'Item',
          options: {
            video: z.string().optional().describe('新视频文件；给出时替换原视频，不给则只改资料'),
            title: z.string().optional().describe('新标题，缺省沿用原标题'),
            text: z.string().optional().describe('新简介，缺省沿用原简介'),
            cover: z.string().optional().describe('新封面图片路径（16:9，播放页），缺省沿用原封面'),
            cover43: z.string().optional().describe('新封面图片路径（4:3，稿件列表页），缺省沿用原封面'),
            schedule: z.string().optional().describe('定时发布：ISO 时间，或 none 取消定时；缺省沿用原稿的定时'),
            tag: z.array(z.string()).optional().describe('新标签，可重复；缺省沿用原标签'),
            category: z.string().optional().describe('新分区 id，缺省沿用原分区'),
            visibility: visibility('public', 'private'),
          },
          note: '只改资料时不用传 --video；封面分 16:9（--cover）与 4:3（--cover43）两张，缺省沿用原图；--schedule 改期、none 取消定时，缺省沿用原稿；提交后进入重新审核',
        }),
        'item delete': impl('partial', 'itemDelete', { note: '需要人机验证（极验点选），catbus 还不能自动通过，会报 RISK_CONTROL' }),
        'item categories': impl('full', 'itemCategories'),

        'comment list': impl('partial', 'commentList', {
          note: '支持视频、专栏、纯文字 / 转发动态及图文动态；图文动态通过非上游动态详情接口获取相簿评论区 ID，没有对拍',
          args: [readReplyTarget],
          options: { sort: filter.sort('popular', 'latest') },
        }),
        'comment replies': impl('partial', 'commentReplies', {
          note: '非上游：楼中楼及动态详情接口，没有对拍；支持视频、专栏、图文动态根评论下的可见回复，纯文字和转发动态的楼中楼尚未验证，不支持',
          args: [readReplyTarget, { name: 'comment', summary: '根评论 ID（comment list 输出的 id）' }],
        }),
        'comment add': impl('partial', 'commentAdd', {
          note: DYNAMIC_REPLY_NOTE,
          args: [replyTarget, { name: 'text', summary: '评论内容' }],
          options: {
            root: z.string().regex(/^\d+$/, '评论 ID 是数字').optional().describe('根评论 ID：回复楼中楼时用，--reply-to 给被回复的那条'),
            vote: z.string().regex(/^[1-9]\d*$/, '投票 ID 是正整数').optional().describe('在评论末尾附上该投票的 B 站链接'),
          },
          check: (_a, o) => (o.root != null && o.replyTo == null ? '--root 要和 --reply-to 一起用' : undefined),
        }),
        'comment delete': impl('partial', 'commentDelete', { note: DYNAMIC_REPLY_NOTE, args: [replyTarget, { name: 'comment', summary: '评论 ID' }] }),
        'comment pin': {
          upstream: 'full',
          summary: '置顶评论',
          args: [replyTarget, { name: 'comment', summary: '评论 ID（comment list 输出的 id）' }],
          auth: 'required',
          output: '{id}',
          handler: h('commentPin'),
        },
        'comment unpin': {
          upstream: 'full',
          summary: '取消置顶评论',
          args: [replyTarget, { name: 'comment', summary: '评论 ID（comment list 输出的 id）' }],
          auth: 'required',
          output: '{id}',
          handler: h('commentUnpin'),
        },
        'comment like': 'none',
        'comment unlike': 'none',

        'feed list': impl('partial', 'feedList', {
          note: 'following 非上游：上游没有动态流接口，请求按网页端动态页补的（x/polymer/web-dynamic/v1/feed/all），没有对拍；只列关注的人的视频投稿，需要登录',
          options: { kind: filter.kind('recommend', 'hot', 'following') },
        }),

        'live get': impl('full', 'liveGet', withRoom()),
        'live list': impl('partial', 'liveList', {
          note: '非上游：上游没有直播列表接口，请求按网页端直播首页（getListV2）和分区页（second/getList，wbi 签名）补的，没有对拍；不带 --category 是首页推荐，--category 取 live categories 的父分区或子分区 id',
          options: { category: CATEGORY },
        }),
        'live search': impl('full', 'liveSearch'),
        'live categories': impl('full', 'liveCategories'),
        'live listen': impl('full', 'liveListen', withRoom()),
        'live history': impl('full', 'liveHistory', withRoom()),
        'live send': impl('full', 'liveSend', {
          ...withRoom([{ name: 'text', summary: '弹幕内容', optional: true }]),
          options: { ...DANMAKU_STYLE, replyUser: z.string().optional().describe('回复的观众：UID 或空间链接') },
          check: liveSendCheck,
        }),
        'live like': 'none',
        'live rank': 'none',
        'live gifts': impl('full', 'liveGifts', withRoom()),
        'live media': impl('full', 'liveMedia', withRoom()),
        'live replays': 'none',
        'live start': impl('full', 'liveStart', { options: { category: CATEGORY } }),
        'live stop': impl('full', 'liveStop'),

        'keyword suggest': 'none',
        'keyword hot': impl('partial', 'keywordHot', {
          note: '非上游：上游没有热搜接口，请求按网页端搜索框补的（x/web-interface/wbi/search/square），没有对拍；最多 50 条，不含置顶词',
        }),

        'notice list': 'none',
        'notice count': 'none',

        'msg list': 'none',
        'msg history': 'none',
        'msg send': 'none',
        'msg listen': 'none',
        'msg read': 'none',
        'msg revoke': 'none',
        'msg delete': 'none',

        'media upload': impl('full', 'mediaUpload'),

        'folder list': impl('partial', 'folderList', { note: '只列用户自己创建的收藏夹，一次返回全部' }),
        'folder items': impl('partial', 'folderItems', {
          note: '非上游：上游没有收藏夹内容接口，请求按网页端收藏夹页补的（x/v3/fav/resource/list），没有对拍；只列出稿件',
          args: [{ name: 'folder', summary: '收藏夹：ID 或 folder list 输出的 url' }],
        }),
        'folder create': 'none',
        'folder update': 'none',
        'folder delete': 'none',

        'series list': impl('partial', 'seriesList', { note: '非上游：创作中心合集管理接口（x2/creative/web/seasons），只能列自己的合集' }),
        'series items': 'none',

        'history list': 'none',
        'topic search': 'none',

        // 平台扩展（AGENTS 4.7）
        'item coin': {
          upstream: 'full',
          summary: '投币',
          args: [item],
          options: {
            count: z.number().int().min(1).max(2).default(1).describe('投币数量，1 或 2'),
            like: z.boolean().optional().describe('同时点赞'),
          },
          auth: 'required',
          confirm: true,
          output: '{id}',
          handler: h('itemCoin'),
        },
        'item triple': { upstream: 'full', summary: '一键三连', args: [item], auth: 'required', confirm: true, output: '{id}', handler: h('itemTriple') },
        'vote create': {
          upstream: 'partial',
          summary: '创建评论区文字或图片单选投票',
          args: [],
          options: {
            title: z.string().trim().min(1).max(32).describe('投票题面，最多 32 字'),
            text: z.string().optional().describe('投票说明'),
            option: z.array(z.string().trim().min(1)).min(2).max(20).describe('选项文字，重复传 2 至 20 次'),
            image: PUBLISH.image,
            duration: STREAM.duration.describe('自创建起的投票时长，例如 48h；与 --ends-at 二选一'),
            endsAt: z.iso.datetime({ offset: true }).optional().describe('截止时间，ISO 8601，必须带时区'),
          },
          check: (_args, o) => {
            if ((o.duration == null) === (o.endsAt == null)) return '--duration 和 --ends-at 必须选一个'
            if (o.image && (o.image as string[]).length !== (o.option as string[]).length) return '图片数量必须与选项数量一致，按相同顺序传入'
          },
          auth: 'required',
          output: '{id url}',
          handler: h('voteCreate'),
          note: '非上游：B 站网页投票接口，创建后用 comment add --vote 把投票入口放到稿件评论区',
        },
        'vote get': {
          upstream: 'partial',
          summary: '查询投票选项、票数和截止时间',
          args: [{ name: 'vote', summary: '投票 ID，由 vote create 返回' }],
          auth: 'required',
          output: 'Vote',
          handler: h('voteGet'),
          note: '非上游：B 站网页投票详情接口',
        },
        'series add': {
          upstream: 'partial',
          summary: '把稿件加进合集',
          args: [{ name: 'series', summary: '合集：合集 ID，或空间页合集链接（带 sid=）' }, item],
          auth: 'required',
          output: '{id}',
          handler: h('seriesAdd'),
          note: '非上游：x2/creative/web/season/section/episodes/add，只能加进自己创建的合集，挂到合集的第一个小节下',
        },
        'series sort': {
          upstream: 'partial',
          summary: '按发布时间重排合集顺序',
          args: [{ name: 'series', summary: '合集：合集 ID，或空间页合集链接（带 sid=）' }],
          options: { order: z.enum(['asc', 'desc']).default('asc').describe('asc 最早在前，desc 最新在前') },
          auth: 'required',
          output: '{id moved}',
          handler: h('seriesSort'),
          note: '非上游：x2/creative/web/season/section/edit，只改小节内顺序；合集自己的「排序方式」开关仍需网页端设置',
        },
        'item subtitles': { upstream: 'full', summary: '字幕', args: [item], auth: 'required', output: 'Subtitle[]', handler: h('itemSubtitles') },
        'danmaku list': { upstream: 'full', summary: '视频弹幕', args: [item], auth: 'required', output: 'Danmaku[]', handler: h('danmakuList') },
        'danmaku send': {
          upstream: 'full',
          summary: '发视频弹幕',
          args: [item, { name: 'text', summary: '弹幕内容' }],
          options: { offset: z.number().nonnegative().describe('出现在视频的第几秒'), ...DANMAKU_STYLE },
          auth: 'required',
          output: '{id}',
          handler: h('danmakuSend'),
        },
        'dynamic publish': {
          upstream: 'full',
          summary: '发动态',
          args: [],
          options: { text: z.string().describe('正文，@file 表示从文件读取'), image: PUBLISH.image },
          auth: 'required',
          output: '{id url}',
          handler: h('dynamicPublish'),
        },
        'dynamic delete': {
          upstream: 'full',
          summary: '删动态',
          args: [{ name: 'id', summary: '动态：ID 或链接（dynamic publish 输出的 id、url）' }],
          auth: 'required',
          confirm: true,
          output: '{id}',
          handler: h('dynamicDelete'),
        },
        'article publish': {
          upstream: 'full',
          summary: '发专栏：先存草稿，再提交',
          args: [],
          options: {
            title: z.string().describe('标题'),
            text: z.string().describe('正文（HTML），@file 表示从文件读取'),
            category: z.string().regex(/^\d+$/, '专栏分区 ID 是数字').optional().describe('专栏分区 ID（数字），默认 0；catbus 没有专栏分区列表命令'),
            tag: PUBLISH.tag,
            summary: z.string().optional().describe('摘要'),
            draft: z.boolean().optional().describe('只存草稿，不提交'),
          },
          auth: 'required',
          output: '{id url}',
          handler: h('articlePublish'),
        },
        'draft get': { upstream: 'full', summary: '专栏草稿', args: [draftId], auth: 'required', output: 'Item', handler: h('draftGet') },
        'draft delete': {
          upstream: 'full',
          summary: '删专栏草稿',
          args: [draftId],
          auth: 'required',
          confirm: true,
          output: '{id}',
          handler: h('draftDelete'),
        },
      },
    },
    app: 'planned',
    pc: 'planned',
  },
})
