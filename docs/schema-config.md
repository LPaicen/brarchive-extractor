# Schema configuration

## Distribution and loading

The user configuration is stored at `~/.brax/schema-config.json` on all supported operating systems. On Windows this normally expands to `%USERPROFILE%\.brax\schema-config.json`. Set the `BRAX_HOME` environment variable to select a different directory. The configuration file inside that directory is named `schema-config.json`.

`npm run build` copies the repository-root template to `dist/schema-config.json`, which is included in the npm package. The first configuration load initializes the user file from this distributed template. Initialization publishes a complete file atomically and preserves a file created by another process. Subsequent loads read the user file, including after npm updates or reinstalls. Edit the user file to customize the tool. All installations using the same configuration directory share it.

Supported older user files are upgraded in memory through the version migration chain. Existing file contents and formatting are preserved on disk. New template entries become available in the distributed `dist/schema-config.json` and can be incorporated into a customized user file.

Library callers can supply `configPath` to `SchemaRegistry.load()` or `loadSchemaConfig()` to select a specific file. This takes precedence over `BRAX_HOME` and the home-directory default. An explicitly selected file is read as supplied. If the user directory cannot be initialized, the distributed template is used for that run. When both the default user file and distributed template are absent, or the selected configuration is ignored, the registry uses empty configuration. Every schema then belongs to the built-in `*` domain, root selection uses schema envelopes and inferred titles, and restored documents include `format_version` by default.

### Moving an existing package-local configuration

For installations that customized `dist/schema-config.json` inside the package, copy that file to `~/.brax/schema-config.json` before updating to this release. When using `BRAX_HOME`, copy it into that directory instead. Create the destination directory first. This one-time migration places the existing customization in the persistent user location for future npm updates.

## Configuration structure

The top-level object requires string `version`, object `schemaDomains`, and object `parsingStrategies`. Missing fields or incorrect top-level types produce a warning and cause the complete file to be ignored.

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

### Version recognition and migration

Numeric version strings contain three decimal components separated by dots, such as `1.0.0`. The special version `legacy` sorts below every numeric version, including `0.0.0`. Only registered format versions can be read. Unknown numeric versions and invalid version values produce a warning and cause the file to be ignored.

The reader parses a supported older format and upgrades the resulting configuration to the latest format in memory. The configuration file is preserved on disk. Supported versions are `legacy`, `1.0.0`, and `1.0.1`. Version `1.0.0` introduced the required top-level structure and domain-specific strategies. Version `1.0.1` adds `arraysWithLength`. Upgrading `1.0.0` supplies an empty array-length strategy. Fields are interpreted according to the declared source version.

A file without `version` is read as legacy when all its top-level fields belong to `schemaDomains`, `documentTypes`, `taggedVariantTitlesWithoutOrdinals`, and `preferredOneOfTypes`. All four legacy fields are optional, so `{}` is valid. A file without `version` that contains any other field receives a missing-version warning and is ignored. An explicit `"version": "legacy"` uses the same legacy field set.

Migration preserves legacy global strategy behavior by assigning the old strategy to every declared domain and the built-in `*` domain. Numeric formats require their declared top-level fields.

### Schema domains

`schemaDomains` maps unique domain IDs to arrays of top-level directory names under `metadata/json_schemas/`, or under the supplied root for a standalone schema directory. Directory matching is case-insensitive. Each directory and all its descendants belong to one domain.

A domain ID is a non-empty string compared case-sensitively after trimming surrounding whitespace. Duplicate domain IDs in the original JSON raise `invalid-option`, including equivalent Unicode escape spellings and IDs that differ only in surrounding whitespace. Directory entries must be single directory names. Invalid entries produce warnings and are skipped. A repeated directory assignment keeps its first valid assignment and warns about later occurrences.

Each domain has independent schema ID, physical file, title, and payload indexes. Directories in the same domain can reference each other. `$ref` resolution and physical filename fallback stay within the source domain. Duplicate normalized `$id` values inside a domain raise `unsupported-schema`. Different domains can contain the same `$id`. Root candidates across several domains raise `unsupported-schema` and list the relevant domains.

The built-in domain ID is `*`. When `schemaDomains` omits `*`, unassigned directories and schema files directly under the scan root join it. Setting `schemaDomains` to `{}` puts every detected schema into this domain.

An explicit `*` entry selects the listed directories for this domain and limits scanning to directories assigned to any configured domain. Other directories and root-level files are skipped before traversal and reading. This example scans the `protocol` directory.

```json
{
  "*": [],
  "protocol": ["protocol"]
}
```

### Domain-specific parsing strategies

`parsingStrategies` maps schema domain IDs to strategy objects. Unknown domain IDs produce a warning and are skipped. The built-in `*` ID is valid even when `schemaDomains` omits it. Every strategy applies to its own domain. Omitted strategies and omitted strategy fields use empty defaults.

