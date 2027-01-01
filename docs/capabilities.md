# 能力矩阵

各平台默认端的能力。命令规范见 [AGENTS.md](../AGENTS.md) 第 4 节，上游代码位置见 [upstream-map.md](upstream-map.md)。

- 本文件由注册表（`src/platforms/<p>/index.ts`）生成：`npm run gen:capabilities`。不要手改，测试会检查它是否最新。
- Discord 列为 macOS 桌面端（`pc`），其他平台列为 `web`。

| 符号 | 含义 | 注册表 status | 执行结果 |
|---|---|---|---|
| ✓ | 上游已有 | implemented | 正常执行 |
| ◐ | 上游部分支持，限制写在注册表的 `note` 里 | implemented | 正常执行 |
| ○ | 平台有这个概念，上游没有，规划中 | planned | `NOT_IMPLEMENTED`，退出码 4 |
| — | 平台没有这个概念 | 不注册 | `UNSUPPORTED`，退出码 2 |

列顺序：xhs · douyin · tiktok · bilibili · kuaishou · weibo · xianyu · taobao · jd · x · youtube · 12306 · baijia · toutiao · zhihu · jimeng · maoyan · mteam · discord。

## 登录方式

|  | xhs | douyin | tiktok | bilibili | kuaishou | weibo | xianyu | taobao | jd | x | youtube | 12306 | baijia | toutiao | zhihu | jimeng | maoyan | mteam | discord |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| qrcode | ✓ | ✓ |  | ✓ | ✓ |  | ✓ |  | ✓ |  |  |  | ✓ | ✓ | ✓ |  | ✓ |  | ✓ |
| sms | ✓ | ✓ |  | ✓ | ✓ |  |  |  | ✓ |  |  |  |  |  |  |  |  |  |  |
| password |  |  |  | ✓ |  |  |  |  |  |  | ✓ |  |  |  |  |  |  | ✓ | ✓ |
| cookie | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  | ✓ | ✓ | ✓ |  | ✓ |  |  |
| oauth |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | ✓ |  |  |  |
| apikey |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | ✓ |  |
| token |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  | ✓ |
| 默认 | qrcode | qrcode | cookie | qrcode | qrcode | cookie | qrcode | cookie | qrcode | cookie | password | — | qrcode | qrcode | qrcode | oauth | qrcode | apikey | qrcode |
| 子站点 | creator |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |  |

## auth

`login` 见上表。`logout` / `list` / `use` 由 core 实现，所有平台都有；服务端登出只有 bilibili、kuaishou、jimeng、discord。

| 命令 | xhs | douyin | tiktok | bilibili | kuaishou | weibo | xianyu | taobao | jd | x | youtube | 12306 | baijia | toutiao | zhihu | jimeng | maoyan | mteam | discord |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| auth status | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ◐ | ✓ | ✓ | ✓ | — | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

- taobao `auth status`：上游没有取当前用户的接口：换一次私信 token 校验，账号信息取自 cookie 里的 unb 和昵称

## user

| 命令 | xhs | douyin | tiktok | bilibili | kuaishou | weibo | xianyu | taobao | jd | x | youtube | 12306 | baijia | toutiao | zhihu | jimeng | maoyan | mteam | discord |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| user get | ✓ | ✓ | ◐ | ✓ | ✓ | ✓ | ◐ | ◐ | ◐ | ✓ | ✓ | — | ○ | — | — | — | — | ◐ | ✓ |
| user search | ✓ | ✓ | ○ | ✓ | ✓ | ○ | — | — | — | ✓ | ✓ | — | ○ | — | — | — | — | — | — |
| user items | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ○ | ○ | — | ✓ | ✓ | — | ○ | — | — | — | — | — | — |
| user likes | ✓ | ✓ | ○ | — | ✓ | ○ | — | — | — | ○ | ✓ | — | — | — | — | — | — | — | — |
| user collects | ✓ | ○ | ✓ | ○ | ✓ | ○ | ○ | ○ | ✓ | ○ | ✓ | — | — | — | — | — | — | ◐ | — |
| user reposts | — | — | ✓ | — | — | ○ | — | — | — | ○ | — | — | — | — | — | — | — | — | — |
| user followers | ○ | ✓ | ✓ | ○ | ✓ | ○ | — | — | — | ○ | — | — | — | — | — | — | — | — | — |
| user following | ◐ | ✓ | ✓ | ○ | ✓ | ○ | — | — | — | ○ | ✓ | — | — | — | — | — | — | — | — |
| user follow | ○ | ○ | ✓ | ○ | ○ | ○ | ○ | — | — | ✓ | ✓ | — | — | — | — | — | — | — | — |
| user unfollow | ○ | ○ | ✓ | ○ | ○ | ○ | ○ | — | — | ✓ | ✓ | — | — | — | — | — | — | — | — |
| user update | — | — | — | ◐ | — | — | — | — | — | — | — | — | — | — | — | — | — | — | — |

