import { describe, expect, it } from 'vitest'
import { localFileHref, localFilePathFromHref, remarkLocalFileLinks } from './localFileLinks'

interface TestNode {
  type: string
  value?: string
  url?: string
  children?: TestNode[]
}

function transform(value: string): TestNode {
  const tree: TestNode = {
    type: 'root',
    children: [{ type: 'paragraph', children: [{ type: 'text', value }] }]
  }
  remarkLocalFileLinks()(tree)
  return tree
}

describe('local file links', () => {
  it('preserves filename punctuation and percent escapes in internal links', () => {
    const path = 'C:\\Users\\user\\report # 100% literal%20.txt'
    expect(localFilePathFromHref(localFileHref(path))).toBe(path)
    expect(localFilePathFromHref('C:%5CUsers%5Cuser%5Creport%20%23%20100%25%20literal%2520.txt?download=1#page')).toBe(path)
  })

  it.each([
    ['generated/kitten-20261210/kitten.png', 'generated/kitten-20261210/kitten.png'],
    ['./report.pdf?download=1#page', './report.pdf'],
    ['notes/%E7%8C%AB%20%23%20100%25%20literal%2520.txt', 'notes/猫 # 100% literal%20.txt'],
    ['images%5Ckitten.png', 'images\\kitten.png']
  ])('recognizes relative file destinations only with project context: %s', (href, path) => {
    expect(localFilePathFromHref(href)).toBeUndefined()
    expect(localFilePathFromHref(href, true)).toBe(path)
    expect(localFilePathFromHref(localFileHref(path), true)).toBe(path)
  })

  it.each(['', '#section', '?query', '//example.com/image.png', 'https://example.com/image.png',
    'mailto:user@example.com', 'javascript:alert(1)', 'data:image/png;base64,AA==', 'images/bad%ZZ.png'])(
    'does not treat URLs, anchors or malformed destinations as relative files: %s', href => {
    expect(localFilePathFromHref(href, true)).toBeUndefined()
  })

  it.each([
    undefined, '', 'https://example.com/file.txt', '//example.com/file.txt',
    'mailto:user@example.com', 'javascript:alert(1)', './report.txt', '#section',
    'C:%5Cbad%ZZ.txt', 'anas-local-file:javascript%3Aalert(1)', 'file://server/%ZZ'
  ])('leaves non-local or malformed destinations out of the local file action: %s', (href) => {
    expect(localFilePathFromHref(href)).toBeUndefined()
  })

  it('links a labeled Windows file path and preserves its label', () => {
    const tree = transform('文件路径：C:\\Users\\user\\Desktop\\cute cat.png')
    const children = tree.children?.[0].children ?? []

    expect(children[0]).toEqual({ type: 'text', value: '文件路径：' })
    expect(children[1]).toMatchObject({
      type: 'link',
      children: [{ type: 'text', value: 'C:\\Users\\user\\Desktop\\cute cat.png' }]
    })
    expect(localFilePathFromHref(children[1].url)).toBe('C:\\Users\\user\\Desktop\\cute cat.png')
  })

  it('links standalone Windows, UNC, and POSIX paths', () => {
    for (const path of [
      'D:\\Downloads\\report.pdf',
      '\\\\server\\share\\report.pdf',
      '/home/user/report.pdf'
    ]) {
      const link = transform(path).children?.[0].children?.[0]
      expect(link?.type).toBe('link')
      expect(localFilePathFromHref(link?.url)).toBe(path)
    }
  })

  it('does not link paths embedded in ordinary prose or existing links', () => {
    const prose = transform('Saved to C:\\Users\\user\\Desktop\\cute_cat.png successfully.')
    expect(prose.children?.[0].children).toEqual([{
      type: 'text',
      value: 'Saved to C:\\Users\\user\\Desktop\\cute_cat.png successfully.'
    }])

    const tree: TestNode = {
      type: 'root',
      children: [{
        type: 'link',
        url: 'https://example.com',
        children: [{ type: 'text', value: 'C:\\existing\\link.txt' }]
      }]
    }
    remarkLocalFileLinks()(tree)
    expect(tree.children?.[0].url).toBe('https://example.com')
    expect(tree.children?.[0].children?.[0].type).toBe('text')
  })

  it('links an inline-code path without touching code blocks', () => {
    const tree: TestNode = {
      type: 'root',
      children: [{ type: 'inlineCode', value: 'C:\\Users\\user\\report.txt' }, {
        type: 'code',
        value: 'C:\\Users\\user\\script.ps1'
      }]
    }
    remarkLocalFileLinks()(tree)

    expect(tree.children?.[0]).toMatchObject({
      type: 'link',
      children: [{ type: 'text', value: 'C:\\Users\\user\\report.txt' }]
    })
    expect(tree.children?.[1]).toEqual({
      type: 'code',
      value: 'C:\\Users\\user\\script.ps1'
    })
  })
})
