import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ImageLightbox } from './ImageLightbox'
import { notice } from '../notice'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock('../notice', () => ({ notice: { success: vi.fn(), error: vi.fn() } }))
afterEach(() => vi.unstubAllGlobals())
const slides = [{ src: 'data:image/png;base64,AQ==', alt: 'First' }, { src: 'data:image/gif;base64,Ag==', alt: 'Second' }]

it.each(['main', 'panel'])('saves the current image through the %s window service and suppresses duplicate clicks', async surface => {
  let finish!: (path: string | null) => void
  const saveImage = vi.fn(() => new Promise<string | null>(resolve => { finish = resolve }))
  const mainSave = surface === 'main' ? saveImage : vi.fn()
  vi.stubGlobal('gale', { files: { saveImage: mainSave } })
  if (surface === 'panel') vi.stubGlobal('panelWindow', { services: { files: { saveImage } } })
  const props = { open: true, slides, onClose: vi.fn() }
  const view = render(<ImageLightbox {...props} index={0} />)
  const save = await screen.findByRole('button', { name: 'chat.save_image' })
  fireEvent.click(save); fireEvent.click(save)
  expect(saveImage).toHaveBeenCalledExactlyOnceWith(slides[0].src)
  expect(save).toBeDisabled()
  view.rerender(<ImageLightbox {...props} index={1} />)
  expect(saveImage).toHaveBeenCalledOnce()
  await act(async () => finish('/saved/first.png'))
  expect(notice.success).toHaveBeenCalledWith('chat.image_saved')
  await waitFor(() => expect(save).toBeEnabled())
  fireEvent.click(save)
  expect(saveImage.mock.lastCall).toEqual([slides[1].src])
  await act(async () => finish(null))
  expect(notice.success).toHaveBeenCalledOnce()
  expect(notice.error).not.toHaveBeenCalled()
  if (surface === 'panel') expect(mainSave).not.toHaveBeenCalled()
})

it('reports a failed save and lets the user retry', async () => {
  const saveImage = vi.fn().mockRejectedValueOnce(new Error('Disk full')).mockResolvedValue(null)
  vi.stubGlobal('gale', { files: { saveImage } })
  render(<ImageLightbox open slides={slides} onClose={vi.fn()} />)
  const save = await screen.findByRole('button', { name: 'chat.save_image' })
  fireEvent.click(save)
  await waitFor(() => expect(notice.error).toHaveBeenCalledWith('chat.failed_save_image', { description: 'Disk full' }))
  expect(save).toBeEnabled()
  fireEvent.click(save)
  await waitFor(() => expect(saveImage).toHaveBeenCalledTimes(2))
  expect(notice.success).not.toHaveBeenCalled()
})

it.each([
  { src: 'https://example.com/image.png', alt: 'Remote' },
  { src: 'anas-image://original/image.png', path: '/image.png', alt: 'Local' },
  { src: slides[0].src, path: '/image.png', alt: 'Local preview' }
])('does not offer inline export for $alt', slide => {
  render(<ImageLightbox open slides={[slide]} onClose={vi.fn()} />)
  expect(screen.queryByRole('button', { name: 'chat.save_image' })).not.toBeInTheDocument()
})