- tiktok `user get`：me 部分支持
- xianyu `user get`：只支持 me；查询他人规划中
- taobao `user get`：参数只接受商品链接（淘宝 / 天猫商品页或 m.tb.cn 分享短链），返回这件商品的卖家；me 规划中
- jd `user get`：只支持 me
- youtube `user get`：<user> 为频道 ID（UC…）、@handle 或频道链接
- mteam `user get`：只支持 me；PT 上传量、下载量等账号字段可用 --raw 查看
- youtube `user items`：频道「视频」tab，不含 Shorts 和直播
- kuaishou `user likes`：只支持 me
- youtube `user likes`：只能看自己的（me），即「已点赞的视频」播放列表
- youtube `user collects`：只能看自己的（me），即「稍后观看」列表
- mteam `user collects`：只支持 me；按分区列出（--mode）
- kuaishou `user followers`：只支持 me
- xhs `user following`：只支持 me
- kuaishou `user following`：只支持 me
- youtube `user following`：只能看自己的（me）订阅
- youtube `user follow`：订阅频道
- youtube `user unfollow`：取消订阅
- bilibili `user update`：非上游：上游没有改资料的接口，请求按网页端个人中心 account.bilibili.com 补的，没有对拍。改昵称每次扣 6 个硬币（从没设过昵称的账号免费一次），需要确认；签名最多 70 字，改完要审核；头像只收 png / jpg，不超过 2MB
- `user search --fans`：douyin
- `user search --user-type`：douyin
- `user items --sort` 取值：bilibili latest / views / collects
- `user items --keyword`：bilibili
- `user collects --area`：jd
- `user collects --mode`：mteam

## item

| 命令 | xhs | douyin | tiktok | bilibili | kuaishou | weibo | xianyu | taobao | jd | x | youtube | 12306 | baijia | toutiao | zhihu | jimeng | maoyan | mteam | discord |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| item get | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ○ | ✓ | ✓ | ✓ | — | ✓ | ◐ | ✓ | — | ✓ | ✓ | — |
| item search | ✓ | ✓ | ✓ | ✓ | ◐ | ✓ | ○ | ○ | ✓ | ✓ | ✓ | — | ◐ | ◐ | ◐ | — | ○ | ✓ | — |
| item related | ○ | ○ | ✓ | ✓ | ✓ | — | ○ | ○ | ◐ | — | ✓ | — | — | — | — | — | — | — | — |
| item list | ✓ | ◐ | ✓ | ✓ | ✓ | ○ | ○ | — | — | — | ✓ | — | ✓ | ◐ | ○ | — | — | — | — |
| item media | ✓ | ✓ | ◐ | ✓ | ✓ | ○ | — | — | — | ✓ | ◐ | — | — | — | — | — | — | — | — |
| item download | ✓ | ✓ | ◐ | ✓ | ✓ | ○ | — | — | — | ✓ | ◐ | — | — | — | — | — | — | ✓ | — |
| item like | ○ | ✓ | ✓ | ✓ | ○ | ○ | — | — | — | ✓ | ✓ | — | — | — | — | — | — | — | — |
| item unlike | ○ | ✓ | ✓ | ✓ | ○ | ○ | — | — | — | ✓ | ✓ | — | — | — | — | — | — | — | — |
| item collect | ○ | ✓ | ✓ | ✓ | ○ | ○ | ○ | ○ | ○ | ✓ | ✓ | — | — | — | — | — | — | ✓ | — |
| item uncollect | ○ | ✓ | ✓ | ✓ | ○ | ○ | ○ | ○ | ○ | ✓ | ✓ | — | — | — | — | — | — | ✓ | — |
| item repost / unrepost | — | — | ○ | — | — | ○ | — | — | — | ✓ | — | — | — | — | — | — | — | — | — |
| item publish | ✓ | ✓ | ✓ | ✓ | ◐ | ✓ | ✓ | — | — | ✓ | ◐ | — | ◐ | ◐ | ✓ | — | — | — | — |
| item delete | ○ | ○ | ○ | ◐ | ○ | ○ | ○ | — | — | ✓ | ✓ | — | ✓ | ✓ | ✓ | — | — | — | — |
| item categories | — | — | — | ✓ | — | — | ○ | — | — | — | — | — | — | — | — | — | — | ✓ | — |

