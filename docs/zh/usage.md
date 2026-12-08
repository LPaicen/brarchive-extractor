# brarchive-extractor 使用手册

[English](../usage.md)

本文档介绍安装、输入输出映射、MCB 还原、JSON 格式化、冲突处理、失败策略和批量模式。brarchive 与 MCB 的二进制细节分别见 [brarchive 文件格式](./brarchive-format.md) 和 [MCB 文件格式](./mcb-format.md)。

项目和 npm 包名为 `brarchive-extractor`，安装后的命令名为 `brax`。

## 安装

运行环境要求 Node.js 20 或更高版本：

```powershell
npm install
npm run build
npm link
```

不执行 `npm link` 时可以直接运行：

```powershell
node .\dist\src\cli.js --help
```

## 基本用法

仅解包单个归档：

```powershell
brax .\entities.brarchive
```

解包并用 BDS schema 还原 MCB：

```powershell
brax .\entities.brarchive --schema .\bds-schema
```

递归处理目录中的全部 `.brarchive`：

```powershell
brax .\input --schema .\bds-schema
```

目录输入会被自动识别，通常不必显式指定 `--directory`。使用 `--no-recursive` 时只处理输入目录第一层的归档和普通文件。

## 输出目录映射

单归档默认输出到归档旁边的 `<归档名>_unpacked`：

```text
C:/packs/entities.brarchive
  -> C:/packs/entities_unpacked/zombie.json
```

目录输入默认输出到输入目录旁边的 `<输入目录名>_unpacked`，不会写入输入树：

```text
tests/input/vanilla/__brarchive/entities.brarchive
  -> tests/input_unpacked/vanilla/__brarchive/entities/agent.json
```

归档内部条目的相对路径和文件名保持不变。目录输入中的普通文件也按相对路径复制到输出根；其中包括 JSON、NBT、图片和其他非 JSON 文件。`--mcb-only` 模式只保留魔数为 MCB 的归档条目和普通源文件。`--json-only` 会在此基础上保留文件名以 `.json` 结尾的内容（不区分大小写），其他内容全部忽略。这两个筛选参数不能同时使用。

`--no-empty-dirs` 会省略没有实际写出任何条目的归档输出目录，包括结构本来就为空的归档、经过 `--mcb-only` 或 `--json-only` 筛选后为空的归档，以及唯一失败条目被 `--discard-failed` 丢弃的归档。源目录中本来就存在的空目录也不会复制。`--report` 生成的是元数据而不是解包内容，因此一个归档在除此之外为空时，其报告和目录都不会写出。

使用 `--output` 可以指定其他输出根：

```powershell
brax .\input --output .\result
```

输出根存在且非空时默认拒绝处理。`--overwrite` 允许使用非空输出根，保留其中的其他内容并覆盖同名文件。`-f` 或 `--force` 会先删除输出根中的全部内容、重新创建输出目录，然后开始处理；删除内容不可恢复。

`--force` 与 `--overwrite`、`--in-place` 互斥。为避免删除输入或正在使用的工作目录，工具还会拒绝清理文件系统根目录、包含输入路径的目录，以及包含当前工作目录的目录。

## 原位写入

`--in-place` 不创建 `_unpacked` 输出根，而是直接写入源结构：

```powershell
brax .\input --in-place --schema .\bds-schema
```

目录输入的输出根就是输入目录。普通 MCB 会在原路径还原为 JSON；使用 `--format-all-json` 时普通 JSON 也会在原路径重写。归档仍按逻辑目录映射，例如 `input/foo.brarchive` 的条目写入 `input/foo/`。

单个 `foo.brarchive` 使用原位模式时写入同级 `foo/` 目录，原 `.brarchive` 文件不会删除。`--in-place` 不能与 `--output`、`--split-archives` 或 `--force` 同时使用。该模式会直接修改数据，运行前应备份输入。

## 合并与拆分归档层级

默认模式把同名归档和目录合并成一棵逻辑树：

