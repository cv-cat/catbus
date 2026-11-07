import { z } from 'zod'
import { filter, visibility } from '../../core/options.js'
import { definePlatform, handlers } from '../../core/registry.js'
import { VOCAB } from '../../core/vocab.js'

/** 懒加载 web 端的 handler：只有执行到这条命令时才加载实现。 */
const { impl } = handlers(() => import('./web/commands.js'))
/** 发布与删除要起本地 Chromium（AGENTS 5.7），单独懒加载，其他命令不加载 child_process 和 BotGuard 代码。 */
const studioWrite = handlers(() => import('./web/publish.js'))

export default definePlatform({
  id: 'youtube',
  name: 'YouTube',
  aliases: ['yt'],
  item: '视频',
  endpoints: {
    web: {
      // 不登录也能看搜索、视频、评论、频道、播放列表和直播聊天（AGENTS 5.2）
      guest: true,
      // 账密登录走纯 Node 的 BotGuard blob 模板（web/login.ts）；cookie 导入仍可用
      login: { methods: ['password', 'cookie'], default: 'password' },
      commands: {
        'auth login': impl('full', 'authLogin'),
        'auth status': impl('full', 'authStatus'),

        'user get': impl('full', 'userGet', { note: '<user> 为频道 ID（UC…）、@handle 或频道链接' }),
        'user search': impl('full', 'userSearch'),
        'user items': impl('full', 'userItems', { note: '频道「视频」tab，不含 Shorts 和直播' }),
        'user likes': impl('full', 'userLikes', { note: '只能看自己的（me），即「已点赞的视频」播放列表' }),
        'user collects': impl('full', 'userCollects', { note: '只能看自己的（me），即「稍后观看」列表' }),
        'user following': impl('full', 'userFollowing', { note: '只能看自己的（me）订阅' }),
        'user follow': impl('full', 'userFollow', { note: '订阅频道' }),
        'user unfollow': impl('full', 'userUnfollow', { note: '取消订阅' }),

        'item get': impl('full', 'itemGet'),
        'item search': impl('full', 'itemSearch', {
          options: {
            sort: filter.sort('general', 'popular'),
            time: filter.time('all', 'day', 'week', 'month', 'year'),
            type: filter.type('all', 'video'),
          },
        }),
        'item related': impl('full', 'itemRelated'),
        'item list': impl('full', 'itemList', { note: '自己频道上传的视频，数据来自 YouTube Studio' }),
        'item media': impl('partial', 'itemMedia', { note: '最清晰的视频轨 + 音频轨（分轨）。走 VISIONOS 客户端、不带登录，同一出口 IP 请求过多会触发人机验证；年龄限制等视频拿不到' }),
        'item download': impl('partial', 'itemDownload', { note: '下载 item media 的视频轨和音频轨两个文件，不合流' }),
        'item like': impl('full', 'itemLike'),
        'item unlike': impl('full', 'itemUnlike', { note: '取消点赞（也会取消点踩）' }),
        'item collect': impl('full', 'itemCollect', { note: '加入稍后观看' }),
        'item uncollect': impl('full', 'itemUncollect', { note: '移出稍后观看' }),
        'item publish': studioWrite.impl('partial', 'itemPublish', {
          supports: ['title', 'text', 'video', 'cover', 'tag', 'visibility', 'schedule'],
          options: { visibility: visibility('public', 'private') },
          note: '走 YouTube Studio：分段上传，建视频要求 BotGuard 校验，需要本地 Chromium（见 AGENTS 5.7）。账号要先开频道；--schedule 先建成私享，到点转公开。视频上传已真机验证。--cover 要求频道已开通自定义缩略图（手机验证），没开通时上传前报错',
        }),
        'item delete': studioWrite.impl('full', 'itemDelete', { note: '只能删自己的视频；同样需要本地 Chromium（BotGuard 校验）' }),

        'comment list': impl('full', 'commentList'),
        'comment replies': impl('full', 'commentReplies', { note: '<comment> 为根评论 ID；YouTube 的回复只有一层' }),
        'comment add': impl('full', 'commentAdd', { note: '--reply-to 给根评论或某条回复，回复都挂在根评论下' }),
        'comment delete': impl('full', 'commentDelete', { note: '只能删自己的评论' }),
        'comment like': impl('full', 'commentLike'),
        'comment unlike': impl('full', 'commentUnlike'),

        'feed list': impl('full', 'feedList', {
          auth: 'required',
          options: { kind: filter.kind('recommend', 'following') },
          note: '首页推荐与订阅流；游客态首页为空，所以需要登录',
        }),

        'live get': impl('full', 'liveGet', { note: '<room> 为直播的视频 ID 或链接' }),
        'live search': impl('full', 'liveSearch'),
        'live listen': impl('full', 'liveListen', { note: '轮询直播聊天：文字消息、Super Chat、会员' }),
        'live history': impl('full', 'liveHistory'),
        'live send': impl('full', 'liveSend', {
          check: (a, o) => (o.gift != null || o.count != null ? 'YouTube 不支持送礼（Super Chat 需要付款），只能发文字' : VOCAB['live send']!.check?.(a, o)),
          note: '只发文字；不支持 --gift',
        }),

        'keyword suggest': impl('full', 'keywordSuggest'),

        'notice list': impl('full', 'noticeList'),
        'notice count': impl('full', 'noticeCount', { note: '只有未读总数，不分类' }),

        'series list': impl('full', 'seriesList', { note: '频道公开的播放列表；me 为自己的全部播放列表（需要登录）' }),
        'series items': impl('full', 'seriesItems', { note: '<series> 为播放列表 ID（PL…）或带 list= 的链接' }),

        'history list': impl('full', 'historyList'),

        'channel create': impl('full', 'channelCreate', {
          summary: '给当前账号开 YouTube 频道',
          args: [],
          options: {
            name: z.string().optional().describe('频道名称，默认用账号名'),
            handle: z.string().optional().describe('频道 @handle（不带 @），默认用 YouTube 推荐的'),
          },
          auth: 'required',
          output: 'User',
          note: '上传视频、发评论、发直播聊天都要求账号有频道；开好后凭证里的用户 ID 换成频道 ID',
        }),
      },
    },
    app: 'planned',
    pc: 'planned',
  },
})