- baijia `item get`：匿名可读公开文章
- toutiao `item get`：需要 --relay <CDP 地址>：环境级风控下走浏览器中继读 JSON-LD
- zhihu `item get`：回答 / 专栏文章；参数是完整内容 URL
- maoyan `item get`：场次时间、场馆、票价档、售卖状态写在 text 里；--tickets 需要登录
- douyin `item search`：--type video 走视频频道搜索，其余走综合频道；--type image 只要图文
- kuaishou `item search`：没有筛选（--sort / --type / --time），只按关键词搜
- weibo `item search`：主站 s.weibo.com 综合搜索，登录态下可翻页（cursor 即页码）
- x `item search`：--type video / image 走媒体搜索，按类型过滤，不能和 --sort latest 一起用
- baijia `item search`：百度网页搜索限定 site:，偶发安全验证（显式报错，不当成空结果）
- toutiao `item search`：需要 --relay；中继浏览器里先人工过一次验证中心滑块
- zhihu `item search`：需要登录 Cookie（匿名撞权限墙）
- jd `item related`：用第一个相关搜索词的搜索结果
- douyin `item list`：取发布页的作品预览（work_list）；定时未发布的作品 status 为 draft
- youtube `item list`：自己频道上传的视频，数据来自 YouTube Studio
- baijia `item list`：创作者作品管理
- toutiao `item list`：创作者草稿；已发布列表接口参数未对齐
- tiktok `item media`：媒体地址取自视频详情（video.playAddr，图文取 imagePost），上游没有单独的解析接口
- youtube `item media`：最清晰的视频轨 + 音频轨（分轨）。走 VISIONOS 客户端、不带登录，同一出口 IP 请求过多会触发人机验证；年龄限制等视频拿不到
- tiktok `item download`：媒体地址同 item media
- youtube `item download`：下载 item media 的视频轨和音频轨两个文件，不合流
- mteam `item download`：种子文件含个人 passkey，权限 0600，临时下载链接不输出；--qbit 推送到本机 qBittorrent Web UI（CATBUS_MTEAM_QBIT_URL，默认 http://127.0.0.1:25254），--qbit-savepath 指定保存目录；带 --qbit 时输出 {id files qbit}，qbit.status 为 added / exists，推送失败报错，error.detail.files 是已保存的文件
- youtube `item unlike`：取消点赞（也会取消点踩）
- youtube `item collect`：加入稍后观看
- youtube `item uncollect`：移出稍后观看
- kuaishou `item publish`：不支持 --cover、--mention、--poi、--category、--price；--image 1～31 张（每张不超过 15MB），与 --video 二选一
- x `item publish`：正文超过 280 权重时自动按长推发（需要 Premium）；--thread 发 thread
- youtube `item publish`：走 YouTube Studio：分段上传，建视频要求 BotGuard 校验，需要本地 Chromium（见 AGENTS 5.7）。账号要先开频道；--schedule 先建成私享，到点转公开。视频上传已真机验证。--cover 要求频道已开通自定义缩略图（手机验证），没开通时上传前报错
- baijia `item publish`：平台可能要求滑块（errno=10000015）：浏览器过验证后 --ticket as,ds,tk 注入票据重试
- toutiao `item publish`：需要 --relay：编辑器自动化（纯 HTTP 缺 _signature/msToken/a_bogus 三签名）
- zhihu `item publish`：草稿 → 公开发布（POST /api/v4/content/publish，2026-10-25 实抓契约）；--draft 只存草稿
- bilibili `item delete`：需要人机验证（极验点选），catbus 还不能自动通过，会报 RISK_CONTROL
- youtube `item delete`：只能删自己的视频；同样需要本地 Chromium（BotGuard 校验）
- baijia `item delete`：草稿与已发布同路由
- toutiao `item delete`：删除草稿；发布出去的作品在创作者后台删
- zhihu `item delete`：删除已发布的专栏文章（与草稿同路由实测）
- `item get --area`：jd
- `item get --relay`：toutiao
- `item get --tickets`：maoyan
- `item search --sort` 取值：xhs general / latest / popular / comments / collects；douyin general / popular / latest；bilibili general / views / latest / collects；jd general / sales / price_asc / price_desc / comments；x general / latest；youtube general / popular
- `item search --type` 取值：xhs all / video / image；douyin all / video / image；bilibili video / article；x all / video / image；youtube all / video
- `item search --time` 取值：xhs all / day / week / half_year；douyin all / day / week / half_year；youtube all / day / week / month / year
- `item search --length`：douyin
- `item search --range`：douyin
- `item search --area`：jd
- `item search --relay`：toutiao
- `item search --mode`：mteam
- `item search --category`：mteam
- `item search --free`：mteam
- `item search --order-by`：mteam
- `item search --asc`：mteam
- `item related --area`：jd
- `item media --all-tracks`：bilibili
- `item download --qbit`：mteam
- `item download --qbit-category`：mteam
- `item download --qbit-paused`：mteam
- `item download --qbit-savepath`：mteam
- `item collect --folder`：douyin、bilibili
- `item uncollect --folder`：douyin、bilibili
- `item publish` 不支持的标准选项：xhs --mention --category --price；douyin --category --price；tiktok --title --poi --category --schedule --price；bilibili --image --mention --poi --price；kuaishou --cover --mention --poi --category --price；weibo --title --cover --tag --mention --poi --category --schedule --price；xianyu --video --cover --tag --topic --mention --poi --category --schedule；x --title --cover --tag --topic --mention --poi --category --schedule --price；youtube --image --topic --mention --poi --category --price；baijia --video --cover --tag --topic --mention --poi --category --visibility --schedule --price；toutiao --image --video --cover --tag --topic --mention --poi --category --visibility --schedule --price；zhihu --image --video --cover --tag --topic --mention --poi --category --visibility --schedule --price
- `item publish --visibility` 取值：默认 public / private / friends；xhs public / private；bilibili public / private；weibo public / private / friends / fans；xianyu public；x public；youtube public / private
- `item publish --original`：xhs
- `item publish --ai-generated`：xhs、douyin
- `item publish --poi-name`：xhs、douyin、weibo
- `item publish --series`：douyin、bilibili
- `item publish --hotspot`：douyin
- `item publish --no-download`：douyin
- `item publish --allow-comment`：tiktok
- `item publish --allow-duet`：tiktok
- `item publish --allow-stitch`：tiktok
- `item publish --allow-content-reuse`：tiktok
- `item publish --allow-ai-remix`：tiktok
- `item publish --topic-name`：bilibili
- `item publish --cover43`：bilibili
- `item publish --source`：bilibili
- `item publish --dynamic`：bilibili
- `item publish --allow-reprint`：bilibili
- `item publish --shipping`：xianyu
- `item publish --postage`：xianyu
- `item publish --pickup`：xianyu
- `item publish --original-price`：xianyu
- `item publish --quote`：x
- `item publish --thread`：x
- `item publish --ticket`：baijia
- `item publish --relay`：toutiao
- `item publish --draft`：zhihu

