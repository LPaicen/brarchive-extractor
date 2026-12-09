# Schema 配置

## 分发与读取

所有受支持操作系统的用户配置路径均为 `~/.brax/schema-config.json`。在 Windows 上通常对应 `%USERPROFILE%\.brax\schema-config.json`。可以通过环境变量 `BRAX_HOME` 指定其他目录，该目录内的配置文件名称为 `schema-config.json`。

`npm run build` 将仓库根目录的模板复制到 `dist/schema-config.json`，并随 npm 包分发。首次加载配置时，会使用这份分发模板初始化用户配置。初始化通过原子操作发布完整文件，并保留其他进程已经创建的文件。后续加载及 npm 更新、重新安装后均读取用户配置。自定义工具时编辑用户配置文件。使用相同配置目录的各份安装共享这份文件。

受支持的旧版用户配置通过版本迁移链在内存中升级，磁盘上的内容及排版会保留。新模板中的条目可在分发的 `dist/schema-config.json` 中查看，并按需加入自定义用户配置。

库调用者可通过 `SchemaRegistry.load()` 或 `loadSchemaConfig()` 的 `configPath` 选择指定文件，其优先级高于 `BRAX_HOME` 及用户主目录默认路径。显式指定的文件按其现有内容读取。用户目录初始化失败时，本次运行使用分发模板。默认用户配置和分发模板均缺失，或所选配置被忽略时，registry 使用空配置。此时所有 schema 归入内置 `*` 域，根 schema 根据 envelope 和推导出的标题选择，还原文档默认包含 `format_version`。

### 迁移已有的包内配置

如果旧版安装已经修改了包内的 `dist/schema-config.json`，请在更新到这个版本之前，将该文件复制到 `~/.brax/schema-config.json`。使用 `BRAX_HOME` 时则复制到该目录，并先创建目标目录。完成这次迁移后，已有的自定义内容将存放于持久化用户目录，供后续 npm 更新继续使用。

## 配置结构

顶层对象必须包含字符串 `version`、对象 `schemaDomains` 和对象 `parsingStrategies`。缺少字段或顶层字段类型错误时，程序会警告并忽略整份配置。

```json
{
  "version": "1.0.1",
  "schemaDomains": {
    "minecraft": ["client", "client_server", "server"],
    "protocol": ["protocol"],
    "editor_studio_bridge": ["editor_studio_bridge"]
  },
  "parsingStrategies": {
    "minecraft": {
      "documentTypes": [
        { "payloadKey": "minecraft:item", "schemaTitles": ["Item Document", "Item Document (Beta)"] },
        { "payloadKey": "tiers", "schemaTitles": ["Trade Table"], "includesFormatVersion": false }
      ],
      "taggedVariantTitlesWithoutOrdinals": ["particle_curve"],
      "preferredOneOfTypes": [
        { "schemaTitle": "color_expr", "preferredType": "array" }
      ],
      "arraysWithLength": [
        { "schemaId": "/client/particles/1.27.0/particle_curve_bezier.json", "arrays": [{ "path": "$.nodes", "index": 0 }] }
      ]
    },
    "*": {}
  }
}
```

### 版本识别与升级

数字版本字符串由三个十进制数字分量组成，使用点号分隔，例如 `1.0.0`。特殊版本 `legacy` 小于所有数字版本，包括 `0.0.0`。程序只能读取已注册的配置格式版本。未知数字版本及无效版本值会产生警告并使整份配置被忽略。

读取受支持的旧版本时，先按其原有格式解析，再在内存中升级到最新格式。磁盘上的配置文件会保留原有内容。支持的版本为 `legacy`、`1.0.0` 和 `1.0.1`。`1.0.0` 引入必需的顶层结构及按域配置的解析策略，`1.0.1` 增加 `arraysWithLength`。从 `1.0.0` 升级时，数组长度策略默认为空。各字段按照文件声明的原始版本解释。

