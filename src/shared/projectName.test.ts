import { describe, expect, it } from 'vitest'
import { getProjectFolderName } from './projectName'

describe('project folder names', () => {
  it.each([
    ['/work/client\\alpha', 'client\\alpha'],
    ['/work/repository\\', 'repository\\'],
    ['/work/client\\alpha///', 'client\\alpha'],
    ['/work/\\', '\\'],
    ['/work/目录名称/', '目录名称'],
    ['/', '']
  ])('preserves POSIX directory names in %s', (folder, expected) => {
    expect(getProjectFolderName(folder, false)).toBe(expected)
  })

  it.each([
    ['D:\\Work\\目录名称\\', '目录名称'],
    ['D:/Work\\目录名称/', '目录名称'],
    ['\\\\server\\share\\目录名称\\', '目录名称'],
    ['D:\\', ''],
    ['D:/', '']
  ])('recognizes Windows separators and drive roots in %s', (folder, expected) => {
    expect(getProjectFolderName(folder, true)).toBe(expected)
  })
})