## product 与商品评价

| 命令 | xhs | douyin | tiktok | bilibili | kuaishou | weibo | xianyu | taobao | jd | x | youtube | 12306 | baijia | toutiao | zhihu | jimeng | maoyan | mteam | discord |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| product get | ○ | ◐ | ✓ | — | ○ | — | — | — | — | — | — | — | — | — | — | — | — | — | — |

- douyin `product get`：上游的商品接口只给详情图、规格和跳转链接：只有标题、图片和价格，其余字段为空

商品评价用 `comment list <product>`（见下节）：传商品 URL 时自动识别，传纯 ID 时加 `--product`。

闲鱼、淘宝、京东的商品本身就是 item：商品详情用 `item get`，商品评价用 `comment list <item>`。

## comment

| 命令 | xhs | douyin | tiktok | bilibili | kuaishou | weibo | xianyu | taobao | jd | x | youtube | 12306 | baijia | toutiao | zhihu | jimeng | maoyan | mteam | discord |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| comment list | ◐ | ✓ | ✓ | ◐ | ◐ | ◐ | — | ○ | ◐ | ✓ | ✓ | — | — | — | — | — | — | — | — |
| comment replies | ✓ | ✓ | ✓ | ◐ | ◐ | ○ | — | — | — | ○ | ✓ | — | — | — | — | — | — | — | — |
| comment add | ○ | ✓ | ✓ | ◐ | ○ | ○ | — | — | — | ✓ | ✓ | — | — | — | — | — | — | — | — |
| comment delete | ○ | ○ | ○ | ◐ | ○ | ○ | — | — | — | ✓ | ✓ | — | — | — | — | — | — | — | — |
| comment like / unlike | ○ | ○ | ○ | ○ | ○ | ○ | — | — | — | ✓ | ✓ | — | — | — | — | — | — | — | — |

