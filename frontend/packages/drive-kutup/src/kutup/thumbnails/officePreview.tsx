import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { OfficeEditorHandle } from '@kutup/editors/office/OfficeEditor'
import { THUMBNAIL_MAX_SIDE } from '@kutup/crypto/thumbnail'
import { renderPdfFirstPageV1 } from '@kutup/files/mediaPreview'
import { thumbnailsOfPicture, type MadeThumbnails } from '@kutup/files/thumbnails'
import { getAppDirectory } from '@kutup/session/apps'

// Office files' previews at upload (docs/plans/drive-office-previews.md):
// nothing but OnlyOffice lays an office document out, so a hidden,
// read-only editor sandbox opens the file from the plaintext this tab
// already has, prints page one to a PDF (as Office does on Save) and
// closes; PDF.js draws that page here. No session, socket or key goes to
// the sandbox: `live={false}`.

const OfficeEditor = lazy(() => import('@kutup/editors/office/OfficeEditor'))

/** Office files bigger than this get no preview at upload or backfill. */
export const OFFICE_PREVIEW_MAX_BYTES = 20 * 1024 * 1024
/** A preview that has not come by then is dropped (and not retried in this tab). */
export const OFFICE_PREVIEW_TIMEOUT_MS = 60_000

export type OfficeType = 'docx' | 'xlsx' | 'pptx'

/** The office type of a file name, or null: these are the files only OnlyOffice can draw. */
export function officeTypeOf(name: string): OfficeType | null {
  const ext = name.split('.').pop()?.toLowerCase() ?? ''
  return ext === 'docx' || ext === 'xlsx' || ext === 'pptx' ? ext : null
}

/** Whether a file gets an office preview drawn: an office type, and not too big. */
export function wantsOfficePreview(name: string, size: number): boolean {
  return officeTypeOf(name) !== null && size > 0 && size <= OFFICE_PREVIEW_MAX_BYTES
}

interface Request {
  id: number
  fileId: string
  name: string
  bytes: Uint8Array
  fileKey: Uint8Array
  keyGeneration: number
  resolve: (pdf: Uint8Array) => void
  reject: (error: Error) => void
}

let nextId = 1
let current: Request | null = null
let show: ((request: Request | null) => void) | null = null

function settle(request: Request, outcome: { pdf: Uint8Array } | { error: Error }): void {
  if (current !== request) return
  current = null
  show?.(null)
  if ('pdf' in outcome) request.resolve(outcome.pdf)
  else request.reject(outcome.error)
}

/**
 * The document laid out by OnlyOffice, as a PDF. One at a time (the
 * thumbnail queue runs one job at a time); rejects when no previewer is
 * mounted, or after {@link OFFICE_PREVIEW_TIMEOUT_MS}.
 */
export function officePreviewPdf(input: { fileId: string; name: string; bytes: Uint8Array; fileKey: Uint8Array; keyGeneration: number }): Promise<Uint8Array> {
  if (!show) return Promise.reject(new Error('no office previewer in this tab'))
  if (current) return Promise.reject(new Error('an office preview is already being drawn'))
  return new Promise((resolve, reject) => {
    const request: Request = { ...input, id: nextId++, resolve, reject }
    current = request
    setTimeout(() => settle(request, { error: new Error('office preview timed out') }), OFFICE_PREVIEW_TIMEOUT_MS)
    show?.(request)
  })
}

/** An office file's thumbnails: page one printed by OnlyOffice, drawn with PDF.js. */
export async function officeThumbnails(input: { fileId: string; name: string; bytes: Uint8Array; fileKey: Uint8Array; keyGeneration: number }): Promise<MadeThumbnails> {
  const pdf = await officePreviewPdf(input)
  // A spreadsheet prints with gridlines: its top-left corner, readable (as on Save).
  const trim = officeTypeOf(input.name) === 'xlsx' ? { trim: 'corner' as const } : {}
  const png = await renderPdfFirstPageV1(pdf.slice().buffer, THUMBNAIL_MAX_SIDE.lg, undefined, trim)
  return png ? thumbnailsOfPicture(png, true) : {}
}

/**
 * The hidden editor sandbox, mounted once in the Drive tab. It renders
 * nothing until a preview is asked for, then one read-only editor off
 * screen (laid out at a page's size, so OnlyOffice draws), removed once the
 * PDF is back.
 */
export function OfficePreviewer() {
  const [request, setRequest] = useState<Request | null>(null)
  const editor = useRef<OfficeEditorHandle>(null)
  useEffect(() => {
    show = setRequest
    return () => {
      show = null
      if (current) settle(current, { error: new Error('the office previewer closed') })
    }
  }, [])
  if (!request) return null
  return (
    <div
      aria-hidden
      tabIndex={-1}
      className="pointer-events-none fixed left-[-12000px] top-0 h-[1100px] w-[850px] opacity-0"
      data-testid="office-previewer"
    >
      <Suspense fallback={null}>
        <OfficeEditor
          key={request.id}
          ref={editor}
          fileId={request.fileId}
          filename={request.name}
          // Kutup's OnlyOffice origin, as every office editor here.
          officeOrigin={getAppDirectory().editor}
          fileKey={request.fileKey}
          keyGeneration={request.keyGeneration}
          initialBytes={request.bytes}
          readOnly
          live={false}
          onDocumentReady={() => {
            const handle = editor.current
            if (!handle) return settle(request, { error: new Error('editor closed') })
            handle.thumbnailPdf().then(
              (pdf) => settle(request, { pdf }),
              (error: unknown) => settle(request, { error: error instanceof Error ? error : new Error(String(error)) }),
            )
          }}
        />
      </Suspense>
    </div>
  )
}
