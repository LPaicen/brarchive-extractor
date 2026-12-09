# brarchive-extractor

A command-line tool for Minecraft Bedrock resources. Extract `.brarchive` files and restore MCB binary documents to JSON using exported JSON Schemas.

## Installation

Requires Node.js 20 or newer.

```sh
npm install -g brarchive-extractor
```

The installed command is `brax`.

## Usage

Extract an archive, process a directory with schemas, or view all options.

```sh
brax ./entities.brarchive
brax ./input --schema ./schemas
brax --help
```

Results are written beside the input in `<input-name>.unpacked` by default. MCB restoration requires exported JSON Schemas.

User configuration is stored at `~/.brax/schema-config.json`. Set `BRAX_HOME` to use another configuration directory.

## Documentation

Detailed usage, schema setup, and configuration are maintained on GitHub.

- [Usage guide](https://github.com/LPaicen/brarchive-extractor/blob/main/docs/usage.md)
- [Schema configuration](https://github.com/LPaicen/brarchive-extractor/blob/main/docs/schema-config.md)
- [Source and issues](https://github.com/LPaicen/brarchive-extractor)

## License

MIT. [License](https://github.com/LPaicen/brarchive-extractor/blob/main/LICENSE)
