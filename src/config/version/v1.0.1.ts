import { readDomainConfig } from './domain-config.js'
import type { ConfigFormat } from './registry.js'
import { version100Strategies } from './v1.0.0.js'

export const version101Format: ConfigFormat = {
  version: '1.0.1',
  read: (value, contents) => readDomainConfig(value, contents, '1.0.1', [...version100Strategies, 'arraysWithLength']),
}