```text
foo.brarchive                 -> output/foo/<父归档条目>
foo/child.brarchive           -> output/foo/child/<子归档条目>
```

合法的 Bedrock brarchive 布局通常是互补的：`foo.brarchive` 保存当前层文件，`foo/` 保存更深层的子归档，因此不会产生同名目标。

需要保持容器边界时使用 `--split-archives`。归档扩展名会作为目录名保留：

```text
foo.brarchive                 -> output/foo.brarchive/<父归档条目>
foo/child.brarchive           -> output/foo/child.brarchive/<子归档条目>
```

冲突检测使用当前模式生成的最终目标路径，因此某些默认模式冲突在拆分模式下会自然消失。

## 冲突处理

通常情况下，`__brarchive` 中同名的 `foo.brarchive` 与 `foo/` 是互补的：`foo.brarchive` 保存当前层的直接文件，`foo/` 保存下一级 brarchive。合法数据在恢复逻辑目录树时不会出现同名目标。

如果输入损坏、经过手工修改或混合了不兼容的数据，多个内容可能在当前合并或拆分模式下映射到同一目标。工具会在写文件前预计算这些目标路径，并对这种不合法的重叠执行冲突处理。

遇到冲突时，实时进度会暂停并显示：

```text
Output conflict 1/3 (3 conflicts total)
  Destination: C:\result\foo\same.json
  Existing: ...
  Incoming: ...

  o  overwrite       O  overwrite all remaining
  k  keep existing   K  keep all remaining
  c  coexist         C  coexist for all remaining
```

输入一个字母并回车：

- `o`：当前新文件覆盖现有文件；
- `k`：保留现有文件，跳过当前新文件；
- `c`：两者共存，当前新文件改名为 `name (1).ext`，必要时继续使用 `(2)`、`(3)`；
- `O`、`K`、`C`：对应策略应用到后续所有冲突，不再逐项询问。

交互完成后进度条会恢复。标准输入不是交互式终端时，工具不会猜测策略，而是以 `conflict` 错误退出。程序化调用 `run()` 时可通过 `resolveConflict` 回调提供策略。

如果一个目标同时必须是文件和目录，这不是普通的同名文件冲突，无法通过覆盖策略安全解决，工具会直接报告 `conflict` 错误。

## MCB 和 schema

不提供 `--schema` 时，MCB 按原始字节解包。提供 schema 后，成功还原的 MCB 会在原目标路径写成 JSON；失败时默认保留原始 MCB。

`--schema` 可以指向标准 bds-docs 导出根目录，也可以指向独立的 schema 目录。存在 `metadata/json_schemas/` 时，`brax` 会扫描这个约定目录；否则递归扫描用户指定的根目录。可用的根目录只需要至少包含一个带 `$id` 的有效 JSON Schema。

`exist.json`、`contents.json` 和 `export-report.json` 都是可选文件。对于 LLClientSchemaExporter 导出，如果根目录下 `export-report.json` 的 `tool` 为 `LLClientSchemaExporter`，控制台会读取 `target_minecraft_version` 作为显示的 Minecraft 版本；否则尝试读取 `exist.json` 的字符串 `version`。两个来源都不可读或无效时显示 `unknown version`。解码不需要 `contents.json`。

