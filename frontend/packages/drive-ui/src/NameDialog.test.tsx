// @vitest-environment jsdom
import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { NameDialog } from './NameDialog'

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }))

function renderDialog(creating: boolean) {
  const onSubmit = vi.fn()
  const onClose = vi.fn()
  render(
    <NameDialog
      open
      title="Name"
      initial="Untitled folder"
      submit="Save"
      pending={false}
      error={null}
      nameTaken={() => false}
      creating={creating}
      onClose={onClose}
      onSubmit={onSubmit}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  return { onSubmit, onClose }
}

describe('NameDialog', () => {
  it('makes something new under the suggested name when it is left as is', () => {
    const { onSubmit, onClose } = renderDialog(true)
    expect(onSubmit).toHaveBeenCalledWith('Untitled folder')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('only closes a rename left unchanged', () => {
    const { onSubmit, onClose } = renderDialog(false)
    expect(onSubmit).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })

  it("says the name is taken when the caller's check says so", () => {
    const failure = new Error('409')
    render(
      <NameDialog
        open
        title="Name"
        initial="Notes"
        submit="Save"
        pending={false}
        error={failure}
        nameTaken={(error) => error === failure}
        onClose={vi.fn()}
        onSubmit={vi.fn()}
      />,
    )
    expect(screen.getByText('nameDialog.taken')).toBeInTheDocument()
  })

  it('opens on the name it was given, its base name selected, never first on the one before', () => {
    const dialog = (initial: string | null) => (
      <NameDialog open={initial !== null} title="Rename" initial={initial ?? ''} submit="Save" pending={false} error={null} nameTaken={() => false} onClose={vi.fn()} onSubmit={vi.fn()} />
    )
    const field = () => screen.getByRole<HTMLInputElement>('textbox')
    const { rerender } = render(dialog('notes.txt'))
    // Selected at once: what is typed right after opening replaces the name
    // (it went after it, "DocsDOCS", while the selection waited for a frame).
    expect([field().value, field().selectionStart, field().selectionEnd]).toEqual(['notes.txt', 0, 5])
    rerender(dialog(null))
    const shown = new Set<string>()
    const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!
    Object.defineProperty(HTMLInputElement.prototype, 'value', {
      ...value,
      set(this: HTMLInputElement, next: string) {
        shown.add(next)
        value.set!.call(this, next)
      },
    })
    try {
      rerender(dialog('Docs'))
    } finally {
      Object.defineProperty(HTMLInputElement.prototype, 'value', value)
    }
    expect(shown.has('notes.txt')).toBe(false)
    expect([field().value, field().selectionStart, field().selectionEnd]).toEqual(['Docs', 0, 4])
  })

  it('keeps what is being typed when the name changes behind it', () => {
    const dialog = (initial: string) => (
      <NameDialog open title="Rename" initial={initial} submit="Save" pending={false} error={null} nameTaken={() => false} onClose={vi.fn()} onSubmit={vi.fn()} />
    )
    const { rerender } = render(dialog('Notes'))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Plans' } })
    rerender(dialog('Renamed elsewhere'))
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('Plans')
  })
})
