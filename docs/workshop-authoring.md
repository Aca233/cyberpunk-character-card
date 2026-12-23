# 玩家内容包制作与分享（v2）

从主菜单进入「创意工坊」。点「＋ 发布作品」可以制作或导入内容包，**不必公开发布**。本地导入和社区下载的包都在「我的订阅」里管理。

## 制作与本地导入

1. 点「＋ 发布作品」，选择来源：
   - **从本地打包**：勾选已保存的角色卡、自创义体、武器或物品、模块、自建 NPC，也可以选已安装的包去发布。勾选的自建 NPC 会同时列入 `seedNpcs`。
   - **AI 一句话生成**：用配置好的辅助模型生成内容包，检查生成结果后再决定是否安装或发布。
   - **上传 JSON 文件**：拖入或选择 `.json` 文件（最多 4 MB），也可以点「粘贴 JSON 文本」→「解析并校验」。手写包可从下方示例开始。
2. 包里至少要有一项内容。按提示修正字段、重复 ID 或目录引用，核对条目摘要、名称和署名。点「仅装到本地启用」，新包默认启用。**同 ID 会覆盖本地整包，保留原启停状态**，不用先卸载；想保留两版就给新包换 ID。
3. 在「我的订阅」切换启停、导出 JSON 或卸载。修改条目时可先导出备份，编辑 JSON 后重新导入。启用后，建角目录会列出包里的模块、人物、装备等；安装不会直接把物品发到背包。

## 社区发布与下载

社区广场不可用时，仍可导入和管理本地包。自部署的 Cloudflare Pages 需要绑定 D1 数据库 `WORKSHOP_DB`；`pnpm dev` 的广场只保存在开发服务器内存中，重启即清空，不会发布到线上。
- **发布**：确认包内数据可以公开，再选「作为新作品发布」→「发布到社区广场」。社区包不能为空，JSON 上限 **512 KB**，比本地文件限制小。可选封面单独上传，浏览器会裁切压缩至 800 × 450、最多 180 KB。发布后会尝试同步到「我的订阅」，覆盖同 ID 的本地包。封面或本地同步失败不会撤销发布。
- **更新或下架**：首次发布时复制并妥善备份管理密钥，服务端只返回一次。浏览器会尝试记住它，换设备时需自行提供。更新时保持原包 ID，选「更新已有社区作品（凭密钥）」；社区修订号 `r1`、`r2` 等与包格式 `version: 2` 无关。从社区详情下架作品不会删除已下载的副本，卸载本地包也不会下架作品。
- **下载**：在「社区广场」搜索、筛选并查看详情。点「＋ 订阅启用」下载内容包，通过本地校验后安装并启用。订阅不会自动追踪新版；点「更新到本地」才会覆盖同 ID 的本地包。仅预览不计下载，界面上的「订阅」数是累计下载次数，不是当前安装人数。要拿到文件，在「我的订阅」点「导出 JSON」。

## 哪些内容会写进存档？

新建存档时，游戏把**所有启用包和所选角色依赖的已安装包**合并去重，将完整包副本写入 `meta.workshopPacks`，每份存档最多 40 个。
- 停用包不再默认加入新局，但如果角色仍引用其中的模块、装备或人物，这个包仍会随角色入档。卸载了必需包会阻止建档，需重新安装或移除角色上的相关引用。
- 已有存档使用自己的副本。本地新装、更新、停用、卸载或社区下架都不会改变它。[导出完整存档](save-and-recovery.md)时会带上这些副本；导入时用副本重放，不会把包安装到「我的订阅」。

## 玩家角色卡的两种分享方式

- **随包分享**：把完整角色数据放进 `characters`（最多 20 张），不要放进 `npcs`，也不要套单张角色文件的外壳。安装包不会自动创建可玩角色。打开包详情，点对应卡片的「导入到角色档案」。若社区详情与本地包内容不一致，先更新到本地，或从「我的订阅」导入本地版本。
- **单独分享**：在「角色档案」点「导出」，得到 `format: "cp2077-character"`、`version: 1` 的 JSON。接收者在角色档案库点「导入 JSON」，会新增角色而非覆盖旧角色。导出会去掉本机角色立绘引用，不会打包依赖的工坊包；如有依赖，请一并分享并先安装相应包。

## 内容包外壳与 ID

下面是一份可直接粘贴的特质包。安装并启用后，在建角的特质目录查找「屋顶园丁」。内容包只提供数据，不执行脚本；`ability` 描述能力，不会新增结算机制。

```json
{
  "format": "cp2077-workshop-pack",
  "version": 2,
  "id": "rooftop-garden",
  "title": "屋顶花园",
  "modules": [
    {
      "id": "gardener",
      "slot": "skill",
      "label": "屋顶园丁",
      "ability": "能辨认常见香草，维护小型滴灌设备。",
      "hook": "每周日要去旧公寓的楼顶照料邻居的花箱。"
    }
  ]
}
```