标准导出由 [bedrock-apis/bds-docs](https://github.com/bedrock-apis/bds-docs) 从 BDS 数据生成。实际解码规则来自 `$id`、`title`、`x-format-version`、`x-ordinal-index`、`x-underlying-type` 等 schema 字段，与目录布局无关。

### Schema 配置

运行时配置文件为 `dist/schema-config.json`，用于保存无法仅根据 JSON Schema 可靠推断的 schema 导出兼容规则。`npm run build` 在 TypeScript 编译完成后，将源码仓库根目录中的模板 `schema-config.json` 复制到此位置。每次构建都会用模板覆盖产物配置。npm 包会将这份配置包含在 `dist/` 中。

自定义安装或部署后的配置时，修改对应的 `dist/schema-config.json`。每次加载 schema registry 时都会重新读取此文件，修改会在下一次执行 `brax` 时生效。默认路径相对于编译后的模块解析，因此进程工作目录可以自由选择。

文件结构如下：

```json
{
  "schemaDomains": {
    "minecraft": ["client", "client_server", "server"],
    "protocol": ["protocol"],
    "editor_studio_bridge": ["editor_studio_bridge"]
  },
  "documentTypes": [
    {
      "payloadKey": "minecraft:item",
      "schemaTitles": ["Item Document", "Item Document (Beta)"]
    },
    {
      "payloadKey": "tiers",
      "schemaTitles": ["Trade Table"],
      "includesFormatVersion": false
    }
  ],
  "taggedVariantTitlesWithoutOrdinals": [
    "particle_curve"
  ],
  "preferredOneOfTypes": [
    { "schemaTitle": "color_expr", "preferredType": "array" },
    { "schemaTitle": "trade quantity", "preferredType": "object" }
  ]
}
```

`schemaDomains` 将域名映射到一级目录名称数组。目录相对于 `metadata/json_schemas/`，独立 schema 目录则相对于传入的扫描根目录。目录名称匹配不区分大小写，每个目录及其全部子目录归属于同一个域。

每个域拥有独立的 schema ID、物理文件、标题及 payload 索引。同一域下的目录可以相互引用，例如 `../../../client_server/common/legacy/Color255RGB.json`。引用查找和物理文件名回退均限定在来源 schema 所属域内。同一域中规范化后的 `$id` 重复时会报告 `unsupported-schema`，不同域可以使用相同的 `$id`。因此，`protocol/SemVersion.json` 和 `editor_studio_bridge/SemVersion.json` 可以同时声明 `/SemVersion.json`，并在各自域内解析引用。

内置默认域的 ID 为 `*`。`schemaDomains` 省略 `*` 条目时，所有未分配的目录及扫描根目录直属的 schema 文件都归入该域，并允许相互引用。省略 `schemaDomains` 或设为 `{}` 时，全部 schema 都归入 `*`。

显式配置 `*` 后，列出的目录归入该域，扫描范围则由所有已配置域的目录列表共同决定。未分配目录在递归遍历和读取 schema 文件之前就会跳过。设为 `"*": []` 时，只扫描分配给其他域的目录。显式配置 `*` 时，扫描根目录直属的 schema 文件也会跳过。

将 `schemaDomains` 设为以下值时，会只扫描 `protocol` 目录。

```json
{
  "*": [],
  "protocol": ["protocol"]
}
```

每个域名是该域的唯一标识符，去除首尾空白后按区分大小写的方式比较。原始 JSON 中出现重复域名时会报告 `invalid-option`，使用等价 Unicode 转义书写的重复名称也会被检测。域名使用非空字符串，目录条目使用单个目录名称。目录被重复分配时同样会报告 `invalid-option`。

根 schema 选择会分别在各域内计算标题别名和 payload envelope 候选。如果同一个 payload 在多个域中匹配到根 schema，会报告 `unsupported-schema` 并列出相关域名。版本选择在匹配到的域内进行。

`documentTypes` 将 MCB payload key 映射到根 schema 标题别名。对于交易表等顶层省略 `format_version` 属性的文档格式，将 `includesFormatVersion` 设置为 `false`。`taggedVariantTitlesWithoutOrdinals` 列出二进制中存在 tag、导出的 `oneOf` 分支缺少 `x-ordinal-index` 元数据的 Cereal tagged variant。`preferredOneOfTypes` 的每个条目将 `schemaTitle` 映射到该归一化 `oneOf` 单一二进制表示所使用的 JSON Schema `preferredType`。标题匹配不区分大小写。

如果 `dist/schema-config.json` 缺失，schema 加载和解码会以四个配置部分均为空、全部 schema 位于内置 `*` 域的方式继续。根 schema 选择依赖 schema envelope 和从 payload key 推导出的通用标题候选，还原文档默认包含 `format_version`，未标注或归一化的 `oneOf` 使用可用的 schema 元数据进行解析。配置格式无效时会报告 schema 加载失败。

只提取和还原 MCB：

```powershell
brax .\input --schema .\bds-schema --mcb-only
```

只输出 MCB 还原结果和原本就存在的 JSON 文件，并忽略其他所有文件类型：

```powershell
brax .\input --schema .\bds-schema --json-only
```

`--json-only` 选中的普通 JSON 默认保持原始字节不变；同时指定 `--format-all-json` 后才会格式化。

## JSON 格式

MCB 还原 JSON 默认使用两个空格缩进：

```powershell
brax .\input -s .\bds-schema --json-format pretty
```

删除可移除结构空白并压缩输出：

```powershell
brax .\input -s .\bds-schema --json-format compact
```

`--json-format` 默认只影响 MCB 还原结果。加上 `--format-all-json` 后，归档条目和目录输入中的普通 `.json` 也会按所选模式进行校验和格式化。JavaScript 风格的单行注释（`//`）和块注释（`/* ... */`）均可解析并保留。compact 模式在单行注释后仍有其他 token 时会保留换行，否则后续 JSON 会被注释覆盖。尾随逗号及其他非法 JSON 语法仍会被拒绝。pretty 模式可使用 `--indent-size 0-10` 和 `--indent-char space|tab` 设置缩进。

## 失败策略

默认行为是：

- 解析失败后继续处理；
- 将失败文件原样保留到目标路径；
- 出现条目级问题时把结果归为不完整，并在处理结束后以状态码 `2` 退出；
- 简要汇总只显示问题数量，使用 `--list` 查看详情。

`--discard-failed` 不写入当前解析失败的文件。它不会删除由其他输入来源或以前运行产生的文件。`--fail-fast` 会在第一次解析失败后停止，并强制保留触发失败的原文件，因此与 `--discard-failed` 同用时后者无效。

## 进度与结果输出

详细进度默认开启。在交互式终端中，第一行显示当前阶段和文件，第二行显示当前归档或普通源文件批次的进度，第三行显示整个解包任务的总进度。两个进度条都显示百分比和 `当前值/总数`。使用 `--no-verbose` 关闭；重定向输出时实时进度自动禁用，避免日志刷屏。

处理完成后默认只显示一份总体汇总。使用 `--list` 仅显示归档和条目的失败详情：

```powershell
brax .\input -s .\bds-schema --list
```

使用 `--list-all` 可显示普通源文件统计、每个归档结果、失败详情和冲突决策：

```powershell
brax .\input -s .\bds-schema --list-all
```

如果归档容器成功解包，但 MCB 还原或普通 JSON 格式化发生错误，该归档显示为 `[INCOMPLETE]`，不会显示为 `[FAILED]`。只有归档容器本身无法解析时才使用 `[FAILED]`。目录模式下，只有全部归档都无法解包时总体结果才是 `[FAILED]`；只要至少一个归档成功解包，混合结果就是 `[INCOMPLETE]`。

使用 `--report` 会在每个非空归档的输出目录写入 `.brarchive-report.json`。报告属于工具日志，不受 `--json-format` 影响。使用 `--no-empty-dirs` 时，没有生成任何解包文件的归档也不会生成报告。

## 完整参数

```text
-d, --directory
-r, --recursive
    --no-recursive
-s, --schema <path>
-o, --output <path>
-w, --overwrite
-f, --force
-p, --report
    --verbose
    --no-verbose
-l, --list
-L, --list-all
-j, --json-format <pretty|compact>
-J, --format-all-json
    --indent-size <0-10>
    --indent-char <space|tab>
-F, --fail-fast
-D, --discard-failed
    --mcb-only
    --json-only
    --no-empty-dirs
    --split-archives
-i, --in-place
-h, --help
-v, --version
```

退出码：`0` 表示完全成功；`1` 表示参数、schema、冲突交互或其他致命错误，或者全部输入归档都无法解包；`2` 表示由于条目级问题、部分归档失败或 `--fail-fast` 而未完整完成，但并非全部归档都无法解包。
