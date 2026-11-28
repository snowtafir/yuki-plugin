import JSON from 'json5';
import lodash from 'lodash';
import moment from 'moment';
import { Messages, Redis, EventType, Segment } from 'yunzaijs';
import { BiliQuery } from '@src/models/bilibili/bilibili.main.query';
import { BiliTask } from '@src/models/bilibili/bilibili.main.task';
import Config from '@src/utils/config';
import { _paths } from '@src/utils/paths';
import { BilibiliWebDataFetcher } from '@src/models/bilibili/bilibili.main.get.web.data';
import { BiliVideo } from '@src/models/bilibili/bilibili.main.video';
import BiliCookieManager from '@src/models/bilibili/bilibili.risk.cookie';
import * as tough from 'tough-cookie';

declare const logger: any;

const message = new Messages('message');

let biliPushData = Config.getConfigData('config', 'bilibili', 'push');
let biliConfigData = Config.getConfigData('config', 'bilibili', 'config');

/** 推送任务 函数 */
async function biliNewPushTask(e?: EventType) {
  await new BiliTask(e).runTask();
}

/**B站动态推送 */
message.use(
  async e => {
    await biliNewPushTask(e);
  },
  [/^(#|\/)(yuki|优纪)?执行(b站|B站|bili|bilibili|哔哩|哔哩哔哩)任务$/]
);

/** 添加B站动态订阅 */
message.use(
  async e => {
    if (!e.isMaster) {
      e.reply('未取得bot主人身份，无权限添加B站动态订阅');
    } else {
      // 从消息中提取UID
      const uid = e.msg
        .replace(/^(#|\/)(yuki|优纪)?(订阅|添加|add|ADD)(b站|B站|bili|bilibili|哔哩|哔哩哔哩)推送\s*(视频\s*|图文\s*|文章\s*|转发\s*|直播\s*)*/g, '')
        .trim()
        .replace(/^(uid|UID)?(:|：)?/g, '');
      if (!uid) {
        e.reply(`请在指令末尾指定订阅的B站up主的UID！`);
        return true;
      }

      // 获取或初始化推送数据
      let subData: {
        group?: {
          [chatId: string]: {
            bot_id: string;
            uid: string;
            name: string;
            type: string[];
          }[];
        };
        private?: {
          [chatId: string]: {
            bot_id: string;
            uid: string;
            name: string;
            type: string[];
          }[];
        };
      } = biliPushData || { group: {}, private: {} };

      // 根据聊天类型初始化数据
      let chatType = e.isGroup ? 'group' : 'private';
      let chatId = e.isGroup ? e.group_id : e.user_id;

      // 初始化群组或私聊数据
      if (!subData[chatType][chatId]) {
        subData[chatType][chatId] = [];
      }

      // 检查该 uid 是否已存在
      const upData = subData[chatType][chatId].find(item => item.uid === uid);

      if (upData) {
        // 更新推送类型
        upData.type = BiliQuery.typeHandle(upData, e.msg, 'add');
        biliPushData = subData;
        Config.saveConfig('config', 'bilibili', 'push', subData);
        e.reply(`修改b站推送动态类型成功~\n${upData.name}：${uid}`);
        return;
      }

      // 获取 Bilibili 动态信息
      const res = await new BilibiliWebDataFetcher(e).getBiliDynamicListDataByUid(uid);

      if (res?.statusText !== 'OK') {
        e.reply('出了点网络问题，等会再试试吧~');
        return false;
      }

      const { code, data } = res.data || {};

      if (code === -352) {
        e.reply(`遭遇风控，该uid的主页空间动态内容检查失败~\n请检查Cookie配置后再试~\n将跳过校验并保存订阅，请自行检查uid是否正确。`);
        logger.mark(`yuki-plugin addDynamicSub Failed：${JSON.stringify(res.data)}`);
      }
      const { has_more, items } = data || {};

      let infoName: string = '';
      if (code === 0 && has_more === false) {
        e.reply(`检测到该uid的主页空间动态内容为空，\n执行uid：${uid} 校验...`);

        const resp = await new BilibiliWebDataFetcher(e).getBilibiUserInfoByUid(uid);

        if (resp?.statusText !== 'OK') {
          e.reply('出了点网络问题，发起uid校验失败，等会再试试吧~');
          return false;
        }

        const { code, data } = resp.data || {};

        if (code === -400) {
          e.reply('发起uid检验请求错误~\n将跳过校验并保存订阅，请自行检查uid是否正确。');
        } else if (code === -403) {
          e.reply('可能是Cookie过期或api参数错误，\n访问权限不足，发起uid检验失败。\n将跳过校验并保存订阅，请自行检查uid是否正确。');
        } else if (code === -404) {
          e.reply(`经过校验，该用户不存在，\n输入的uid： ${uid} 无效。订阅失败。`);
          return false;
        } else {
          infoName = data?.name;
          e.reply(`昵称：${infoName} \nuid：${uid} 校验成功！`);
        }
      }

      let name: string | number = '';
      if (Array.isArray(items)) {
        if (items.length > 0) {
          name = items[0].modules?.module_author?.name || uid;
        }
      } else if (infoName) {
        name = infoName;
      } else {
        name = uid;
      }

      // 添加新的推送数据
      subData[chatType][chatId].push({
        bot_id: e.self_id, // 使用 bot_id， 对应 e_self_id
        uid,
        name: name,
        type: BiliQuery.typeHandle({ uid, name }, e.msg, 'add')
      });

      biliPushData = subData;
      Config.saveConfig('config', 'bilibili', 'push', subData);
      e.reply(`添加b站推送成功~\n${name}：${uid}`);
    }
  },
  [/^(#|\/)(yuki|优纪)?(订阅|添加|add|ADD)(b站|B站|bili|bilibili|哔哩|哔哩哔哩)推送\s*(视频\s*|图文\s*|文章\s*|转发\s*|直播\s*)*.*$/]
);

/** 删除B站动态订阅 */
message.use(
  async e => {
    if (!e.isMaster) {
      e.reply('未取得bot主人身份，无权限删除B站动态订阅');
    } else {
      // 提取用户输入的UID
      const uid = e.msg
        .replace(/^(#|\/)(yuki|优纪)?(取消|删除|del|DEL)(b站|B站|bili|bilibili|哔哩|哔哩哔哩)推送\s*(视频\s*|图文\s*|文章\s*|转发\s*|直播\s*)*/g, '')
        .trim()
        .replace(/^(uid|UID)?(:|：)?/g, '');
      if (!uid) {
        e.reply(`请在指令末尾指定订阅的B站up主的UID！`);
        return;
      }

      // 获取或初始化B站推送数据
      let subData: {
        group?: {
          [chatId: string]: {
            bot_id: string;
            uid: string;
            name: string;
            type: string[];
          }[];
        };
        private?: {
          [chatId: string]: {
            bot_id: string;
            uid: string;
            name: string;
            type: string[];
          }[];
        };
      } = Config.getConfigData('config', 'bilibili', 'push') || { group: {}, private: {} };

      // 根据聊天类型初始化数据
      let chatType = e.isGroup ? 'group' : 'private';
      let chatId = e.isGroup ? e.group_id : e.user_id;

      // 初始化群组或私聊数据
      if (!subData[chatType][chatId]) {
        subData[chatType][chatId] = [];
      }

      // 查找指定UID的订阅数据
      const upData = subData[chatType][chatId].find((item: { uid: string }) => item.uid == uid);
      if (!upData) {
        e.reply(`订阅列表中没有找到该UID~\n${uid}可能是无效的`);
        return;
      }

      // 处理订阅类型
      const newType = BiliQuery.typeHandle(upData, e.msg, 'del');
      let isDel = false;

      if (newType.length) {
        // 更新订阅类型
        subData[chatType][chatId] = subData[chatType][chatId].map(item => {
          if (item.uid == uid) {
            item.type = newType;
          }
          return item;
        });
      } else {
        // 删除订阅
        isDel = true;
        subData[chatType][chatId] = subData[chatType][chatId].filter(item => item.uid !== uid);
      }

      // 保存更新后的数据
      //biliPushData = subData;
      Config.saveConfig('config', 'bilibili', 'push', subData);

      // 回复用户操作结果
      e.reply(`${isDel ? '删除' : '修改'}b站推送成功~\n${uid}`);
    }
  },
  [/^(#|\/)(yuki|优纪)?(取消|删除|del|DEL)(b站|B站|bili|bilibili|哔哩|哔哩哔哩)推送\s*(视频\s*|图文\s*|文章\s*|转发\s*|直播\s*)*.*$/]
);

/** 扫码登录B站 */
message.use(
  async e => {
    if (!e.isMaster) {
      e.reply('未取得bot主人身份，无权限配置B站登录ck');
    } else {
      await BiliCookieManager.biliLogin(e);
    }
  },
  [/^(#|\/)(yuki|优纪)?(扫码|添加|ADD|add)(b站|B站|bili|bilibili|哔哩|哔哩哔哩)登录$/]
);

/** 删除登陆的B站ck */
message.use(
  async e => {
    if (e.isMaster) {
      await BiliCookieManager.exitBiliLogin(e);
      await Redis.set('Yz:yuki:bili:loginCookie', '', { EX: 3600 * 24 * 180 });
      e.reply(`扫码登陆的B站cookie已删除~`);
    } else {
      e.reply('未取得bot主人身份，无权限删除B站登录ck');
    }
  },
  [/^(#|\/)(yuki|优纪)?(取消|删除|del|DEL)(b站|B站|bili|bilibili|哔哩|哔哩哔哩)登录$/]
);

/** 显示我的B站登录信息 */
message.use(
  async e => {
    if (e.isMaster) {
      await BiliCookieManager.checkBiliLogin(e);
    } else {
      e.reply('未取得bot主人身份，无权限查看B站登录状态');
    }
  },
  [/^(#|\/)(yuki|优纪)?我的(b站|B站|bili|bilibili|哔哩|哔哩哔哩)登录$/]
);

/** 手动绑定本地获取的B站cookie */
message.use(
  async e => {
    if (e.isMaster) {
      if (!e.isPrivate) {
        await e.reply('请注意账号安全，请手动撤回发送的cookie，并私聊进行添加绑定！');
      } else {
        let localBiliCookie = e.msg
          .replace(/^(#|\/)(yuki|优纪)?(绑定|添加|ADD|add)(b站|B站|bili|bilibili|哔哩|哔哩哔哩)本地(ck|CK|cookie|COOKIE)(:|：)?/g, '')
          .trim();

        let param: any = {};
        localBiliCookie.split(';').forEach(v => {
          // 处理分割特殊cookie_token
          let tmp = lodash.trim(v).replace('=', '$').split('$');
          param[tmp[0]] = tmp[1];
        });

        if (!param.buvid3 || !param._uuid || !param.buvid4 || !param.DedeUserID) {
          await e.reply('发送的cookie字段缺失\n请添加完整cookie\n获取方法查看仓库主页。');

          const missingCookies: string[] = [];
          if (!param.buvid3 || param.buvid3.length === 0) {
            missingCookies.push('buvid3');
          }
          if (!param.buvid4 || param.buvid4.length === 0) {
            missingCookies.push('buvid4');
          }
          if (!param._uuid || param._uuid.length === 0) {
            missingCookies.push('_uuid');
          }
          if (!param.DedeUserID || param.DedeUserID.length === 0) {
            missingCookies.push('DedeUserID');
          }

          if (missingCookies.length > 0) {
            await e.reply(`当前缺失字段：\n${missingCookies.join('\n')}`);
          }
          return;
        }

        //筛选ck
        localBiliCookie = await BiliCookieManager.readSavedCookieItems(
          localBiliCookie,
          ['buvid3', 'buvid4', '_uuid', 'SESSDATA', 'DedeUserID', 'DedeUserID__ckMd5', 'bili_jct', 'b_nut', 'b_lsid', 'buvid_fp', 'sid'],
          false
        );

        await BiliCookieManager.saveLocalBiliCk(localBiliCookie);

        logger.mark(`${e.logFnc} 保存B站cookie成功 [UID:${param.DedeUserID}]`);

        let uidMsg = [`好耶~绑定B站cookie成功：\n${param.DedeUserID}`];

        await e.reply(uidMsg);

        const result = await BiliCookieManager.postGateway(localBiliCookie); //激活ck

        const { code, data } = await result.data; // 解析校验结果

        switch (code) {
          case 0:
            global?.logger?.mark(`优纪插件：绑定localCK，Gateway校验成功：${JSON.stringify(data)}`);
            break;
          default:
            global?.logger?.mark(`优纪插件：绑定localCK，Gateway校验失败：${JSON.stringify(data)}`);
            break;
        }
      }
    } else {
      e.reply('未取得bot主人身份，无权限配置B站登录ck');
    }
  },
  [/^^(#|\/)(yuki|优纪)?(绑定|添加|ADD|add)(b站|B站|bili|bilibili|哔哩|哔哩哔哩)本地(ck|CK|cookie|COOKIE)(:|：)?.*$/]
);

/** 删除绑定的本地B站ck */
message.use(
  async e => {
    if (e.isMaster) {
      await BiliCookieManager.saveLocalBiliCk('');
      await e.reply(`手动绑定的B站ck已删除~`);
    } else {
      e.reply('未取得bot主人身份，无权限删除B站登录ck');
    }
  },
  [/^(#|\/)(yuki|优纪)?(取消|删除|del|DEL)(b站|B站|bili|bilibili|哔哩|哔哩哔哩)本地(ck|CK|cookie|COOKIE)$/]
);

/** 当前正在使用的本地B站ck */
message.use(
  async e => {
    if (e.isGroup) {
      await e.reply('注意账号安全，请私聊查看叭');
    } else {
      if (e.isMaster) {
        let { cookie, mark } = await BiliCookieManager.readSyncCookie();
        if (mark === 'localCk') {
          e.reply(`当前使用本地获取的B站cookie：`);
          e.reply(`${cookie}`);
        } else if (mark === 'loginCk') {
          let ck: string = '';
          if (cookie instanceof tough.CookieJar) {
            ck = await new Promise<string>((resolve, reject) => {
              cookie.getCookieString('.bilibili.com', (err, cookieString) => {
                if (err) reject(err);
                else resolve(cookieString || '');
              });
            });
          }
          e.reply(`当前使用扫码登录的B站cookie：`);
          e.reply(`${ck}`);
        } else if (mark === 'tempCk') {
          let ck: string = '';
          if (cookie instanceof tough.CookieJar) {
            ck = await new Promise<string>((resolve, reject) => {
              cookie.getCookieString('.bilibili.com', (err, cookieString) => {
                if (err) reject(err);
                else resolve(cookieString || '');
              });
            });
          }
          e.reply(`当前使用自动获取的临时B站cookie：`);
          e.reply(`${ck}`);
        }
      } else {
        e.reply('未取得bot主人身份，无权限查看当前使用的B站cookie');
      }
    }
  },
  [/^(#|\/)(yuki|优纪)?我的(b站|B站|bili|bilibili|哔哩|哔哩哔哩)(ck|CK|cookie|COOKIE)$/]
);

/** 删除并刷新redis缓存的临时B站ck */
message.use(
  async e => {
    try {
      const newTempCk = await BiliCookieManager.getNewTempCk();
      if (newTempCk) {
        const result = await BiliCookieManager.postGateway(newTempCk);

        const data = await result.data; // 解析校验结果

        if (data?.code !== 0) {
          logger?.error(`优纪插件：tempCK，Gateway校验失败：${JSON.stringify(data)}`);
        } else if (data?.code === 0) {
          logger?.mark(`优纪插件：tempCK，Gateway校验成功：${JSON.stringify(data)}`);
        }
        e.reply(
          `~yuki-plugin:\n临时b站ck刷新成功~❤~\n接下来如果获取动态失败，请重启bot(手动或发送指令 #重启)刷新状态~\n如果重启续仍不可用，请考虑 #优纪添加b站登录 吧~`
        );
      } else {
        e.reply(`~yuki-plugin:\n临时b站ck刷新失败X﹏X\n请重启bot(手动或发送指令 #重启)后重试`);
      }
    } catch (error) {
      e.reply(`~yuki-plugin:\n临时b站ck刷新失败X﹏X\n请重启bot(手动或发送指令 #重启)后重试`);
      global?.logger?.mark(`优纪插件：B站临时ck刷新error：${error}`);
    }
  },
  [/^(#|\/)(yuki|优纪)?刷新(b站|B站|bili|bilibili|哔哩|哔哩哔哩)临时(ck|CK|cookie|COOKIE)$/]
);

/** 订阅的全部b站推送列表 */
message.use(
  async e => {
    if (!e.isMaster) {
      e.reply('未取得bot主人身份，无权限查看Bot的全部B站订阅列表');
    } else {
      let subData: {
        group?: {
          [chatId: string]: {
            bot_id: string;
            uid: string;
            name: string;
            type: string[];
          }[];
        };
        private?: {
          [chatId: string]: {
            bot_id: string;
            uid: string;
            name: string;
            type: string[];
          }[];
        };
      } = Config.getConfigData('config', 'bilibili', 'push') || { group: {}, private: {} };

      // 如果聊天ID没有订阅数据，则删除该聊天ID
      for (let chatType in subData) {
        if (subData.hasOwnProperty(chatType)) {
          subData[chatType] = Object.keys(subData[chatType]).reduce((nonEmptyData, chatId) => {
            if (subData[chatType][chatId].length > 0) {
              nonEmptyData[chatId] = subData[chatType][chatId];
            }
            return nonEmptyData;
          }, {});
        }
      }

      const messages: string[] = [];

      const typeMap = {
        DYNAMIC_TYPE_AV: '视频',
        DYNAMIC_TYPE_WORD: '图文',
        DYNAMIC_TYPE_DRAW: '图文',
        DYNAMIC_TYPE_ARTICLE: '文章',
        DYNAMIC_TYPE_FORWARD: '转发',
        DYNAMIC_TYPE_LIVE_RCMD: '直播'
      };

      // 处理群组订阅
      if (subData.group && Object.keys(subData.group).length > 0) {
        messages.push('\n>>>>>>群组B站订阅<<<<<<');
        Object.keys(subData.group).forEach(groupId => {
          messages.push(`\n<群组${groupId}>：`);
          if (subData.group) {
            subData.group[groupId].forEach((item: { type: any[]; uid: any; name: any }) => {
              const types = new Set();

              if (item.type && item.type.length) {
                item.type.forEach((typeItem: string | number) => {
                  if (typeMap[typeItem]) {
                    types.add(typeMap[typeItem]);
                  }
                });
              }

              messages.push(`${item.uid}：${item.name}  ${types.size ? `[${Array.from(types).join('、')}]` : ' [全部动态]'}`);
            });
          }
        });
      } else {
        messages.push('\n>>>>>>群组B站订阅<<<<<<\n当前没有任何群组订阅数据~');
      }

      // 处理私聊订阅
      if (subData.private && Object.keys(subData.private).length > 0) {
        messages.push('\n>>>>>>私聊B站订阅<<<<<<');
        Object.keys(subData.private).forEach(userId => {
          messages.push(`\n<用户${userId}>：`);
          if (subData.private) {
            subData.private[userId].forEach((item: { type: any[]; uid: any; name: any }) => {
              const types = new Set();

              if (item.type && item.type.length) {
                item.type.forEach((typeItem: string | number) => {
                  if (typeMap[typeItem]) {
                    types.add(typeMap[typeItem]);
                  }
                });
              }

              messages.push(`${item.uid}：${item.name}  ${types.size ? `[${Array.from(types).join('、')}]` : ' [全部动态]'}`);
            });
          }
        });
      } else {
        messages.push('\n>>>>>>私聊B站订阅<<<<<<\n当前没有任何私聊订阅数据~');
      }

      e.reply(`推送列表如下：\n${messages.join('\n')}`);
    }
  },
  [/^(#|\/)(yuki|优纪)?(b站|B站|bili|bilibili|哔哩|哔哩哔哩)全部(推送|动态|订阅)列表$/]
);

/** 单独群聊或私聊的订阅的b站推送列表 */
message.use(
  async e => {
    let subData: {
      group?: {
        [chatId: string]: {
          bot_id: string;
          uid: string;
          name: string;
          type: string[];
        }[];
      };
      private?: {
        [chatId: string]: {
          bot_id: string;
          uid: string;
          name: string;
          type: string[];
        }[];
      };
    } = Config.getConfigData('config', 'bilibili', 'push') || { group: {}, private: {} };

    // 如果聊天ID没有订阅数据，则删除该聊天ID
    for (let chatType in subData) {
      if (subData.hasOwnProperty(chatType)) {
        subData[chatType] = Object.keys(subData[chatType]).reduce((nonEmptyData, chatId) => {
          if (subData[chatType][chatId].length > 0) {
            nonEmptyData[chatId] = subData[chatType][chatId];
          }
          return nonEmptyData;
        }, {});
      }
    }

    const messages: string[] = [];

    const typeMap = {
      DYNAMIC_TYPE_AV: '视频',
      DYNAMIC_TYPE_WORD: '图文',
      DYNAMIC_TYPE_DRAW: '图文',
      DYNAMIC_TYPE_ARTICLE: '文章',
      DYNAMIC_TYPE_FORWARD: '转发',
      DYNAMIC_TYPE_LIVE_RCMD: '直播'
    };

    // 根据聊天类型初始化数据
    let chatType = e.isGroup ? 'group' : 'private';
    let chatId = e.isGroup ? e.group_id : e.user_id;

    if (!subData[chatType][chatId]) {
      subData[chatType][chatId] = [];
    }

    subData[chatType][chatId].forEach((item: { type: any[]; uid: any; name: any }) => {
      const types = new Set();

      if (item.type && item.type.length) {
        item.type.forEach((typeItem: string | number) => {
          if (typeMap[typeItem]) {
            types.add(typeMap[typeItem]);
          }
        });
      }

      messages.push(`${item.uid}：${item.name}  ${types.size ? `[${Array.from(types).join('、')}]` : ' [全部动态]'}`);
    });

    e.reply(`推送列表如下：\n${messages.join('\n')}`);
  },
  [/^(#|\/)(yuki|优纪)?(b站|B站|bili|bilibili|哔哩|哔哩哔哩)(推送|动态|订阅)列表$/]
);

/**通过uid获取up主信息 */
message.use(
  async e => {
    let uid = e.msg.replace(/^(#|\/)(yuki|优纪)?(b站|B站|bili|bilibili|哔哩|哔哩哔哩)(up|UP)主(uid|UID)(:|：)?/g, '').trim();

    const res = await new BilibiliWebDataFetcher(e).getBilibiUserInfoByUid(uid);

    if (res?.statusText !== 'OK') {
      e.reply('诶嘿，出了点网络问题，等会再试试吧~');
      return;
    }

    const { code, data } = res.data || {};

    if (code === -400) {
      e.reply('获取请求错误~');
      return;
    } else if (code === -403) {
      e.reply('可能是Cookie过期或api参数错误，\n访问权限不足，获取失败。');
      return;
    } else if (code === -404) {
      e.reply('用户不存在，输入的uid无效。');
      return;
    }
    const message = [`--------------------`, `\n昵称：${data?.name}`, `\n性别：${data?.sex}`, `\n等级：${data?.level}`, `\n--------------------`];

    if (data.live_room) {
      message.push(
        `\n>>>>>直播间信息<<<<<`,
        `\n标题：${data?.live_room?.title}`,
        `\n房间：${data?.live_room?.roomid}`,
        `\n状态：${data?.live_room?.liveStatus ? '直播中' : '未开播'}`,
        `\n观看人数：${data?.live_room?.watched_show?.num}`
      );
      e.reply(`直播链接：${data?.live_room?.url}`);
    }
    e.reply(message);
  },
  [/^(#|\/)(yuki|优纪)?(b站|B站|bili|bilibili|哔哩|哔哩哔哩)(up|UP)主(uid|UID)(:|：)?.*$/]
);

/** 根据名称搜索up的uid*/
message.use(
  async e => {
    let keyword = e.msg.replace(/^(#|\/)(yuki|优纪)?(b站|B站|bili|bilibili|哔哩|哔哩哔哩)(up|UP)主昵称(:|：)?/g, '').trim();

    const res = await new BilibiliWebDataFetcher(e).searchBiliUserInfoByKeyword(keyword);

    if (res?.statusText !== 'OK') {
      e.reply('诶嘿，出了点网络问题，等会再试试吧~');
      return;
    }

    const { code, data } = (await res.data) || {};

    if (code === -400) {
      e.reply('搜索请求错误~');
      return;
    } else if (code === -412) {
      e.reply('未配置可用Cookie，请求被拦截，请配置Cookie后再试吧~');
      return;
    }
    if (!data.result) {
      e.reply('哦豁~没有搜索到该关键词相关的up主信息，请换个关键词试试吧~');
      return;
    }
    if (!Array.isArray(data.result) || !data.result.every(item => typeof item === 'object' && 'uname' in item && 'mid' in item && 'fans' in item)) {
      e.reply('哦豁~数据格式有误，请检查后重试！');
      return;
    }

    const messages: string[] = [];

    for (let index = 0; index < Math.min(data.result.length, 5); index++) {
      const item: { uname: string; mid: number; fans: number } = data.result[index];
      messages.push(`${item.uname}\nUID：${item.mid}\n粉丝数：${item.fans}${index < 4 ? '\n' : ''}`);
    }

    e.reply(messages.join('\n'));
  },
  [/^(#|\/)(yuki|优纪)?(b站|B站|bili|bilibili|哔哩|哔哩哔哩)(up|UP)主昵称(:|：)?.*$/]
);

/** 根据名称搜索up的uid*/
message.use(
  async e => {
    const videoConfigData = Config.getUserConfig('bilibili', 'config');
    let parseVideoLink = !!videoConfigData?.parseVideoLink === false ? false : true;
    if (parseVideoLink === false) {
      logger?.info(`优纪B站视频链接解析配置文件已设置关闭，解析终止。`);
      return false;
    }
    const fetcher = new BilibiliWebDataFetcher(e);
    const video = new BiliVideo(fetcher);
    /**B站app转发动态消息为QQ小程序卡片解析*/
    const cardUrlMatch = e.msg.match(/"qqdocurl"\s*:\s*"([^"]+)"/);
    const videoMessage = (cardUrlMatch?.[1] ?? e.msg).replace(/\\+\//g, '/');

    const shortLinkMatch = videoMessage.match(/b23\.tv\/([a-zA-Z0-9]+)/i);
    const videoUrlMatch = videoMessage.match(/bilibili\.com\/video\/(BV[a-zA-Z0-9]{10}|av\d+)/i);
    const bvMatch = videoMessage.match(/(?<![a-zA-Z0-9/])(BV[a-zA-Z0-9]{10})(?![a-zA-Z0-9])/);
    const avMatch = videoMessage.match(/(?<![a-zA-Z0-9/])av(\d+)(?![a-zA-Z0-9])/i);

    let videoID: { aid?: number; bvid?: string } | undefined;
    if (shortLinkMatch) {
      const bvidStr = await fetcher.getBVIDByShortUrl(shortLinkMatch[1]);
      if (bvidStr === false) {
        e.reply('遭遇风控或意外，短链解析失败，无法获取BVID~');
        return;
      }
      videoID = { bvid: bvidStr };
    } else if (videoUrlMatch) {
      const urlVideoId = videoUrlMatch[1];
      videoID = /^av/i.test(urlVideoId) ? { aid: Number(urlVideoId.slice(2)) } : { bvid: urlVideoId.replace(/^bv/i, 'BV') };
    } else if (bvMatch) {
      videoID = { bvid: bvMatch[1] };
    } else if (avMatch) {
      videoID = { aid: Number(avMatch[1]) };
    } else {
      e.reply('未识别到有效的B站视频链接~');
      return;
    }

    logger?.info(`优纪B站视频解析：${videoID.bvid ? `bvid=${videoID.bvid}` : `aid=${videoID.aid}`}`);
    e.reply('优纪酱解析中，请稍后~');
    const res = await fetcher.getBiliVideoInfoByAid_BV(videoID);
    if (res?.statusText !== 'OK') {
      e.reply('诶嘿，出了点网络问题，等会再试试吧~');
      return;
    }

    const { code, data } = (await res.data) || {};

    if (code === -400) {
      e.reply('视频解析请求错误~');
      return;
    } else if (code === -403) {
      e.reply(`权限不足，视频解析失败。`);
      return;
    } else if (code === -404) {
      e.reply('解析的视频不存在。');
      return;
    } else if (code === 62002) {
      e.reply('解析的视频稿件不可见。');
      return;
    } else if (code === 62004) {
      e.reply('解析的视频稿件审核中。');
      return;
    } else if (code === 62012) {
      e.reply('解析的视频稿件仅up主可见。');
      return;
    } else if (code === 0) {
      const textMessage = [
        `${data?.title}\n`,
        Segment.image(data.pic),
        `\nbvid：${data?.bvid}`,
        `\n--------------------`,
        `\n分区：${data?.tname_v2} (${data?.tname})`,
        `\n投稿：${moment(data?.ctime * 1000).format('YYYY年MM月DD日 HH:mm:ss')}`,
        `\n发布：${moment(data?.pubdate * 1000).format('YYYY年MM月DD日 HH:mm:ss')}`,
        `\n时长：${BiliVideo.formatDuration(data?.duration)}`,
        `\n创作：${data?.copyright === 1 ? '原创' : '转载'}`,
        `\n--------------------`,
        `\nUP主：${data?.owner?.name}`,
        `\nUID：${data?.owner?.mid}`,
        //`\n作者头像：${Segment.image(data?.owner?.face)}`,
        `\n--------------------`,
        `\n视频简介：`,
        `\n${data?.desc}`,
        `\n--------------------`,
        `\n${BiliVideo.formatNumber(data?.stat?.view)}播放 • ${BiliVideo.formatNumber(data?.stat?.danmaku)}弹幕 • ${BiliVideo.formatNumber(data?.stat?.reply)}评论 `,
        `\n${BiliVideo.formatNumber(data?.stat?.like)}点赞 • ${BiliVideo.formatNumber(data?.stat?.coin)}投币 • ${BiliVideo.formatNumber(data?.stat?.favorite)}收藏`,
        `\n${BiliVideo.formatNumber(data?.stat?.share)}分享`,
        `\n--------------------`,
        `\n链接：b23.tv/${data?.bvid}`
      ];

      const isTextMode = videoConfigData?.pushMsgMode === 0 || videoConfigData?.pushMsgMode === false || videoConfigData?.pushMsgMode === '0';
      if (isTextMode) {
        e.reply(textMessage);
        return;
      }

      try {
        const images = await video.renderCard(data, videoConfigData);
        await e.reply(images.map(img => Segment.image(img)));
      } catch (err) {
        logger?.error?.('优纪B站视频解析：图片卡片渲染或发送失败，已回退文字模式', err);
        e.reply(textMessage);
      }
    }
  },
  [/(?:b23\.tv|bilibili\.com\/video|(?<![a-zA-Z0-9/])(?:BV[a-zA-Z0-9]{10}|av\d+)(?![a-zA-Z0-9]))/i]
);

export const YukiBli = message.ok;