- xhs `comment list`：--product 规划中
- bilibili `comment list`：支持视频、专栏、纯文字 / 转发动态及图文动态；图文动态通过非上游动态详情接口获取相簿评论区 ID，没有对拍
- kuaishou `comment list`：--product 规划中
- weibo `comment list`：只有一级评论
- jd `comment list`：只有第一页；--limit N 在一次请求里取 N 条
- bilibili `comment replies`：非上游：楼中楼及动态详情接口，没有对拍；支持视频、专栏、图文动态根评论下的可见回复，纯文字和转发动态的楼中楼尚未验证，不支持
- kuaishou `comment replies`：上游的二级评论接口只核对过一组抓包参数，其余评论的结果没有经过上游核对
- youtube `comment replies`：<comment> 为根评论 ID；YouTube 的回复只有一层
- bilibili `comment add`：动态只支持纯文字和转发：图文动态（带图）的评论区挂在相簿上，上游没有查相簿 ID 的接口；稿件、专栏不受影响
- youtube `comment add`：--reply-to 给根评论或某条回复，回复都挂在根评论下
- bilibili `comment delete`：动态只支持纯文字和转发：图文动态（带图）的评论区挂在相簿上，上游没有查相簿 ID 的接口；稿件、专栏不受影响
- youtube `comment delete`：只能删自己的评论
- `comment list --product`：xhs、douyin、tiktok、kuaishou
- `comment list --label`：douyin
- `comment list --sort` 取值：bilibili popular / latest
- `comment add --root`：bilibili
- `comment add --vote`：bilibili

## feed 与 keyword

| 命令 | xhs | douyin | tiktok | bilibili | kuaishou | weibo | xianyu | taobao | jd | x | youtube | 12306 | baijia | toutiao | zhihu | jimeng | maoyan | mteam | discord |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| feed list | ✓ | ◐ | ✓ | ◐ | ◐ | ✓ | ○ | ○ | ○ | ◐ | ✓ | — | — | — | — | — | ✓ | ✓ | — |
| feed categories | ✓ | — | ○ | — | — | — | — | — | — | — | — | — | — | — | — | — | ✓ | — | — |
| keyword suggest | ✓ | ○ | ✓ | ○ | ○ | ○ | ○ | ○ | ✓ | ○ | ✓ | — | — | — | — | — | — | — | — |
| keyword hot | ✓ | ◐ | ○ | ◐ | ◐ | ◐ | — | — | ✓ | ○ | — | — | — | ✓ | — | — | — | — | — |

- douyin `feed list`：hot、following 规划中
- bilibili `feed list`：following 非上游：上游没有动态流接口，请求按网页端动态页补的（x/polymer/web-dynamic/v1/feed/all），没有对拍；只列关注的人的视频投稿，需要登录
- kuaishou `feed list`：following 只有首屏
- weibo `feed list`：热门（hot）与推荐是同一条流，用 recommend；只支持登录账号
- x `feed list`：following 规划中
- youtube `feed list`：首页推荐与订阅流；游客态首页为空，所以需要登录
- maoyan `feed list`：一次返回该城市的全部热门演出，没有分页；--category 在本地筛选
- douyin `keyword hot`：非上游：上游没有热搜接口，请求按网页端热榜页补的（aweme/v1/web/hot/search/list），没有对拍；不含置顶词和实时上升热点
- bilibili `keyword hot`：非上游：上游没有热搜接口，请求按网页端搜索框补的（x/web-interface/wbi/search/square），没有对拍；最多 50 条，不含置顶词
- kuaishou `keyword hot`：非上游：上游没有热榜接口，请求按旧版网页端首页补的（GraphQL visionHotRank），没有对拍；新版网页端已不展示热榜，接口随时可能下线；不含置顶词
- weibo `keyword hot`：非上游：上游没有热搜接口，请求按网页端热搜榜补的（weibo.com/ajax/side/hotSearch），没有对拍；去掉广告位，不含置顶词
- toutiao `keyword hot`：公开热榜，匿名可用；条目里 /article/ 链接是可读作品
- `feed list --kind` 取值：xhs recommend；douyin recommend / hot / following；tiktok recommend / following；bilibili recommend / hot / following；kuaishou recommend / following；weibo recommend / following；xianyu recommend；taobao recommend；jd recommend；x recommend / following；youtube recommend / following；maoyan recommend
- `feed list --category`：xhs、maoyan、mteam
- `feed list --city`：maoyan
- `feed list --mode`：mteam
- `feed list --free`：mteam
- `feed list --order-by`：mteam
- `feed list --asc`：mteam