`documentTypes` contains payload bindings. Each object requires non-empty string `payloadKey` and string array `schemaTitles`. Optional boolean `includesFormatVersion` defaults to `true`. Set it to `false` for payloads such as `tiers` whose restored document omits `format_version`. An empty title array allows schema envelopes and inferred title candidates to select the root. Payload matching is case-insensitive.

`taggedVariantTitlesWithoutOrdinals` contains schema titles whose `oneOf` representation stores a binary tag even though the exported branches lack `x-ordinal-index`. Each title must be a non-empty string.

`preferredOneOfTypes` contains objects with non-empty strings `schemaTitle` and `preferredType`. The selected type describes the single binary representation of a normalized `oneOf`, such as `array`, `object`, or `string`. Schema title matching trims whitespace, replaces `%20` with spaces, and ignores case.

### Array length overrides in 1.0.1

`arraysWithLength` is an optional array of objects. Each object requires a non-empty `schemaId` string and an `arrays` array. The ID resolves within the strategy's domain using the registry's `$id` normalization. Each entry in `arrays` requires a `path` string and can include `index`.

```json
[
  { "schemaId": "/client/particles/1.27.0/particle_curve_bezier.json", "arrays": [{ "path": "$.nodes", "index": 0 }] },
  { "schemaId": "/VoxelShapes__SerializableVoxelShape.json", "arrays": [{ "path": "$['X Coordinates']" }, { "path": "$['Y Coordinates']" }, { "path": "$['Z Coordinates']" }] }
]
```

Paths use RFC 9535 JSONPath syntax and start at the schema's described value. `$.nodes` selects its `nodes` field. `$` selects an array root. Quoted member names support spaces, punctuation, and escapes. Resolution traverses schema properties, array items, `oneOf` branches, and domain-local `$ref` targets. Wildcards, descendant segments, and tuple indices or slices can select multiple fields. Homogeneous array items and dynamic map values share their item/value schema, so selecting that schema marks every occurrence under the selected field. Filter selectors inspect schema-node metadata during schema loading. [RFC 9535](https://www.rfc-editor.org/rfc/rfc9535.html)

At a `oneOf` location, `index` selects zero-based positions in its branch array. `0`, `[0]`, `[0, 1, 2]`, and `[3, 0, 2]` are valid forms when the selected positions exist. Ordering has no effect. The string `"*"` selects all branches. Omitting `index` also selects all branches. An empty index array selects no branches. Negative, fractional, repeated, or out-of-range indices raise `invalid-option`. An index array may contain only non-negative integers, so `["*"]` raises an error. The selector uses the branch's array position. Binary tags continue to use `x-ordinal-index` where present.

At a location without `oneOf`, `index` is ignored. Selected array schemas always consume the existing MCB unsigned variable-length 32-bit count before decoding elements, including arrays whose `minItems` and `maxItems` are equal and tuple arrays. For unconfigured arrays, the existing rules apply. Homogeneous arrays with equal numeric bounds use that fixed length, other homogeneous arrays read their count, and tuples use their listed item schemas. A prefixed tuple count exceeding its available item schemas raises a decoding error.

Malformed entries and invalid JSONPath expressions produce warnings and are skipped. Missing schema IDs, unmatched paths, and selections that resolve to non-array schemas also produce warnings and are skipped. These checks allow the distributed template to work with partial schema exports. Reference resolution stays within the configured domain. A rule targeting a field through a reference is scoped to that field. A rule targeting the referenced schema itself applies wherever that schema is used.

### Confirmed array fields in the template

The template includes the array fields identified during analysis of the symbolized Education `1.26.30.1` binary and mapped to the available exported schemas. The protocol `NoiseDescriptor` uses the same descriptor layout as the server schema.

| Domain | Schema ID | Paths |
| --- | --- | --- |
| `minecraft` | `/server/biome/1.26.30/NoiseDescriptor.json` | `$.amplitudes` |
| `minecraft` | `/server/entity/1.26.20/minecraft_behavior.jump_around_target.json` | `$.jump_angles` |
| `minecraft` | `/client/particles/1.27.0/particle_curve_bezier.json` | `$.nodes`, index `0` |
| `protocol` | `/NoiseDescriptor.json` | `$.amplitudes` |
| `protocol` | `/VoxelShapes__SerializableVoxelShape.json` | `$['X Coordinates']`, `$['Y Coordinates']`, `$['Z Coordinates']` |
| `protocol` | `/VoxelShapes__SerializableCells.json` | `$.Storage` |
| `protocol` | `/SkinImage.json` | `$.ImageBytes` |
| `protocol` | `/AvailableCommandsPacketConstrainedValueData.json` | `$['Constraint Indices']` |
| `protocol` | `/LegacySetSlot.json` | `$.Slots` |

Other observed `SIZE_MAX` arguments cover strings, object maps, and containers in `shadow_configuration.<platform>.json` or `personaCatalogItemCache.json` whose exported schema IDs were unavailable. The array strategy accepts exported array schemas. The table records the applicable mapped fields.
