# Schema 配置

## 分发与读取

运行时配置文件为 `dist/schema-config.json`。`npm run build` 在 TypeScript 编译后将仓库根目录的模板复制到该位置，每次构建都会刷新产物中的配置。npm 包包含这份文件。

自定义已安装版本时，修改随构建产物分发的文件。每次加载 schema registry 都会重新读取。默认路径相对于编译后的配置模块解析，因此可以自由选择工作目录。库调用者可通过 `SchemaRegistry.load()` 或 `loadSchemaConfig()` 的 `configPath` 指定路径。

文件缺失或被忽略时，registry 使用空配置。所有 schema 归入内置 `*` 域，根 schema 根据 envelope 和推导出的标题选择，还原文档默认包含 `format_version`。

## 1.0.0 版本

顶层对象必须包含字符串 `version`、对象 `schemaDomains` 和对象 `parsingStrategies`。缺少字段或顶层字段类型错误时，程序会警告并忽略整份配置。

```json
{
  "version": "1.0.0",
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
      ]
    },
    "*": {}
  }
}
```

### 版本识别与升级

数字版本字符串由三个十进制数字分量组成，使用点号分隔，例如 `1.0.0`。特殊版本 `legacy` 小于所有数字版本，包括 `0.0.0`。程序只能读取已注册的配置格式版本。未知数字版本及无效版本值会产生警告并使整份配置被忽略。

读取受支持的旧版本时，先按其原有格式解析，再在内存中升级到最新格式。磁盘上的配置文件会保留原有内容。目前支持 `legacy` 和 `1.0.0`。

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

## 诊断信息

配置警告使用统一诊断模块格式化，前缀为 `[schema-config]`。文件无法读取、JSON 无效、版本不受支持或顶层必需结构无效时，会忽略整份配置。策略字段或条目有问题时，会警告并跳过问题内容，继续应用有效条目。未知字段会警告并忽略。重复域 ID 属于会终止加载的配置错误。

统一诊断模块同时提供警告输出、错误创建和错误格式化。工具错误保留错误类型、字节偏移、schema 路径和原始原因。