## notice 与 msg

| 命令 | xhs | douyin | tiktok | bilibili | kuaishou | weibo | xianyu | taobao | jd | x | youtube | 12306 | baijia | toutiao | zhihu | jimeng | maoyan | mteam | discord |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| notice list | ✓ | ✓ | ✓ | ○ | ○ | ○ | — | — | — | ○ | ✓ | — | — | — | — | — | — | — | — |
| notice count | ✓ | ○ | ✓ | ○ | ✓ | ○ | — | — | — | ○ | ✓ | — | — | — | — | — | — | — | — |
| msg list | ✓ | ○ | ✓ | ○ | ○ | ○ | ○ | ○ | ✓ | ◐ | — | — | — | — | — | — | — | ◐ | ✓ |
| msg history | ✓ | ○ | ✓ | ○ | ○ | ○ | ✓ | ✓ | ✓ | ◐ | — | — | — | — | — | — | — | ◐ | ✓ |
| msg send | ✓ | ✓ | ◐ | ○ | ○ | ○ | ✓ | ✓ | ✓ | ○ | — | — | — | — | — | — | — | — | ✓ |
| msg listen | ✓ | ✓ | ✓ | ○ | ○ | ○ | ✓ | ✓ | ✓ | ○ | — | — | — | — | — | — | — | — | ✓ |
| msg read / revoke | ✓ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | — | — | — | — | — | — | — | — | ✓ |
| msg delete | ✓ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | — | — | — | — | — | — | — | — | — |

- youtube `notice count`：只有未读总数，不分类
- xhs `msg list`：含群聊，群聊会话 id 为 group:<群 id>
- x `msg list`：只取收件箱首页（最近 20 个会话），上游没有翻页
- mteam `msg list`：只读，需要账密登录；--box 选收件箱 / 系统通知 / 发件箱
- xhs `msg history`：单聊传对方 id，群聊传 group:<群 id>
- x `msg history`：消息端到端加密，只给出占位消息
- mteam `msg history`：<conversation> 为 msg list 输出的 id；不会标记为已读
- tiktok `msg send`：只支持文本，只能发给已有会话的用户（上游不能新建会话）
- xianyu `msg send`：--to 不带 --item 时按上游的默认商品建会话；--to 加 --item 就这件商品联系对方（卖家可以联系买家）
- taobao `msg send`：--item 联系商品卖家，--conversation 回复已有会话；不支持 --to（没有按用户发起会话的接口）
- `notice list --group`：douyin
- `msg list --box`：mteam
- `msg send` 不支持的标准选项：discord --item --image --video
- `msg send --file`：douyin、discord
- `msg send --share`：douyin
- `msg send --order`：jd
- `msg send --reply-to`：discord
- `msg listen --reconnects`：discord
- `msg listen --intents`：discord
- `msg listen --conversation`：discord
- `msg read --message`：discord

## media、folder、series、history、topic、poi

