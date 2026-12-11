import { fireEvent, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const previewMocks = vi.hoisted(() => ({
  loadAttachmentPreview: vi.fn(),
  showItemInFolder: vi.fn(),
  openExternalUrl: vi.fn()
}))

vi.mock('./attachmentPreviewLoader', () => previewMocks)

import { MarkdownText, MarkdownWorkspaceProjectProvider } from './MarkdownText'

beforeEach(() => {
  Object.defineProperty(window, 'gale', {
    configurable: true,
    value: {
      files: { showItemInFolder: previewMocks.showItemInFolder.mockReset().mockResolvedValue('') },
      app: { openExternalUrl: previewMocks.openExternalUrl.mockReset().mockResolvedValue('') }
    }
  })
  previewMocks.loadAttachmentPreview.mockReset().mockResolvedValue({
    path: '/workspace/images/avatar.png',
    mimeType: 'image/png',
    src: 'data:image/png;base64,AQ=='
  })
})

describe('Markdown local files and images', () => {
  it('opens a relative file link in the same project used by its inline image', async () => {
    const path = 'generated/kitten-20261210/kitten.png'
    const absolute = `/Users/user/Documents/${path}`
    const text = `[查看原图](${path})\n\n![小猫图片](${path})\n\n已保存至：\`${absolute}\`。`
    const view = render(<MarkdownWorkspaceProjectProvider projectId="project-a">
      <MarkdownText text={text} />
    </MarkdownWorkspaceProjectProvider>)
    await waitFor(() => expect(previewMocks.loadAttachmentPreview).toHaveBeenCalledWith(
      path, { mode: 'thumbnail', projectId: 'project-a' }
    ))
    fireEvent.click(view.getByRole('link', { name: '查看原图' }))
    await waitFor(() => expect(previewMocks.showItemInFolder).toHaveBeenCalledWith(path, 'project-a'))
    fireEvent.click(view.getByRole('link', { name: absolute }))
    await waitFor(() => expect(previewMocks.showItemInFolder).toHaveBeenCalledWith(absolute, 'project-a'))
    expect(previewMocks.openExternalUrl).not.toHaveBeenCalled()
  })

  it('passes decoded relative filenames with the current project after switching context', async () => {
    const text = '[Report](notes/report%20%23%20100%25%20literal%2520.pdf?download=1#page)'
    const content = (id: string) => <MarkdownWorkspaceProjectProvider projectId={id}><MarkdownText text={text} /></MarkdownWorkspaceProjectProvider>
    const view = render(content('project-a'))
    view.rerender(content('project-b'))
    fireEvent.click(view.getByRole('link', { name: 'Report' }))
    await waitFor(() => expect(previewMocks.showItemInFolder).toHaveBeenCalledExactlyOnceWith('notes/report # 100% literal%20.pdf', 'project-b'))
    expect(previewMocks.openExternalUrl).not.toHaveBeenCalled()
  })
  it('resolves document-relative images against the Markdown file, including encoded filename characters', async () => {
    render(<MarkdownText text="![Local](./images/photo%20%231.png)" documentPath="/skills/demo/SKILL.md" />)
    await waitFor(() => expect(previewMocks.loadAttachmentPreview).toHaveBeenCalledWith(
      '/skills/demo/images/photo #1.png', { mode: 'thumbnail', projectId: undefined }
    ))
  })

  it('resolves document-relative links through the existing local file action', async () => {
    const view = render(<MarkdownText text="[Guide](../guide.md)" documentPath="/skills/demo/SKILL.md" />)
    fireEvent.click(view.getByRole('link', { name: 'Guide' }))
    await waitFor(() => expect(previewMocks.showItemInFolder).toHaveBeenCalledWith('/skills/guide.md'))
  })

  it.each([
    ['C:\\Users\\user\\Desktop\\职业装全身照.png', 'C:\\Users\\user\\Desktop\\职业装全身照.png'],
    ['<C:/Pictures/职业装 %23 100%25.png>', 'C:/Pictures/职业装 # 100%.png'],
    ['file:///C:/Pictures/%E8%81%8C%E4%B8%9A%E8%A3%85%20%231.png', 'C:\\Pictures\\职业装 #1.png'],
    ['file://server/share/report.pdf', '\\\\server\\share\\report.pdf'],
    ['/home/user/report.pdf?raw=1#page', '/home/user/report.pdf']
  ])('reveals an explicit local file link without navigating the chat: %s', async (destination, expectedPath) => {
    const view = render(<MarkdownText text={`- **文件**：[职业装全身照.png](${destination})`} />)
    const link = view.getByRole('link', { name: '职业装全身照.png' })
    expect(fireEvent.click(link)).toBe(false)
    await waitFor(() => expect(previewMocks.showItemInFolder).toHaveBeenCalledExactlyOnceWith(expectedPath))
    expect(previewMocks.openExternalUrl).not.toHaveBeenCalled()
  })

  it.each(['', 'javascript:alert%281%29'])('prevents an empty or filtered link from reloading the chat: %s', (destination) => {
    const view = render(<MarkdownText text={`[Invalid link](${destination})`} />)
    expect(fireEvent.click(view.getByText('Invalid link'))).toBe(false)
    expect(previewMocks.showItemInFolder).not.toHaveBeenCalled()
    expect(previewMocks.openExternalUrl).not.toHaveBeenCalled()
  })

  it('keeps web links on the external URL action', async () => {
    const view = render(<MarkdownWorkspaceProjectProvider projectId="project-a"><MarkdownText text="[Website](https://example.com/report.pdf)" /></MarkdownWorkspaceProjectProvider>)
    expect(fireEvent.click(view.getByRole('link', { name: 'Website' }))).toBe(false)
    await waitFor(() => expect(previewMocks.openExternalUrl).toHaveBeenCalledExactlyOnceWith('https://example.com/report.pdf'))
    expect(previewMocks.showItemInFolder).not.toHaveBeenCalled()
  })

  it.each([
    ['C:\\Users\\user\\Pictures\\002.png', 'C:\\Users\\user\\Pictures\\002.png'],
    ['<C:\\Pictures\\鱼缸 %23 100%25.png>', 'C:\\Pictures\\鱼缸 # 100%.png'],
    ['<C:/Pictures/鱼缸 %23 100%25.png>', 'C:/Pictures/鱼缸 # 100%.png'],
    ['</Pictures/鱼缸 %23 100%25.png>', '/Pictures/鱼缸 # 100%.png'],
    ['file:///C:/Pictures/%E9%B1%BC%E7%BC%B8%20%23%20100%25.png', 'C:\\Pictures\\鱼缸 # 100%.png']
  ])('loads a local Markdown image from %s', async (destination, expectedPath) => {
    const view = render(<MarkdownText text={`![Fish tank](${destination})`} />)

    await waitFor(() => expect(previewMocks.loadAttachmentPreview).toHaveBeenCalledWith(
      expectedPath, { mode: 'thumbnail', projectId: undefined }
    ))
    expect(await view.findByRole('img', { name: 'Fish tank' })).toHaveAttribute('src', 'data:image/png;base64,AQ==')
  })

  it.each(['', 'javascript:invalid'])('shows a failure instead of loading forever for an invalid image source: %s', async (source) => {
    const view = render(<MarkdownText text={`![Invalid image](${source})`} />)

    expect(await view.findByText('Invalid image: chat.image_preview_failed')).toBeVisible()
    expect(previewMocks.loadAttachmentPreview).not.toHaveBeenCalled()
    expect(view.queryByText('common.loading')).not.toBeInTheDocument()
  })

  it.each([false, true])('reveals the resolved image file while original loading is pending: %s', async (pending) => {
    const resolvedPath = 'D:\\workspace\\images\\avatar.png'
    previewMocks.loadAttachmentPreview.mockImplementation(async (_path, options) => {
      if (pending && options.mode === 'original') return new Promise(() => {})
      return {
        path: resolvedPath,
        mimeType: 'image/png',
        src: options.mode === 'original' ? 'anas-image://local/avatar' : 'data:image/png;base64,AQ=='
      }
    })
    const view = render(
      <MarkdownWorkspaceProjectProvider projectId="project-a">
        <MarkdownText text="![Avatar](images/avatar.png)" />
      </MarkdownWorkspaceProjectProvider>
    )

    fireEvent.click(await view.findByRole('button', { name: 'Avatar' }))
    if (!pending) {
      await waitFor(() => expect(view.getByRole('dialog').querySelector('img'))
        .toHaveAttribute('src', 'anas-image://local/avatar'))
    }
    fireEvent.click(await view.findByRole('button', { name: 'chat.show_attachment_in_folder' }))

    await waitFor(() => expect(previewMocks.showItemInFolder).toHaveBeenCalledWith(resolvedPath))
  })

  it('loads a relative image through the current project context', async () => {
    const view = render(
      <MarkdownWorkspaceProjectProvider projectId="project-a">
        <MarkdownText text="![Avatar](images/avatar.png)" />
      </MarkdownWorkspaceProjectProvider>
    )

    await waitFor(() => expect(previewMocks.loadAttachmentPreview).toHaveBeenCalledWith(
      'images/avatar.png',
      { mode: 'thumbnail', projectId: 'project-a' }
    ))
    await waitFor(() => expect(view.getByRole('img', { name: 'Avatar' }))
      .toHaveAttribute('src', 'data:image/png;base64,AQ=='))
  })
})

describe('Markdown document navigation', () => {
  it('keeps slash commands as code in documents while chat still links local paths', () => {
    const text = '`/name@user arguments`\n\n`/workspace/file.md`\n\n[Guide](./USER_GUIDE.en.md)'
    const view = render(<MarkdownText text={text} onNavigate={vi.fn()} />)
    expect(view.getAllByRole('link')).toHaveLength(1)
    expect(view.getByText('/name@user arguments').tagName).toBe('CODE')
    expect(view.getByText('/workspace/file.md').tagName).toBe('CODE')

    view.rerender(<MarkdownText text={text} />)
    expect(view.getByRole('link', { name: '/workspace/file.md' })).toHaveAttribute('href', expect.stringContaining('anas-local-file:'))
  })
})
