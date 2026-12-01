import { z } from "zod";
import { ShardsShardMediaSchema } from "./shared";

/** 模型语义协议的显式定义；不导入领域指令或运行时注册表。 */
export const NetspaceSemantics = {
  "hacking.hack": z
    .strictObject({
      program: z
        .string()
        .min(1)
        .max(40)
        .describe("程序芯片：接入仓已插装的程序 id 或名字；现场临时改写的街头小脚本写简短中文说明"),
      target: z.string().min(1).max(40).describe("对谁或什么设备放"),
      npc: z.string().min(1).describe("目标有人物卡时写卡的 id；先过个人黑冰与链路裁决").optional(),
      iceBreached: z
        .boolean()
        .describe("本轮是否同步捅穿了目标的个人黑冰/防火墙并建立立足点（true 时写入已破冰记录）")
        .optional(),
    })
    .describe(
      "电子战快速破解：须装有完好网络接入仓，目标须具备可接入的电子义体/联网接口且无线未被物理离线或气隙隔断；调用目录程序须已插装对应程序芯片；终极神经接管类（自我了断、赛博精神病、系统崩溃）须先捅穿目标个人黑冰建立立足点。上传按程序算力档位累计接入仓与神经热负荷，过热临界硬发会反烧大脑造成神经创伤。黑墙攻击还须完好黑墙原型接入仓。终极类不自动扣人性",
    ),
  "hacking.breach": z
    .strictObject({
      network: z.string().min(1).max(30).describe("入侵的是哪个网络，比如「漩涡帮仓库的内网」"),
      via: z.string().min(1).max(30).describe("从哪里接进去：接入点、终端、对方的义体").optional(),
      gains: z
        .array(z.enum(["doors", "cameras", "turrets", "data", "alarms"]))
        .min(1)
        .max(5)
        .describe("拿到了什么：doors 门禁，cameras 摄像头，turrets 炮塔，data 数据，alarms 警报"),
    })
    .describe(
      "入侵协议：接进一个网络，开门、关摄像头、拿数据；必须装着网络接入仓，并且前置物理与潜网裁决确认通过了安全接入条件才记下，不扣 RAM。同一地点同一网络扩权沿用原 network，gains 只写本次新拿到的权限；代码合并既有权限，重复权限不再结算",
    ),
  "hacking.dive": z
    .strictObject({
      action: z.enum(["start", "deeper", "surface"]),
      chair: z.string().min(1).max(30).describe("start 要写：潜网椅在哪").optional(),
      guard: z.string().min(1).max(20).describe("start 要写：谁守着肉身").optional(),
      reason: z.string().min(1).max(80).optional(),
    })
    .describe(
      "潜网：start 躺上潜网椅接入本次目标网络（要接入仓、潜网椅和守着肉身的人，战斗中不行），deeper 记录在该目标内部实际完成的进一步接入，需通过现场链路、权限与防线裁决；五档只是深入程度，不凭档位增加风险、取得权限或进入其他网络。surface 退出回到肉身；切换场景不自动退出",
    ),
  "hacking.npcHack": z
    .strictObject({
      id: z.string().min(1).describe("放快速破解的人的卡 id"),
      program: z.string().min(1).describe("程序 id（快速破解程序表里的，用来归类物理效果）"),
      target: z.string().min(1).max(40).describe("对谁放：对玩家角色写「你」，对别人写称呼"),
    })
    .describe(
      "有卡的人放快速破解：他身上要装着完好的网络接入仓；黑墙攻击还须实际完好的黑墙原型接入仓，通用入侵能力不能替代。对玩家角色放时，个人防火墙与完好自我 ICE 是否挡下由本轮已确认的设备状态和独立反制裁决 counterHack 决定。对玩家的伤害类、终极类由代码统一依据 counterHack 结算神经创伤，同一裁决只结算一次，不另写 damage 或 combat wound；损坏的自我 ICE 无效；控制、隐蔽类照硬件与感官故障写",
    ),
  "hacking.deckLoad": z
    .strictObject({
      action: z
        .enum(["acquire", "slot", "unslot"])
        .describe(
          "acquire 购入/拷贝获得新程序芯片（若装有完好接入仓且存储插槽未满顺带插装）；slot 将随身芯片盒中已持有的芯片插进存储插槽；unslot 从存储插槽拔下芯片退回随身芯片盒",
        ),
      program: z.string().min(1).max(40).describe("快速破解程序目录中的 id 或中文名"),
      replace: z
        .string()
        .min(1)
        .max(40)
        .describe("存储插槽已满时，可选指定要拔下腾位的已插装程序 id 或中文名")
        .optional(),
    })
    .describe(
      "管理接入仓程序芯片：获得（购买/拷贝/搜刮）快速破解芯片，或在脱战且未潜网时插拔接入仓存储插槽里的热待命程序芯片；不同接入仓的存储插槽与编译容量上限不同，实战只能直接调用当前插在槽位里的程序",
    ),
  "shards.shard": z
    .strictObject({
      contentId: z.string().min(1).max(80).describe("稳定内容 id；重读不变，同名不同资料分开"),
      partId: z.string().min(1).max(80).describe("实际读到的固定段落 id，后续部分另用 partId"),
      carrier: z
        .string()
        .min(1)
        .describe("来自实物芯片时写真实载体 id；固定芯片内容优先用 chip read")
        .optional(),
      category: z.enum(["intel", "daemon", "skill", "braindance", "behavior"]).optional(),
      kind: z.enum(["recording", "email", "diary", "data"]),
      title: z.string().min(1).max(80),
      from: z.string().min(1).max(120).optional(),
      text: z
        .string()
        .min(1)
        .max(16000)
        .describe("角色已经实际读到的原文；不能覆盖定稿或录入未解开部分"),
      media: ShardsShardMediaSchema.optional(),
      related: z
        .array(z.string().min(1))
        .max(20)
        .describe("实际关联的人物、地点、作品 id，用于以后召回")
        .optional(),
    })
    .describe("角色实际阅读的现场读物、邮件、日记或录音；拿到载体或打开旧档案不发此指令。"),
  "shards.chip": z.union([
    z.strictObject({
      action: z.literal("define"),
      carrier: z.string().min(1),
      device: z
        .string()
        .min(1)
        .describe("向空白载体刻录新内容时填写读写器 id；登记已有来历载体时可省略")
        .optional(),
      content: z.strictObject({
        id: z.string().min(1).max(80),
        title: z.string().min(1).max(80),
        category: z.enum(["intel", "daemon", "skill", "braindance", "behavior"]),
        kind: z.enum(["recording", "email", "diary", "data"]).optional(),
        from: z.union([z.string().min(1).max(120), z.null()]).optional(),
        summary: z.string().min(1).max(600),
        parts: z
          .array(
            z.strictObject({
              id: z.string().min(1).max(80),
              label: z.string().min(1).max(80),
              text: z.string().min(1).max(16000),
              media: ShardsShardMediaSchema.optional(),
              encrypted: z.boolean().optional(),
            }),
          )
          .optional(),
        encryption: z.enum(["none", "standard", "corp", "military"]).optional(),
        hazard: z.enum(["none", "malware", "black-ice"]).optional(),
        eddies: z
          .number()
          .int()
          .min(0)
          .describe("信用芯片内已确立的欧元本金，分账前的总额")
          .optional(),
        ability: z.string().min(1).max(1200).optional(),
        protocol: z.string().min(1).max(120).optional(),
        braindance: z.string().min(1).optional(),
        related: z.array(z.string().min(1)).optional(),
      }),
      reason: z.string().min(1).max(240).optional(),
    }),
    z.strictObject({
      action: z.literal("read"),
      carrier: z.string().min(1),
      device: z
        .string()
        .min(1)
        .describe("可选：使用隔离读写器或接入仓读取；省略表示直接通过个人颈后神经槽读取")
        .optional(),
      parts: z
        .array(z.string().min(1))
        .min(1)
        .max(40)
        .describe("本次实际读到的分段 id，不能把尚未解密的分段直接读出"),
    }),
    z.strictObject({
      action: z.literal("inspect"),
      carrier: z.string().min(1),
      device: z.string().min(1).describe("隔离读写器 id（如 chip-reader-writer），沙盒查毒防反噬"),
    }),
    z.strictObject({
      action: z.literal("decrypt"),
      carrier: z.string().min(1),
      parts: z
        .array(z.string().min(1))
        .max(40)
        .describe("要解开的加密分段 id；省略则解开该芯片全部加密分段")
        .optional(),
      device: z
        .string()
        .min(1)
        .describe(
          "可选：用于破译的完好网络接入仓或配合接入仓使用的隔离读写器 id；省略自动检测身上完好接入仓",
        )
        .optional(),
      cleanHazard: z.boolean().describe("本次是否顺带清除恶意病毒或黑冰").optional(),
      extractEddies: z.boolean().describe("破译加密信用芯片后是否提取内含欧元").optional(),
      payouts: z
        .array(
          z.strictObject({
            npc: z.string().min(1).describe("实际收到分账的已结识人物 id，不填玩家，不重复"),
            paid: z.number().int().min(0).describe("本次从芯片本金实际分给该人物的欧元"),
          }),
        )
        .min(1)
        .describe(
          "仅 extractEddies 为 true 且已实际分账时填写；合计不得超过本金，代码将全部本金减去这些分账后记为玩家净收入，并将整枚芯片标记已提空；省略表示本金全归玩家",
        )
        .optional(),
    }),
    z.strictObject({
      action: z.literal("equip"),
      carrier: z.string().min(1).describe("插入个人颈后神经槽的 skill 或 behavior 芯片载体 id"),
    }),
    z.strictObject({
      action: z.literal("unequip"),
      carrier: z.string().min(1).describe("从个人颈后神经槽拔出的芯片载体 id"),
    }),
    z.strictObject({
      action: z.literal("copy"),
      carrier: z.string().min(1),
      destination: z.string().min(1),
      device: z.string().min(1).describe("隔离读写器 id（需具备刻录能力）"),
      reason: z.string().min(1).max(240),
    }),
  ]),
  "braindance.braindance": z
    .union([
      z.strictObject({
        event: z
          .string()
          .min(1)
          .max(100)
          .describe("本次实际操作的稳定事件 id；重试复用，不与其他操作复用"),
        action: z.literal("define"),
        work: z.strictObject({
          id: z.string().min(1).max(100),
          title: z.string().min(1).max(80),
          tier: z.enum(["commercial", "sensory", "raw", "xbd"]).optional(),
          recorder: z.string().min(1).max(100),
          synopsis: z.string().min(1).max(1000),
          durationMinutes: z.number().int().min(1).max(1440),
          location: z.string().min(1).max(100).optional(),
          xbdRisk: z.string().min(1).max(400).optional(),
          passages: z
            .array(
              z.strictObject({
                id: z.string().min(1).max(100),
                label: z.string().min(1).max(80),
                minutes: z.number().int().min(1).max(1440),
                outline: z.string().min(1).max(2000),
                media: ShardsShardMediaSchema.optional(),
              }),
            )
            .min(1)
            .max(40),
          details: z
            .array(
              z.strictObject({
                id: z.string().min(1).max(100),
                passage: z.string().min(1).max(100),
                layer: z.enum(["visual", "audio", "thermal"]),
                finding: z.string().min(1).max(3000),
              }),
            )
            .max(80)
            .optional(),
        }),
      }),
      z.strictObject({
        event: z
          .string()
          .min(1)
          .max(100)
          .describe("本次实际操作的稳定事件 id；重试复用，不与其他操作复用"),
        action: z.literal("play"),
        id: z
          .string()
          .min(1)
          .max(100)
          .describe("本次体验 id；恢复当前暂停的超梦时可复用当前体验 id"),
        work: z.string().min(1).max(100),
        mode: z
          .enum(["immerse", "edit"])
          .describe(
            "immerse 沉浸回放（需播放器或场馆设备）；edit 编辑分析（需专业编辑头环或调谐师工作站）",
          )
          .optional(),
        source: z.union([
          z.strictObject({
            kind: z.literal("venue"),
            venue: z
              .string()
              .min(1)
              .max(100)
              .describe("场馆/商家站点 id（如 lizzies-bar、sleeve-corner）"),
            service: z.string().min(1).max(100).describe("可选：本次场馆服务会话 id").optional(),
          }),
          z.strictObject({
            kind: z.literal("carrier"),
            carrier: z.string().min(1).max(100).describe("随身或现场的超梦载体芯片 id"),
            device: z
              .string()
              .min(1)
              .max(100)
              .describe("随身或现场的播放/编辑头环 id（如 bd-portable-player、bd-editor-wreath）"),
          }),
        ]),
        from: z
          .string()
          .min(1)
          .max(100)
          .describe("从已保存的某次体验位置续接（引用 history.id）；省略从头开始")
          .optional(),
      }),
      z.strictObject({
        event: z
          .string()
          .min(1)
          .max(100)
          .describe("本次实际操作的稳定事件 id；重试复用，不与其他操作复用"),
        action: z.literal("progress"),
        passage: z.string().min(1).max(100),
        text: z
          .string()
          .min(1)
          .describe("初次呈现该片段时填写本轮正文中的作品定稿原文；已有定稿的重播省略 text")
          .optional(),
        replay: z
          .boolean()
          .describe("设为 true 表示回放一个已经看过的片段（不推进位置，只结算回放时长）")
          .optional(),
      }),
      z.strictObject({
        event: z
          .string()
          .min(1)
          .max(100)
          .describe("本次实际操作的稳定事件 id；重试复用，不与其他操作复用"),
        action: z.literal("scan"),
        layer: z
          .enum(["visual", "audio", "thermal"])
          .describe("扫描图层：visual 视觉层 / audio 音频层 / thermal 热成像层"),
        detail: z
          .string()
          .min(1)
          .max(100)
          .describe("可选：指定本轮定位到的材料细节 id；省略则扫描已看片段上该图层全部未发现细节")
          .optional(),
        minutes: z.number().int().min(1).max(240).optional(),
      }),
      z.strictObject({
        event: z
          .string()
          .min(1)
          .max(100)
          .describe("本次实际操作的稳定事件 id；重试复用，不与其他操作复用"),
        action: z.literal("record"),
        workId: z.string().min(1).max(100).describe("新录制的 raw 原片作品 id"),
        carrierId: z.string().min(1).max(100).describe("生成到背包里的超梦原片载体物品 id"),
        title: z.string().min(1).max(80),
        synopsis: z.string().min(1).max(1000),
        durationMinutes: z.number().int().min(1).max(240).optional(),
        text: z
          .string()
          .min(1)
          .max(8000)
          .describe("可选：本段录制现场的客观感官记录原文")
          .optional(),
      }),
      z.strictObject({
        event: z
          .string()
          .min(1)
          .max(100)
          .describe("本次实际操作的稳定事件 id；重试复用，不与其他操作复用"),
        action: z.literal("stop"),
        outcome: z
          .enum(["paused", "exited", "finished"])
          .describe("paused 暂停交流；exited 中途退出保留进度；finished 略写看完剩余时长并结束"),
      }),
    ])
    .describe(
      "超梦系统：define 固定新作品；play 接入/恢复播放或切换编辑模式；progress 呈现下一片段或重播已看片段；scan 在编辑模式下扫描视觉/音频/热成像三层线索；record 用已安装的超梦录制器（braindance-recorder）现场录制原片并生成芯片载体；stop 暂停/退出/看完。progress/scan/stop(finished) 自动结算时间，不要重复发 world.time。",
    ),
} as const;