| 命令 | xhs | douyin | tiktok | bilibili | kuaishou | weibo | xianyu | taobao | jd | x | youtube | 12306 | baijia | toutiao | zhihu | jimeng | maoyan | mteam | discord |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| media upload | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — | ✓ | — | — | — | — | — | — | — | — | — |
| folder list | ◐ | ✓ | ✓ | ◐ | ○ | ○ | — | — | — | ○ | — | — | — | — | — | — | — | — | — |
| folder items | ○ | ○ | ✓ | ◐ | ○ | ○ | — | — | — | ○ | — | — | — | — | — | — | — | — | — |
| folder create / update | ○ | ○ | ✓ | ○ | ○ | — | — | — | — | ○ | — | — | — | — | — | — | — | — | — |
| folder delete | ○ | ○ | ○ | ○ | ○ | — | — | — | — | ○ | — | — | — | — | — | — | — | — | — |
| series list | ○ | ○ | ✓ | ◐ | ○ | — | — | — | — | — | ✓ | — | — | — | — | — | — | — | — |
| series items | ○ | ○ | ○ | ○ | ○ | — | — | — | — | — | ✓ | — | — | — | — | — | — | — | — |
| history list | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ○ | ✓ | — | ✓ | — | — | — | — | — | — | — | — |
| topic search | ✓ | ○ | ○ | ○ | ○ | ○ | — | — | — | — | — | — | — | — | — | — | — | — | — |
| poi search | ✓ | ○ | ◐ | — | ○ | ○ | — | — | — | — | — | — | — | — | — | — | ◐ | — | — |

- xhs `folder list`：只列公开的收藏夹（上游只有这一个接口），收藏夹里的笔记上游没有
- bilibili `folder list`：只列用户自己创建的收藏夹，一次返回全部
- bilibili `folder items`：非上游：上游没有收藏夹内容接口，请求按网页端收藏夹页补的（x/v3/fav/resource/list），没有对拍；只列出稿件
- bilibili `series list`：非上游：创作中心合集管理接口（x2/creative/web/seasons），只能列自己的合集
- youtube `series list`：频道公开的播放列表；me 为自己的全部播放列表（需要登录）
- youtube `series items`：<series> 为播放列表 ID（PL…）或带 list= 的链接
- tiktok `poi search`：在推荐地点里按关键词筛选
- maoyan `poi search`：只搜演出城市（内置城市表），id 即 feed list --city 的取值
- `folder create --visibility` 取值：tiktok public / private
- `folder update --visibility` 取值：tiktok public / private
- `history list --area`：jd

## live

| 命令 | xhs | douyin | tiktok | bilibili | kuaishou | weibo | xianyu | taobao | jd | x | youtube | 12306 | baijia | toutiao | zhihu | jimeng | maoyan | mteam | discord |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| live get | ✓ | ✓ | ✓ | ✓ | ✓ | ○ | — | ○ | — | — | ✓ | — | — | — | — | — | — | — | — |
| live list | ✓ | ◐ | ✓ | ◐ | ✓ | ○ | — | ○ | — | — | — | — | — | — | — | — | — | — | — |
| live search | ○ | ✓ | ✓ | ✓ | ○ | ○ | — | ○ | — | — | ✓ | — | — | — | — | — | — | — | — |
| live categories | ✓ | ◐ | ✓ | ✓ | ✓ | ○ | — | ○ | — | — | — | — | — | — | — | — | — | — | — |
| live listen | ✓ | ✓ | ✓ | ✓ | ✓ | ○ | — | ○ | — | — | ✓ | — | — | — | — | — | — | — | — |
| live history | ○ | ◐ | ◐ | ✓ | ○ | ○ | — | ○ | — | — | ✓ | — | — | — | — | — | — | — | — |
| live send | ◐ | ◐ | ◐ | ✓ | ○ | ○ | — | ○ | — | — | ✓ | — | — | — | — | — | — | — | — |
| live like / rank | ○ | ✓ | ✓ | ○ | ○ | ○ | — | ○ | — | — | — | — | — | — | — | — | — | — | — |
| live gifts | ✓ | ○ | ✓ | ✓ | ✓ | ○ | — | ○ | — | — | — | — | — | — | — | — | — | — | — |
| live products | ✓ | ✓ | ○ | — | ○ | ○ | — | ○ | — | — | — | — | — | — | — | — | — | — | — |
| live media | ○ | ◐ | ◐ | ✓ | ◐ | ○ | — | ○ | — | — | — | — | — | — | — | — | — | — | — |
| live replays | — | ○ | — | ○ | ✓ | ○ | — | ○ | — | — | — | — | — | — | — | — | — | — | — |
| live start / stop | ○ | ○ | ○ | ✓ | ○ | ○ | — | ○ | — | — | — | — | — | — | — | — | — | — | — |

