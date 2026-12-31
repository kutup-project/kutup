import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import ImageViewer from './ImageViewer'
import { chooseViewer } from './dispatch'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
const displayableImage = vi.hoisted(() => vi.fn())
vi.mock('@kutup/files/thumbnails', () => ({ displayableImage }))

const revoke = vi.fn()
beforeEach(() => {
  displayableImage.mockReset()
  revoke.mockReset()
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response('bytes'))))
  URL.createObjectURL = () => 'blob:made'
  URL.revokeObjectURL = revoke
})

const viewer = (name: string) => <ImageViewer filename={name} blobUrl="blob:original" mimeType="image/heic" />

describe('ImageViewer', () => {
  it('shows what the browser draws as it is', () => {
    render(viewer('a.jpg'))
    expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:original')
    expect(displayableImage).not.toHaveBeenCalled()
  })

  it('converts what the browser refuses, and lets go of it after', async () => {
    displayableImage.mockResolvedValue(new Blob(['jpeg']))
    const { unmount } = render(viewer('a.heic'))
    fireEvent.error(screen.getByRole('img'))
    await waitFor(() => expect(screen.getByRole('img')).toHaveAttribute('src', 'blob:made'))
    expect((displayableImage.mock.calls[0][0] as File).name).toBe('a.heic')
    unmount()
    expect(revoke).toHaveBeenCalledWith('blob:made')
  })

  it('converts RAW without trying it first, and says so when it cannot', async () => {
    displayableImage.mockResolvedValue(null)
    render(viewer('a.dng'))
    expect(screen.queryByRole('img')).toBeNull()
    expect(await screen.findByText('viewer.imageUnreadable')).toBeInTheDocument()
  })

  it('is the viewer for phone and camera pictures', () => {
    for (const name of ['a.HEIC', 'a.heif', 'a.dng', 'a.CR3']) expect(chooseViewer(name)?.kind).toBe('image')
  })
})