- `id` 和 `title` 必填。标题和可选署名 `author` 各最多 40 字，简介 `description` 最多 300 字。空数组可省略；不要添加 `scripts`、`events` 等未知顶层字段。
- 包 ID 限 1–22 位，条目 ID 限 1–33 位，只用小写英文字母、数字和分隔用的单个连字符。**建议包 ID 用 2–18 位**：当前制作弹窗会把较长的 JSON 包 ID 截到 18 位，过短则重新生成，可能与预期的更新目标不符。
- 模块、NPC、物品、义体、超梦和芯片资料的 ID 在同包内不能重名。人脉 ID 在 `acquaintances` 内唯一，可以与所指 NPC 同名。超梦片段和芯片正文分段的 ID 分别在所属作品或资料内唯一。
- 引用本包条目时写原始 ID。系统会在运行时把 ID 改写为 `wk-<包ID>--<条目ID>`，例如 `wk-quiet-rooftop--rooftop-chip`。不要手写运行时 ID，也不要依赖其他玩家包；目录引用应指向本包或游戏自带条目。

## 各类条目

| 字段                | 内容与使用方式                                                                                                                                                                                   |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `characters`        | 可玩的玩家角色卡。手动组包时取单张角色文件里的 `character` 对象。                                                                                                                                |
| `modules`           | 角色主板模块。填写 `id`、`slot`、`label`，可带 `tags`、`ability`、`hook` 和 `people`。槽位为 `origin`、`past`、`skill` 或 `flaw`。                                                               |
| `acquaintances`     | 人脉预设。填写 `id`、`name`、`relation`，可带 `note`、`role`、`customLabel`。引用包内或自带 NPC，也可用 `custom: true` 写自创旧识。关系枚举见[主板定义](../packages/core/src/schemas/board.ts)。 |
| `npcs`              | NPC 人物卡，包含身份、外观、口吻、动机、边界等。`body.gear` 引用物品，`body.cyberware` 引用义体。                                                                                                |
| `seedNpcs`          | 加入开局出场名单的包内 NPC ID，必须在本包 `npcs` 中定义，不代表每个场景都在场。                                                                                                                  |
| `items`             | 物品。`kind` 支持 `weapon`、`healing`、`grenade`、`consumable`、`clothing`、`mod`、`misc`；芯片和超梦设备通常用 `misc`。                                                                         |
| `cyberware`         | 义体。填写部位、稀有度、价格、人性成本和能力等。价格必须大于 0，建角仍受部位容量和开局规则限制。                                                                                                 |
| `braindances`       | 超梦作品。`passages` 各段的 `minutes` 之和必须等于 `durationMinutes`，每条细节的 `passage` 必须指向作品中的片段。                                                                                |
| `chipContents`      | 芯片固定资料，和实体载体分开定义。可以关联超梦作品。                                                                                                                                             |
| `shopListings`      | 给已有商店上架物品，填写 `shop`、`item` 和可选的 `stock`。                                                                                                                                       |
| `ripperdocListings` | 给已有诊所上架义体，填写 `ripperdoc`、`cyberware` 和可选的 `stock`。                                                                                                                             |

武器必须写 `category`，远程武器可用 `weaponType` 标明 `power`、`tech` 或 `smart`，近战不能写。预装改装件要引用已登记的改装件，并使用武器开放的槽位。详见[物品定义](../packages/core/src/systems/inventory/schema.ts)和[内容包结构与引用校验](../packages/core/src/schemas/workshop.ts)。

两种货架都可引用本包或自带商品，不能新建商店或诊所。同一商家和商品组合在包内只能写一次，初始库存 `stock` 为 0–1000 的整数，默认 1。未指定货架时，`worldSpawn: true` 可让符合条件的物品或义体在[默认商店或诊所](../packages/runtime/src/workshop-content.ts)上架，不绕过交易条件。

## 芯片、超梦与设备的引用链

```text
items 中的实体载体
  chipContentId → chipContents 中的固定资料
                   braindance → braindances 中的超梦作品
```

- [芯片资料](../packages/core/src/systems/shards/schema.ts)必填 `id`、`title`、`summary` 和 `category`（`intel`、`daemon`、`skill`、`braindance` 或 `behavior`）。`kind` 可选 `recording`、`email`、`diary` 或 `data`（默认）。`parts` 每段填写 `id`、`label`、`text`，可带 `media` 和 `encrypted`。
- `encryption` 表示加密等级（`none`、`standard`、`corp`、`military`），`hazard` 表示隐患（`none`、`malware`、`black-ice`）。`eddies` 是信用芯片内的金额，默认 0。来历不明的芯片建议先用隔离读写器（`chipDevice: "reader-writer"`）查毒；直接插入有风险。离线破译需要完好的网络接入仓。空白存储载体用 `chipStorage: true`。
- `skill` / `behavior` 协议插入颈后神经槽后提供 `ability` 描述的定性能力，拔出即失效。共 2 槽，同款不能叠加；行为协议可用 `protocol` 命名，运行时还需完好的行为芯片义体（`doll-behavior-chip`），同时只能加载一块。
- 播放实体超梦需要能接触到作品载体和 `braindanceDevice.playback: true` 的设备。`analysis` 只列设备支持的 `visual`、`audio`、`thermal` 轨道。`shopListings` 能出售载体或设备，不能把作品加入付费体验片单。购买不等于已阅读、观看或发现全部细节。

