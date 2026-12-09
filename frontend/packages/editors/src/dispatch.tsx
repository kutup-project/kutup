// The editor components, loaded on demand: CodeMirror, Excalidraw and the
// OnlyOffice bridge are each large and only one is ever needed per page.
// Which one a file gets is editorKindFor()'s decision (./editorKind).
import { lazy, type ForwardRefExoticComponent, type RefAttributes } from 'react'
import type { CollabCrypto } from '@kutup/collab/crypto'
import type { OfficeEditorHandle, OfficePresence } from './office/OfficeEditor'
import type { OpenDocument, SessionBase } from './store'
import type { WhiteboardEditorHandle } from './whiteboard/WhiteboardEditor'

export const TextCollabEditor = lazy(() => import('./text/TextCollabEditor'))
// Cast through unknown so TypeScript understands the lazy-wrapped component
// still carries forwardRef's RefAttributes shape — the file page attaches a
// ref to drive save().
export const OfficeEditor = lazy(() => import('./office/OfficeEditor')) as unknown as
  ForwardRefExoticComponent<OfficeEditorProps & RefAttributes<OfficeEditorHandle>>
export const WhiteboardEditor = lazy(() => import('./whiteboard/WhiteboardEditor')) as unknown as
  ForwardRefExoticComponent<WhiteboardEditorProps & RefAttributes<WhiteboardEditorHandle>>

export interface OfficeEditorProps {
  fileId: string
  filename: string
  /** OnlyOffice's origin (the store's `officeOrigin`; a public link's page: Kutup's). */
  officeOrigin: string
  /** Decrypted file bytes (the OOXML blob, or the PDF). */
  initialBytes?: Uint8Array
  /** Fires when inner.html intercepts Cmd/Ctrl+S inside the OO iframe. */
  onSaveShortcut?: () => void
  /** View-only access. */
  readOnly?: boolean
  /** The version `initialBytes` came from and its log position. */
  base?: SessionBase
  /** Claim `base` as the room's new base once (after a restore). */
  resetBase?: boolean
  /** The session's base is elsewhere: reopen from it (latest when omitted); `reset`: it was replaced. */
  onOutdated?: (base?: SessionBase, reset?: boolean) => void
  /** Live editing's crypto (`DocumentStore.crypto`); null: no live editing (a public link's page). */
  collab: CollabCrypto | null
  /** The person editing; null when nobody is signed in. */
  presence: OfficePresence | null
}

export interface WhiteboardEditorProps {
  fileId: string
  filename: string
  /** The open document: its pictures and frames go through the store for it. */
  doc: OpenDocument
  /** Decrypted .excalidraw JSON bytes if the file already exists. */
  initialBytes?: Uint8Array
  /** View-only access. */
  readOnly?: boolean
  /** The version `initialBytes` came from and its log position. */
  base?: SessionBase
  /** Claim `base` as the room's new base once (after a restore). */
  resetBase?: boolean
  /** The file was replaced (a new version from Drive, a restore): reopen from the newest. */
  onOutdated?: (base?: SessionBase, reset?: boolean) => void
}