缺少 `version` 时，如果顶层字段全部属于 `schemaDomains`、`documentTypes`、`taggedVariantTitlesWithoutOrdinals`、`preferredOneOfTypes`，则按 legacy 读取。这四个字段均为可选，因此 `{}` 也是合法 legacy 配置。缺少 `version` 且包含其他字段时，程序警告缺少版本并忽略文件。显式声明 `"version": "legacy"` 时也使用上述旧格式字段。

升级会将旧格式的全局策略分配给每个已声明的域及内置 `*` 域，从而保留旧格式的行为。数字版本要求具备对应格式的顶层必需字段。

### Schema 域

`schemaDomains` 将唯一的域 ID 映射到一级目录名称数组。目录相对于 `metadata/json_schemas/`，独立 schema 目录则相对于传入的扫描根目录。目录名称匹配不区分大小写，每个目录及其所有子目录属于同一域。

域 ID 必须为非空字符串，去除首尾空白后按区分大小写的方式比较。原始 JSON 中重复的域 ID 会触发 `invalid-option`，等价 Unicode 转义及仅首尾空白不同的 ID 也会被检测。目录条目必须是单个目录名称。无效条目会警告并跳过。目录重复分配时保留第一个有效分配，并对后续分配给出警告。

每个域拥有独立的 schema ID、物理文件、标题和 payload 索引。同一域中的目录可以相互引用。`$ref` 及物理文件名回退在来源域内解析。同一域中规范化后的 `$id` 重复会触发 `unsupported-schema`，不同域可以使用相同的 `$id`。多个域同时存在根 schema 候选时，会触发 `unsupported-schema` 并列出相关域。

内置域 ID 为 `*`。`schemaDomains` 省略 `*` 时，所有未分配的目录及扫描根目录直属的 schema 文件归入该域。将 `schemaDomains` 设置为 `{}` 时，所有检测到的 schema 都归入此域。

显式配置 `*` 后，列出的目录分配给该域，扫描范围限于分配给任意域的目录。其他目录及根目录直属文件会在遍历和读取前跳过。以下配置只扫描 `protocol` 目录。

```json
{
  "*": [],
  "protocol": ["protocol"]
}
```

### 各域的解析策略

`parsingStrategies` 将 schema 域 ID 映射到策略对象。无效域 ID 会警告并跳过。即使 `schemaDomains` 省略 `*`，也可以为这个内置域配置策略。每份策略仅作用于对应域。省略的域策略及策略字段使用空默认值。

`documentTypes` 定义 payload 绑定。每个对象必须包含非空字符串 `payloadKey` 和字符串数组 `schemaTitles`。可选布尔字段 `includesFormatVersion` 默认为 `true`。对于还原文档省略 `format_version` 的 `tiers` 等 payload，可设置为 `false`。标题数组为空时，通过 schema envelope 和推导出的标题候选选择根 schema。payload 匹配不区分大小写。

`taggedVariantTitlesWithoutOrdinals` 包含 `oneOf` 二进制表示具有 tag、导出分支缺少 `x-ordinal-index` 的 schema 标题。每项均为非空字符串。

`preferredOneOfTypes` 的每项包含非空字符串 `schemaTitle` 和 `preferredType`，用于指定归一化 `oneOf` 的单一二进制表示类型，例如 `array`、`object` 或 `string`。schema 标题匹配会去除首尾空白、将 `%20` 替换为空格，并忽略大小写。

### 1.0.1 的数组长度覆盖策略

`arraysWithLength` 是可选的对象数组，每项必须包含非空字符串 `schemaId` 和数组 `arrays`。ID 使用 registry 的 `$id` 规范化规则，在策略所属域内解析。`arrays` 每项必须包含字符串 `path`，并可选填写 `index`。

