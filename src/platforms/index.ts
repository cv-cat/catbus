import type { Platform } from '../core/registry.js'
import baijia from './baijia/index.js'
import bilibili from './bilibili/index.js'
import discord from './discord/index.js'
import douyin from './douyin/index.js'
import jimeng from './jimeng/index.js'
import jd from './jd/index.js'
import kuaishou from './kuaishou/index.js'
import maoyan from './maoyan/index.js'
import mteam from './mteam/index.js'
import taobao from './taobao/index.js'
import tiktok from './tiktok/index.js'
import rail12306 from './12306/index.js'
import weibo from './weibo/index.js'
import x from './x/index.js'
import xhs from './xhs/index.js'
import toutiao from './toutiao/index.js'
import xianyu from './xianyu/index.js'
import zhihu from './zhihu/index.js'
import youtube from './youtube/index.js'

/** 注册表：平台声明只含元数据，handler 按需懒加载。顺序即帮助和文档里的列顺序。 */
export const PLATFORMS: Platform[] = [xhs, douyin, tiktok, bilibili, kuaishou, weibo, xianyu, taobao, jd, x, youtube, rail12306, baijia, toutiao, zhihu, jimeng, maoyan, mteam, discord]

const byName = new Map(PLATFORMS.flatMap((p) => [p.id, ...p.aliases].map((n) => [n, p] as const)))

/** 按规范 id 或别名查找平台。 */
export function findPlatform(name: string): Platform | undefined {
  return byName.get(name.toLowerCase())
}
