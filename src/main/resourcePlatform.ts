import type { ResourcePlatform } from '@shared/platformValue'

export function resourcePlatform(): ResourcePlatform {
  return { platform: process.platform, arch: process.arch }
}