- kuaishou `live get`：直播首页里没有的直播间按主播 ID 查直播间页的 live_api/liveroom/livedetail（非上游，没有对拍）
- youtube `live get`：<room> 为直播的视频 ID 或链接
- douyin `live list`：非上游：请求按直播网页版补的（webcast/feed、webcast/web/partition/detail/room/v2），没有对拍；不带 --category 是首页推荐流，带 --category 是分区页（取值为 live categories 的 id、分区名或分区页链接）
- tiktok `live list`：只有关注的人里正在直播的（上游 get_webcast_feed 是直播页侧栏的关注列表）；没关注的人在播时为空
- bilibili `live list`：非上游：上游没有直播列表接口，请求按网页端直播首页（getListV2）和分区页（second/getList，wbi 签名）补的，没有对拍；不带 --category 是首页推荐，--category 取 live categories 的父分区或子分区 id
- douyin `live categories`：非上游：取自直播网页版首页 HTML 里的分区栏，没有对拍；网页版只给出部分分区的子分区
- kuaishou `live listen`：直播首页里没有的直播间按主播 ID 查直播间页的 live_api/liveroom/livedetail（非上游，没有对拍）
- youtube `live listen`：轮询直播聊天：文字消息、Super Chat、会员
- douyin `live history`：只有进房时 im/fetch 带回的最近 15 条
- tiktok `live history`：只有进房拉取（im/fetch）时带回的弹幕
- xhs `live send`：--gift 规划中
- douyin `live send`：--gift 规划中
- tiktok `live send`：--gift 规划中
- youtube `live send`：只发文字；不支持 --gift
- kuaishou `live gifts`：直播首页里没有的直播间按主播 ID 查直播间页的 live_api/liveroom/livedetail（非上游，没有对拍）
- douyin `live media`：拉流地址取自房间资料（room/web/enter）
- tiktok `live media`：上游没有解析拉流地址：取自 /api-live/user/room 的 liveRoom.streamData，或 room/enter 的 stream_url
- kuaishou `live media`：非上游：直播流地址取自直播间页的 live_api/liveroom/livedetail（playUrls），没有对拍；没开播时为空
- `live list --category`：xhs、douyin、bilibili
- `live send --color`：bilibili
- `live send --font-size`：bilibili
- `live send --position`：bilibili
- `live send --reply-user`：bilibili
- `live like --count`：douyin
- `live rank --ranking`：douyin
- `live start --category`：bilibili

## 平台扩展

命令定义见 AGENTS.md 4.7。

| 平台 | 命令 |
|---|---|
| tiktok | `folder add` ✓ |
| bilibili | `item edit` ✓ · `item coin` ✓ · `item triple` ✓ · `item subtitles` ✓ · `comment pin` ✓ · `comment unpin` ✓ · `series add` ◐ · `series sort` ◐ · `vote create` ◐ · `vote get` ◐ · `danmaku list` ✓ · `danmaku send` ✓ · `dynamic publish` ✓ · `dynamic delete` ✓ · `article publish` ✓ · `draft get` ✓ · `draft delete` ✓ |
| jd | `order list` ✓ · `cart count` ✓ · `coupon list` ✓ |
| x | `article publish` ✓ · `article delete` ✓ |
| youtube | `channel create` ✓ |
| 12306 | `station search` ✓ · `ticket search` ✓ · `ticket price` ✓ · `route get` ✓ · `transfer search` ✓ |
| mteam | `seed list` ✓ · `seed stats` ✓ · `exam get` ✓ · `bonus get` ✓ · `bonus history` ✓ |
| discord | `msg get` ✓ · `msg update` ✓ · `msg purge` ✓ · `msg typing` ✓ · `msg pins` ✓ · `msg pin` ✓ · `msg unpin` ✓ · `account settings` ✓ · `device register` ✓ · `guild list` ✓ · `guild get` ✓ · `guild leave` ✓ · `channel list` ✓ · `channel get` ✓ · `channel create` ✓ · `channel update` ✓ · `channel delete` ✓ · `reaction list` ✓ · `reaction add` ✓ · `reaction delete` ✓ · `reaction clear` ✓ · `friend add` ✓ · `friend delete` ✓ · `friend accept` ✓ · `friend block` ✓ · `friend unblock` ✓ · `attachment download` ✓ · `gateway get` ✓ · `gateway listen` ✓ |
