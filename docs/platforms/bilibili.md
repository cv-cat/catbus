# B 站（bilibili）

| 项 | 值 |
|---|---|
| 平台 id | `bilibili` |
| 别名 | `bili`、`b` |
| `item` 指 | 稿件（视频投稿） |
| 上游仓库 | [cv-cat/BilibiliApis](https://github.com/cv-cat/BilibiliApis) |
| 移植基线 | master 上的 [`0234d81`](https://github.com/cv-cat/BilibiliApis/commit/0234d8188b40314d011358d60424bb88fd291a1f)，记录在 [`src/platforms/bilibili/UPSTREAM`](../../src/platforms/bilibili/UPSTREAM) |
| 端 | web ✓ · app ○ 规划中 · pc ○ 规划中 |
| 命令（web） | 已实现 50 条（✓ 41 · ◐ 9），规划中 ○ 28 条 |

B 站是 catbus 的参考实现（`src/platforms/bilibili/web/`），也是 10 个平台里登录方式最全的。命令表由注册表生成，与 `catbus platforms bilibili` 一致；选项以 `catbus bilibili <resource> <action> --help` 为准。通用的命令语法、输出结构见 [AGENTS.md 第 4 节](../../AGENTS.md#4-命令规范)。

## 登录

| 方式 | 命令 | 说明 |
|---|---|---|
| 扫码（默认） | `catbus bilibili auth login` | 真机验证可用 |
| 短信 | `catbus bilibili auth login --method sms --phone <手机号>` | 发验证码前要过极验点选：catbus 先自动识别，失败时在终端里打开一个本地页面，在浏览器里手动完成；非交互环境自动识别失败时报 `RISK_CONTROL` |
| 账密 | `catbus bilibili auth login --method password --username <手机号或邮箱> --password-stdin` | 密码只从 stdin 读取，终端里隐藏输入。同样要过极验 |
| cookie | `catbus bilibili auth login --method cookie --cookie @bili-cookie.txt` | 从 www.bilibili.com 的 DevTools → Network 复制完整的 Cookie 请求头 |

- cookie 里要有 `SESSDATA`（HttpOnly，`document.cookie` 拿不到）；写操作还要 `bili_jct`（csrf）。
- **自动续期**：扫码、短信、账密登录会保存 `refresh_token`，catbus 每天最多检查一次，需要时换新的 `SESSDATA` 并写回凭证文件。cookie 导入的账号没有 `refresh_token`，过期后要重新导入。
- **服务端登出**：`auth logout` 会同时调用 B 站的登出接口，再删除本地凭证。
- 极验自动识别用到 `@cv-cat/catbus-assets-ocr` 里的 ddddocr 模型；从源码安装时先执行 `npm run assets:ocr`。
- 没有子站点。

## 支持的命令

✓ 上游已有，◐ 上游部分支持（限制写在说明里），○ 规划中（执行时返回 `NOT_IMPLEMENTED`，退出码 4）。表里没有的命令表示 B 站没有这个概念，执行时报 `UNSUPPORTED`（退出码 2）。

### auth

| 命令 | 状态 | 说明 |
|---|---|---|
| `auth login` | ✓ | 登录，方式见上文「登录」。 |
| `auth status` | ✓ | 在线校验登录态。 |
| `auth logout` | ✓ | 登出并删除本地凭证，同时在服务端登出。 |
| `auth list` | ✓ | 本平台、本端的账号。 |
| `auth use` | ✓ | 切换当前账号。 |

### user

| 命令 | 状态 | 说明 |
|---|---|---|
| `user get` | ✓ | 用户资料。 |
| `user search` | ✓ | 搜索用户。 |
| `user items` | ✓ | 用户发布的稿件。取值：`--sort` latest / views / collects。私有选项 `--keyword`。 |
| `user collects`、`user followers`、`user following`、`user follow`、`user unfollow` | ○ | 规划中 |
| `user update` | ◐ | 修改当前账号的昵称（`--name`）、头像（`--avatar`）、签名（`--bio`）。非上游，请求按网页端个人中心补的。改昵称每次扣 6 个硬币（从没设过昵称的账号免费一次），需要确认；签名最多 70 字，改完要审核；头像只收 png / jpg，不超过 2MB。 |

### item

| 命令 | 状态 | 说明 |
|---|---|---|
| `item get` | ✓ | 稿件详情。 |
| `item search` | ✓ | 搜索稿件。取值：`--sort` general / views / latest / collects；`--type` video / article。 |
| `item related` | ✓ | 相关推荐。 |
| `item list` | ✓ | 我发布的稿件，带审核状态。 |
| `item media` | ✓ | 稿件的媒体地址。 |
| `item download` | ✓ | 下载稿件的媒体，可同时导出信息和评论（`--meta`、`--comments`）。 |
| `item like` | ✓ | 点赞。 |
| `item unlike` | ✓ | 取消点赞。 |
| `item collect` | ✓ | 收藏。私有选项 `--folder`。 |
| `item uncollect` | ✓ | 取消收藏。私有选项 `--folder`。 |
| `item publish` | ✓ | 发布稿件。必须给 `--video`、`--title`、至少一个 `--tag` 和 `--category`（取值见 `item categories`）。取值：`--visibility` public / private。支持 `--schedule` 定时发布（ISO 时间，B 站要求 2 小时后、15 天内）。`--topic <话题 ID>` 须与 `--topic-name <话题名称>` 一起提供，最多一个话题。不支持 `--image`、`--mention`、`--poi`、`--price`。私有选项 `--topic-name`、`--source`、`--dynamic`、`--allow-reprint`、`--cover43`、`--series`、`--vote-question`、`--vote-option`、`--vote-offset`。 |
| `item edit` | ✓ | 编辑已投稿件。不给 `--video` 时只改资料，按编辑页接口取原稿的分 P（`filename` + `cid`）；`--cover` 是 16:9（播放页）、`--cover43` 是 4:3（稿件列表页），缺省沿用原图；`--schedule` 改期 / `none` 取消定时，缺省沿用原稿；不给 `--visibility` 时沿用原稿的可见性。提交后进入重新审核。平台扩展。 |
| `item delete` | ◐ | 删除稿件。需要人机验证（极验点选），catbus 还不能自动通过，会报 `RISK_CONTROL`。危险操作，需要确认。 |
| `item categories` | ✓ | 稿件分类，即 `--category` 的取值。 |
| `item coin` | ✓ | 投币。平台扩展。危险操作，需要确认。 |
| `item triple` | ✓ | 一键三连。平台扩展。危险操作，需要确认。 |
| `item subtitles` | ✓ | 字幕。平台扩展。 |

### comment

| 命令 | 状态 | 说明 |
|---|---|---|
| `comment list` | ◐ | 评论列表。支持视频、专栏、纯文字 / 转发动态及图文动态；图文动态通过非上游动态详情接口获取相簿评论区 ID，没有对拍。取值：`--sort` popular / latest。 |
| `comment add` | ◐ | 发表评论。动态只支持纯文字和转发：图文动态（带图）的评论区挂在相簿上，上游没有查相簿 ID 的接口；稿件、专栏不受影响。可用 `--root` 指定根评论，`--vote <投票 ID>` 在文末附上投票页链接。 |
| `comment delete` | ◐ | 删除评论。动态只支持纯文字和转发：图文动态（带图）的评论区挂在相簿上，上游没有查相簿 ID 的接口；稿件、专栏不受影响。危险操作，需要确认。 |
| `comment pin` / `unpin` | ✓ | 置顶 / 取消置顶一级评论。平台扩展，接口 `x/v2/reply/top`；只能置顶自己管理的评论区里的一级评论，已有置顶时再置顶报 12029。 |
| `comment replies <item> <comment>` | ◐ | 视频、专栏、图文动态根评论下的可见楼中楼。`<comment>` 为 `comment list` 返回的根评论 ID。使用非上游的楼中楼及动态详情接口，没有对拍；纯文字和转发动态的楼中楼尚未验证，不支持。支持 `--limit`、`--cursor`、`--all`、jsonl 和 `--raw`。 |
| `comment like`、`comment unlike` | ○ | 规划中 |

### feed

| 命令 | 状态 | 说明 |
|---|---|---|
| `feed list` | ◐ | 推荐 / 热门 / 关注流。following 非上游：上游没有动态流接口，请求按网页端动态页补的（x/polymer/web-dynamic/v1/feed/all），没有对拍；只列关注的人的视频投稿，需要登录。取值：`--kind` recommend / hot / following。 |

### live

| 命令 | 状态 | 说明 |
|---|---|---|
| `live get` | ✓ | 直播间信息。 |
| `live list` | ◐ | 正在直播的直播间。不带 `--category` 为直播首页推荐；`--category` 取 `live categories` 的父分区或子分区 id。非上游：请求按网页端直播首页和分区页补的。 |
| `live search` | ✓ | 搜索直播。 |
| `live categories` | ✓ | 直播分类。 |
| `live listen` | ✓ | 监听弹幕、礼物、进场等事件。持续输出 jsonl。 |
| `live history` | ✓ | 最近的弹幕。 |
| `live send` | ✓ | 发弹幕，或用 `--gift` 送礼。私有选项 `--color`、`--font-size`、`--position`、`--reply-user`。送礼（`--gift`）需要确认。 |
| `live gifts` | ✓ | 礼物列表。 |
| `live media` | ✓ | 直播流地址。 |
| `live start` | ✓ | 开播。`--category` 为直播分区，取值见 `live categories`。 |
| `live stop` | ✓ | 下播。 |
| `live like`、`live rank`、`live replays` | ○ | 规划中 |

### media

| 命令 | 状态 | 说明 |
|---|---|---|
| `media upload` | ✓ | 上传媒体。 |

### folder

| 命令 | 状态 | 说明 |
|---|---|---|
| `folder list` | ◐ | 收藏夹列表。只列出用户自己创建的收藏夹，一次返回全部。 |
| `folder items` | ◐ | 收藏夹里的稿件。非上游：上游没有收藏夹内容接口，请求按网页端收藏夹页补的（x/v3/fav/resource/list），没有对拍；只列出稿件。 |
| `folder create`、`folder update`、`folder delete` | ○ | 规划中 |

### danmaku

| 命令 | 状态 | 说明 |
|---|---|---|
| `danmaku list` | ✓ | 视频弹幕。平台扩展。 |
| `danmaku send` | ✓ | 发视频弹幕。平台扩展。 |

### dynamic

| 命令 | 状态 | 说明 |
|---|---|---|
| `dynamic publish` | ✓ | 发动态。平台扩展。 |
| `dynamic delete` | ✓ | 删动态。平台扩展。危险操作，需要确认。 |

### article

| 命令 | 状态 | 说明 |
|---|---|---|
| `article publish` | ✓ | 发专栏：先存草稿，再提交。平台扩展。 |

### draft

| 命令 | 状态 | 说明 |
|---|---|---|
| `draft get` | ✓ | 专栏草稿。平台扩展。 |
| `draft delete` | ✓ | 删专栏草稿。平台扩展。危险操作，需要确认。 |

### series

| 命令 | 状态 | 说明 |
|---|---|---|
| `series list` | ◐ | 我创建的合集：id、标题、集数、链接。非上游：创作中心合集管理接口（`x2/creative/web/seasons`），只能列自己的合集。 |
| `series items` | ○ | 规划中。 |
| `series add` | ✓ | 把已发布的稿件加进合集（`x2/creative/web/season/section/episodes/add`），挂到合集的第一个小节下。平台扩展。 |
| `series sort` | ◐ | 按发布时间重排合集第一个小节里的稿件（`--order asc` 最早在前，默认；`desc` 最新在前）。非上游：`x2/creative/web/season/section/edit`，合集自己的「排序方式」开关仍需网页端设置。平台扩展。 |

### keyword

| 命令 | 状态 | 说明 |
|---|---|---|
| `keyword hot` | ◐ | 热搜词：网页端搜索框下的「bilibili 热搜」，按热度排序，`heat` 为热度值。非上游：请求按网页端补的（`x/web-interface/wbi/search/square`），最多 50 条，不含置顶词。 |
| `keyword suggest` | ○ | 规划中 |

### 整组规划中

下面这些 resource 在本平台还没有已实现的命令，执行时都返回 `NOT_IMPLEMENTED`（退出码 4）。

| resource | 命令 |
|---|---|
| `notice` | `list` `count` |
| `msg` | `list` `history` `send` `listen` `read` `revoke` `delete` |
| `history` | `list` |
| `topic` | `search` |

### 评论区投票

创建单选投票时，依次传入选项。图片投票再按同一顺序传入 PNG 或 JPEG 图片（本地文件或 URL）。命令返回投票 ID 和观众可打开的 B 站链接。

```bash
catbus bilibili vote create --title "下一张头像选哪张？" --duration 48h \
  --option "A 工牌蓝" --option "B 周末绿" --image ./blue.png --image ./green.png
catbus bilibili comment add "$BVID" "点投票选一张，票高的换头像。" --vote "$VOTE_ID"
catbus bilibili comment pin "$BVID" "$COMMENT_ID"
catbus bilibili vote get "$VOTE_ID"
```

`VOTE_ID` 取创建结果的 `data.id`，`COMMENT_ID` 取评论结果的 `data.id`。评论或置顶失败时，使用已返回的 ID 从该步重试。文字投票只需省略图片。若按发稿时间结票，把 `--duration 48h` 换为 `--ends-at` 加上发稿后 48 小时的带时区时间，如 `2030-04-03T18:00:00+08:00`。用 `vote get` 核对平台记录的截止时间、参与人数和各选项票数。

## 私有选项与平台扩展

| 命令 | 选项 | 说明 |
|---|---|---|
| `user items <user>` | `--keyword <词>` | 只看投稿里匹配关键词的 |
| `item collect` / `uncollect` | `--folder <收藏夹 id>` | 收藏进 / 移出指定收藏夹，多个用逗号分隔，取值来自 `folder list`。不给时收藏进第一个收藏夹，取消时从所有收着它的收藏夹移出 |
| `item publish` | `--source <来源>`、`--dynamic <文案>`、`--allow-reprint` | `--source` 表示转载并给出来源，不给为自制；`--dynamic` 是同步到动态的文案；默认禁止转载，`--allow-reprint` 允许 |
| `item publish` | `--vote-question <问题>`、`--vote-option <选项>`（重复 2–4 次）、`--vote-offset <秒>` | 在视频播放器中插入一张可点击的投票卡。时间从视频开头算，可含小数，默认 0。例如 `--vote-question "你选哪个？" --vote-option "薯片" --vote-option "面包" --vote-offset 15.5`。问题最多 12 个汉字，选项最多 6 个汉字。投票配置成功后才提交稿件。 |
| `item publish` / `item edit` | `--cover <图片>`、`--cover43 <图片>` | B 站封面有两套比例：`--cover` 是播放页的 16:9，`--cover43` 是稿件列表页的 4:3，各传一张；只给其中一张时另一张沿用原图（发布时为空，由平台自己截） |
| `comment add <item> <text>` | `--reply-to <评论>`、`--root <评论>` | 回复楼中楼时 `--root` 给根评论、`--reply-to` 给被回复的那条；不给 `--root` 时 `--reply-to` 就是根评论 |
| `live send <room> <text>` | `--color`、`--font-size`、`--position`、`--reply-user <用户>` | 弹幕样式同 `danmaku send`；`--reply-user` 为回复的观众（UID 或空间链接） |

| 扩展命令 | 说明 | 输出 |
|---|---|---|
| `item edit <item> [--video <文件>] [--title <标题>] [--text <简介>] [--cover <16:9 图>] [--cover43 <4:3 图>] [--tag <标签>...] [--category <分区 id>] [--visibility public\|private]` | 编辑已投稿件：换视频、改资料、换封面；提交后重新审核 | Item |
| `item coin <item> [--count 1\|2] [--like]` | 投币，默认 1 个；`--like` 同时点赞。**会真的花掉硬币**，需要确认 | `{id}` |
| `item triple <item>` | 一键三连，需要确认 | `{id}` |
| `item subtitles <item>` | 字幕：每种语言一条，带时间轴（`lines[{from to text}]`） | Subtitle[] |
| `danmaku list <item>` | 视频弹幕 | Danmaku[] |
| `danmaku send <item> <text> --offset <秒> [--color] [--font-size] [--position]` | 发视频弹幕。`--color` 为 `#RRGGBB` 或十进制，默认白色；`--font-size` 18 小 / 25 标准（默认）；`--position scroll\|top\|bottom`，默认 `scroll` | `{id}` |
| `dynamic publish --text <正文> [--image <图片>...]` | 发动态。B 站动态没有「仅自己可见」，发出去就是公开的 | `{id url}` |
| `dynamic delete <id>` | 删动态，需要确认 | `{id}` |
| `article publish --title <标题> --text <HTML> [--category] [--tag] [--summary] [--draft]` | 发专栏：先存草稿，再提交。`--text` 是 HTML；`--category` 是专栏分区 ID（数字，默认 0，catbus 没有专栏分区列表命令）；`--draft` 只存草稿、不提交。上游没有专栏封面，所以没有 `--cover` | `{id url}` |
| `draft get <id>` | 专栏草稿 | Item（`kind` 为 `article`，`status` 为 `draft`） |
| `draft delete <id>` | 删专栏草稿，需要确认 | `{id}` |

定义见 [AGENTS.md 4.7](../../AGENTS.md#47-平台扩展)。

## 参数格式

| 参数 | 接受的形式 |
|---|---|
| 稿件 `<item>` | BV 号（`BV1xx411c7mD`）、av 号（`av170001`）、纯数字 aid、视频页链接，或分享短链 `b23.tv/...` |
| 评论区（`comment list` / `add` / `delete` 的 `<item>`） | 稿件（同上）；专栏（`cv<id>` 或专栏链接 `/read/cv<id>`）；动态（动态链接 `t.bilibili.com/<id>`、`bilibili.com/opus/<id>`、`m.bilibili.com/dynamic/<id>`，17 位以上的动态 ID，或 `dyn:<id>`）。`list` 支持纯文字、转发和图文动态，`add` / `delete` 仍只支持纯文字和转发 |
| 楼中楼（`comment replies <item> <comment>`） | `<item>` 接受视频（同稿件）、专栏（`cv<id>` 或专栏链接）、图文动态（动态链接或 ID）。`<comment>` 为根评论 ID，不是某条子回复 ID |
| 用户 `<user>` | mid（数字，也可以写成 `uid:<mid>`）、空间链接 `https://space.bilibili.com/<mid>`，或 `me` |
| 直播间 `<room>` | 房间号（短号会自动换成真实房间号）、直播间链接 `https://live.bilibili.com/<房间号>`；也可以传主播（空间链接、`uid:<mid>`、`me`），自动查出他的直播间 |
| 收藏夹 `<folder>` | 收藏夹 ID、`folder list` 输出的 url（`.../favlist?fid=<id>`），或播放列表链接（`ml<id>`） |
| 动态 `<id>`（`dynamic delete`） | 动态 ID 或动态链接（`dynamic publish` 输出的 `id`、`url` 都可以） |
| 草稿 `<id>` | `article publish --draft` 返回的 `id` |

## 示例

```bash
# 扫码登录
catbus bilibili auth login

# 稿件详情、播放地址、下载
# 发布时关联一个正式话题（ID 和名称需自行查证）
catbus bilibili item publish --video ./demo.mp4 --title '示例' --tag AI --category 230 --topic 1255303 --topic-name 'AI IN ALL！'

catbus bilibili item get BV1xx411c7mD
catbus bilibili item media BV1xx411c7mD
catbus bilibili item download BV1xx411c7mD --dir ./bili

# 按播放量搜索，取 50 条；搜专栏
catbus bilibili item search 猫 --sort views --limit 50
catbus bilibili item search 猫 --type article

# 某个 UP 主播放最多的投稿，只看标题含关键词的
catbus bilibili user items "<space_url>" --sort views --keyword 教程 --all -o jsonl

# 评论（按时间排序）、字幕
catbus bilibili comment list BV1xx411c7mD --sort latest --limit 100 -o jsonl
catbus bilibili comment replies BV1xx411c7mD <根评论ID> --limit 100 -o jsonl
catbus bilibili comment replies BV1xx411c7mD <根评论ID> --cursor '<page.cursor>' --all
catbus bilibili comment replies cv<专栏ID> <根评论ID> --all -o jsonl
catbus bilibili comment list 'https://www.bilibili.com/opus/<图文动态ID>'
catbus bilibili comment replies 'https://www.bilibili.com/opus/<图文动态ID>' <根评论ID> --all -o jsonl
catbus bilibili item subtitles BV1xx411c7mD

# 直播：按主播找直播间并监听 10 分钟
catbus bilibili live listen "<space_url>" --duration 10m > live.jsonl

# 投币（危险操作，非交互环境要加 -y）
catbus bilibili item coin BV1xx411c7mD --count 1 --like -y
```

## 已知限制

- **`comment replies` 支持视频、专栏和图文动态的可见楼中楼**：每页请求 10 条，默认只取一页；`--limit` 可跨页或截在页中，续读时原样传回 `page.cursor`。`parent_id` 保留直接被回复的评论 ID，可能指向另一条子回复；`--raw` 保留 `root` / `parent`。`comment list --raw` 的 `replies` 只是少量预览，列表不保证覆盖已删除或隐藏回复。
- **读取图文动态需要解析相簿评论区**：动态详情的 `basic.comment_type=11`、`comment_id_str` 才是请求用的类型和 oid，不能直接拿动态 ID 请求；输出 `item_id` 仍为动态 ID，同一命令翻页时只取一次详情。2026-10-20 已只读验证图文动态主评论、2 条楼中楼及直接父 ID；视频和专栏各验证前两页（10 条 + 5 条）。图文动态跨页由假数据离线测试覆盖。纯文字和转发动态的楼中楼尚未验证，返回 `UNSUPPORTED`。
- **`danmaku list` 不完整**：上游 bug，分段请求固定带着 `ps=0&pe=120000`。6 分钟以内的视频**只返回前 2 分钟的弹幕，而且不报错**；超过 6 分钟的视频报 `UPSTREAM`（HTTP 404）。修复已提给上游，集成前不要依赖这条命令做完整统计。
- **`item delete` 过不了人机验证**：撤稿需要极验点选，验证码参数从哪里申请上游没写，catbus 还不能自动通过，会报 `RISK_CONTROL`。请在网页端撤稿。
- **动态评论写操作仍只支持纯文字和转发动态**：`comment add` / `delete` 未扩展到图文动态。视频 / 专栏动态请直接传 BV / cv 号；opus 链接中的专栏不自动识别成 cv 号。
- **`user get` 没有计数**：`stats.followers / following / items / likes` 恒为 null，上游只有不含计数的用户信息接口。`item list` 的 `author.name` 也是空的。
- **`folder items` 不是上游能力**：请求按网页端收藏夹页补的，没有对拍，只列出稿件。
- **还没真机验证**：`item coin` / `triple` / `publish`、`dynamic publish` / `delete`、`article publish`（正式提交）、`live send` / `start` / `stop`、`live listen`、`item download`。已验证：点赞、收藏、评论的增删、`danmaku send`、专栏草稿的存取删。
- B 站笔记不提供，见 [AGENTS.md 4.12](../../AGENTS.md#412-不提供的能力)。
