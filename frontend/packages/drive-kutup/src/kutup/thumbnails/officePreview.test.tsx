// @vitest-environment jsdom
import { render, waitFor } from '@testing-library/react'
import { forwardRef, useEffect, useImperativeHandle } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Office previews at upload (docs/plans/drive-office-previews.md): only
// office files of 20 MB or less; one hidden read-only editor at a time,
// which asks for page one once the document is laid out; a preview that
// does not come in time is dropped.

const thumbnailPdf = vi.hoisted(() => vi.fn())
const editorProps = vi.hoisted(() => [] as Record<string, unknown>[])
vi.mock('@kutup/editors/office/OfficeEditor', () => ({
  default: forwardRef(function FakeOfficeEditor(props: Record<string, unknown>, ref) {
    useImperativeHandle(ref, () => ({ thumbnailPdf, save: vi.fn(), logPosition: vi.fn() }))
    useEffect(() => {
      editorProps.push(props)
      ;(props.onDocumentReady as () => void)()
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return null
  }),
}))

// Kutup's OnlyOffice origin, which the hidden editor is given.
vi.mock('@kutup/session/apps', () => ({ getAppDirectory: () => ({ editor: 'https://editor.example' }) }))

const { OFFICE_PREVIEW_MAX_BYTES, OFFICE_PREVIEW_TIMEOUT_MS, OfficePreviewer, officePreviewPdf, officeTypeOf, wantsOfficePreview } = await import('./officePreview')

const input = { fileId: 'f1', name: 'plan.docx', bytes: new Uint8Array([1, 2]), fileKey: new Uint8Array(32), keyGeneration: 1 }

afterEach(() => {
  vi.useRealTimers()
  thumbnailPdf.mockReset()
  editorProps.length = 0
})

describe('which files get an office preview', () => {
  it('is Word, Excel and PowerPoint files, up to the size limit', () => {
    expect(['a.docx', 'b.XLSX', 'c.pptx', 'd.pdf', 'e.doc', 'f.txt'].map(officeTypeOf)).toEqual(['docx', 'xlsx', 'pptx', null, null, null])
    expect(wantsOfficePreview('a.docx', 1024)).toBe(true)
    expect(wantsOfficePreview('a.docx', OFFICE_PREVIEW_MAX_BYTES)).toBe(true)
    expect(wantsOfficePreview('a.docx', OFFICE_PREVIEW_MAX_BYTES + 1)).toBe(false)
    expect(wantsOfficePreview('a.docx', 0)).toBe(false)
    expect(wantsOfficePreview('a.pdf', 1024)).toBe(false)
  })
})

describe('the hidden previewer', () => {
  it('is refused when no previewer is mounted', async () => {
    await expect(officePreviewPdf(input)).rejects.toThrow('no office previewer')
  })

  it('opens the file read-only with no live session, and returns page one as a PDF', async () => {
    const pdf = new Uint8Array([37, 80, 68, 70])
    thumbnailPdf.mockResolvedValue(pdf)
    const view = render(<OfficePreviewer />)
    const result = officePreviewPdf(input)
    await waitFor(() => expect(thumbnailPdf).toHaveBeenCalledTimes(1))
    expect(editorProps[0]?.officeOrigin).toBe('https://editor.example')
    await expect(result).resolves.toBe(pdf)
    expect(editorProps[0]).toMatchObject({ readOnly: true, live: false, filename: 'plan.docx', initialBytes: input.bytes })
    // The frame is gone once the PDF is back.
    await waitFor(() => expect(view.queryByTestId('office-previewer')).toBeNull())
    view.unmount()
  })

  it('drops a preview that does not come in time, and is free for the next', async () => {
    // Fake time that still moves with real time, so waitFor works; the 60 s
    // limit is jumped over, not waited out.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'], shouldAdvanceTime: true })
    thumbnailPdf.mockReturnValue(new Promise(() => {}))
    const view = render(<OfficePreviewer />)
    const pending = officePreviewPdf(input)
    const failed = expect(pending).rejects.toThrow('timed out')
    await waitFor(() => expect(thumbnailPdf).toHaveBeenCalledTimes(1))
    vi.advanceTimersByTime(OFFICE_PREVIEW_TIMEOUT_MS + 1)
    await failed
    thumbnailPdf.mockResolvedValue(new Uint8Array([1]))
    const next = officePreviewPdf({ ...input, fileId: 'f2' })
    await waitFor(() => expect(thumbnailPdf).toHaveBeenCalledTimes(2))
    await expect(next).resolves.toEqual(new Uint8Array([1]))
    view.unmount()
  })
})