## 可复制示例：屋顶超梦、芯片与便携播放器

把下面内容保存为 `quiet-rooftop.json` 后导入。摘要应显示 2 件物品、1 份芯片资料、1 部超梦和 2 条货架记录。启用后新建存档，可在歌舞伎市场的[边缘网络（洋子芯片铺）](../packages/content/src/shops.ts)核对 `sleeve-corner` 的初始库存：3 张作品芯片和 1 台播放器。

```json
{
  "format": "cp2077-workshop-pack",
  "version": 2,
  "id": "quiet-rooftop",
  "title": "屋顶晚风",
  "author": "你的署名",
  "description": "一部原创生活超梦，以及它的芯片载体和便携播放设备。",
  "items": [
    {
      "id": "rooftop-chip",
      "name": "《屋顶晚风》作品芯片",
      "kind": "misc",
      "price": 80,
      "rarity": "common",
      "chipContentId": "rooftop-program",
      "ability": "承载已授权的生活超梦《屋顶晚风》，需要实际播放设备才能体验。"
    },
    {
      "id": "pocket-player",
      "name": "晚风便携超梦播放器",
      "kind": "misc",
      "price": 300,
      "rarity": "common",
      "braindanceDevice": {
        "playback": true,
        "analysis": ["visual", "audio"]
      },
      "ability": "播放超梦卷轴，支持视觉与音频双层轨道分析，不支持热成像或芯片隔离查毒。"
    }
  ],
  "chipContents": [
    {
      "id": "rooftop-program",
      "title": "《屋顶晚风》发行资料",
      "category": "braindance",
      "kind": "recording",
      "from": "独立录制者林野",
      "summary": "一段收工后整理屋顶花箱的授权生活记录，无额外任务或隐藏报酬。",
      "braindance": "rooftop-evening",
      "parts": [
        {
          "id": "liner-notes",
          "label": "发行说明",
          "text": "录制者林野。全片六分钟，分为上楼与收拾花箱两段。此副本获准私人播放；作品中的约定与经历不自动成为观看者的经历。"
        }
      ]
    }
  ],
  "braindances": [
    {
      "id": "rooftop-evening",
      "title": "屋顶晚风",
      "tier": "raw",
      "recorder": "独立录制者林野",
      "synopsis": "结束夜班后，录制者提着水壶走上屋顶，给花箱浇水，再安静地下楼。",
      "durationMinutes": 6,
      "passages": [
        {
          "id": "stairs",
          "label": "上楼",
          "minutes": 2,
          "outline": "录制者提着水壶沿楼梯上到屋顶，经过一扇贴着褪色维修标签的铁门。记录没有展示门后的房间。"
        },
        {
          "id": "planters",
          "label": "花箱边",
          "minutes": 4,
          "outline": "录制者给薄荷浇水，收起晾在栏杆上的手套。楼下有洗衣机运转声，片尾录制者带着空壶下楼，记录自然结束。"
        }
      ],
      "details": [
        {
          "id": "washer-rattle",
          "passage": "planters",
          "layer": "audio",
          "finding": "音轨里能辨认出滚筒周期性的轻碰声，但没有设备型号、房号或故障检测结果，不能仅凭此认定机器损坏。"
        }
      ]
    }
  ],
  "shopListings": [
    { "shop": "sleeve-corner", "item": "rooftop-chip", "stock": 3 },
    { "shop": "sleeve-corner", "item": "pocket-player", "stock": 1 }
  ]
}
```

示例引用都写本包原始 ID；构建存档目录时，系统会一起改写载体的 `chipContentId` 和资料的 `braindance`。不要只复制 `braindances` 而遗漏资料或实体载体，否则玩家没有这部作品的实际播放来源。

## 媒体与立绘边界

芯片正文分段和超梦片段的 `media` 每段最多 8 个附件，支持 `link`、`image`、`video`、`audio`。每个附件填写 `kind`、`url`、`label`，可带 `caption`；视频还可带 `poster`、`captionsUrl`。

[附件地址](../packages/core/src/schemas/content-media.ts)只接受可访问的 HTTP(S) URL 或单斜杠开头的同源路径，不接受本机路径、`file:`、`data:` 或 `javascript:`。包里保存的是附件地址，不会复制目标文件；同源路径需要接收者的站点也提供该资源。浏览器加载附件不代表角色已掌握内容。

从本地勾选自创装备打包时会去掉本机上传的缩略图，内置图标 `art` 可保留。手动上传 JSON 前请自行检查图片字段、角色资料和外链，不要把私密信息或管理密钥写进公开包。