```json
[
  { "schemaId": "/client/particles/1.27.0/particle_curve_bezier.json", "arrays": [{ "path": "$.nodes", "index": 0 }] },
  { "schemaId": "/VoxelShapes__SerializableVoxelShape.json", "arrays": [{ "path": "$['X Coordinates']" }, { "path": "$['Y Coordinates']" }, { "path": "$['Z Coordinates']" }] }
]
```

路径采用 RFC 9535 JSONPath 语法，以 schema 描述的数据值为起点。`$.nodes` 选择其 `nodes` 字段，`$` 选择数组根节点。带引号的成员名称支持空格、标点和转义。解析会遍历 schema 的属性、数组项、`oneOf` 分支及同域 `$ref` 目标。通配符、后代选择和元组索引或切片可以选择多个字段。同构数组项及动态映射值共享对应的 item/value schema，因此选择该 schema 后，所选字段下的每次出现都会应用规则。过滤选择器在加载 schema 时检查 schema 节点的元数据。[RFC 9535](https://www.rfc-editor.org/rfc/rfc9535.html)

在 `oneOf` 位置，`index` 按分支数组中的零基位置选择。目标位置存在时，`0`、`[0]`、`[0, 1, 2]` 和 `[3, 0, 2]` 均有效，顺序没有影响。字符串 `"*"` 选择所有分支，省略 `index` 也选择所有分支。空索引数组不选择分支。负数、小数、重复或越界索引触发 `invalid-option`。索引数组只接受非负整数，因此 `["*"]` 会报错。策略索引使用分支在数组中的位置，二进制 tag 则继续按已有的 `x-ordinal-index` 规则处理。

目标位置没有 `oneOf` 时，`index` 会被忽略。被选中的数组始终先读取 MCB 现有的无符号变长 32 位计数，再解析数组元素，包含 `minItems` 与 `maxItems` 相等的数组及元组数组。未配置的数组沿用现有规则，同构数组的两个数值边界相等时使用固定长度，其他同构数组读取长度，元组按已列出的 item schema 读取。带长度前缀的元组如果长度超过可用 item schema 数量，会触发解码错误。

格式有误的条目及无效 JSONPath 表达式会警告并跳过。目标 schema ID 缺失、路径没有匹配字段或选中非数组 schema 时也会警告并跳过，便于分发模板用于部分 schema 导出。引用始终在配置域内解析。通过引用选择某个字段时，规则限定在该字段范围内。直接选择被引用的 schema 时，规则作用于该 schema 的所有使用位置。

### 模板中已确认的数组字段

模板包含此前分析带符号 Education `1.26.30.1` 程序时确认、并已映射到现有导出 schema 的数组字段。protocol 的 `NoiseDescriptor` 使用与 server schema 相同的描述符结构。

| 域 | Schema ID | 路径 |
| --- | --- | --- |
| `minecraft` | `/server/biome/1.26.30/NoiseDescriptor.json` | `$.amplitudes` |
| `minecraft` | `/server/entity/1.26.20/minecraft_behavior.jump_around_target.json` | `$.jump_angles` |
| `minecraft` | `/client/particles/1.27.0/particle_curve_bezier.json` | `$.nodes`，索引 `0` |
| `protocol` | `/NoiseDescriptor.json` | `$.amplitudes` |
| `protocol` | `/VoxelShapes__SerializableVoxelShape.json` | `$['X Coordinates']`、`$['Y Coordinates']`、`$['Z Coordinates']` |
| `protocol` | `/VoxelShapes__SerializableCells.json` | `$.Storage` |
| `protocol` | `/SkinImage.json` | `$.ImageBytes` |
| `protocol` | `/AvailableCommandsPacketConstrainedValueData.json` | `$['Constraint Indices']` |
| `protocol` | `/LegacySetSlot.json` | `$.Slots` |

其他观察到的 `SIZE_MAX` 参数涉及字符串、对象映射，以及尚未找到导出 schema ID 的 `shadow_configuration.<平台>.json`、`personaCatalogItemCache.json` 中的容器。数组策略接受导出的数组 schema，上表记录了适用且已完成映射的字段。
