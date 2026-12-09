# Schema configuration

## Distribution and loading

The runtime file is `dist/schema-config.json`. `npm run build` copies the repository-root template to this location after TypeScript compilation. Each build refreshes the distributed copy. The npm package includes this file.

Edit the distributed file to customize an installed build. Each schema registry load reads it again. The default location is relative to the compiled configuration module, so the working directory can be chosen freely. Library callers can supply `configPath` to `SchemaRegistry.load()` or `loadSchemaConfig()`.

When the file is absent or ignored, the registry uses empty configuration. Every schema belongs to the built-in `*` domain, root selection uses schema envelopes and inferred titles, and restored documents include `format_version` by default.

## Version 1.0.0

The top-level object requires string `version`, object `schemaDomains`, and object `parsingStrategies`. Missing fields or incorrect top-level types produce a warning and cause the complete file to be ignored.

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

### Version recognition and migration

Numeric version strings contain three decimal components separated by dots, such as `1.0.0`. The special version `legacy` sorts below every numeric version, including `0.0.0`. Only registered format versions can be read. Unknown numeric versions and invalid version values produce a warning and cause the file to be ignored.

The reader parses a supported older format and upgrades the resulting configuration to the latest format in memory. The configuration file is preserved on disk. Supported versions currently include `legacy` and `1.0.0`.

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

## Diagnostics

Configuration warnings use the shared diagnostic formatter and the `[schema-config]` prefix. Unreadable files, invalid JSON, unsupported versions, and invalid required top-level structure cause the file to be ignored. Malformed strategy fields or entries are warned about and skipped while valid entries continue to apply. Unknown fields are warned about and ignored. Duplicate domain IDs are fatal configuration errors.

The shared diagnostics module supplies warning output, error creation, and error formatting for the rest of the application. Tool errors retain their error kind, byte offset, schema path, and original cause.
