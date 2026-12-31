import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert } from '@kutup/ui/components/alert'
import { Button } from '@kutup/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@kutup/ui/components/dialog'
import { Field } from '@kutup/ui/components/field'
import { Input } from '@kutup/ui/components/input'
import { apiErrorMessage } from '@kutup/ui/lib/apiError'
import { canonicalName } from '@kutup/drive-source/names'

/** The server's limit for a name. */
const MAX_NAME = 255

/**
 * Name something: a new folder, or a rename. For files with an extension the
 * editors depend on, only the part before it is selected on open, the way
 * desktop file managers do it — the extension stays but is not locked.
 */
export function NameDialog({ open, title, description, ...form }: NameFormProps & { open: boolean; title: string; description?: string }) {
  // Each opening starts anew, also one while the last is still closing.
  const [opening, setOpening] = useState({ open, count: 0 })
  if (opening.open !== open) setOpening({ open, count: opening.count + (open ? 1 : 0) })
  return (
    <Dialog open={open} onOpenChange={(o) => !o && form.onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        <NameForm key={opening.count} {...form} />
      </DialogContent>
    </Dialog>
  )
}

interface NameFormProps {
  /** The name to start from, as it is when the dialog opens. */
  initial: string
  submit: string
  pending: boolean
  error: unknown
  /** Names already in the folder, in canonical form (`canonicalName`): the server's clash check. */
  taken?: ReadonlySet<string>
  /** Whether a failed save means the name is taken (the source's or app's own error shape). */
  nameTaken: (error: unknown) => boolean
  /** Naming something new: the suggested name is submitted as is (a rename
   * left unchanged only closes). */
  creating?: boolean
  onClose: () => void
  onSubmit: (name: string) => void
}

/**
 * The name being typed. Made when the dialog opens, so its box holds the
 * right name, selected, from the first frame: someone who starts typing at
 * once types over it, not after it.
 */
function NameForm({ initial: given, submit, pending, error, taken, nameTaken, creating = false, onClose, onSubmit }: NameFormProps) {
  const { t } = useTranslation()
  const [initial] = useState(given)
  const [value, setValue] = useState(initial)
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    // Select the base name, leaving ".docx" in place.
    const dot = initial.lastIndexOf('.')
    input.current?.setSelectionRange(0, dot > 0 ? dot : initial.length)
  }, [initial])

  const name = value.trim()
  const problem =
    name.length === 0
      ? t('nameDialog.required')
      : name.length > MAX_NAME
        ? t('nameDialog.tooLong', { max: MAX_NAME })
        : /[/\\]/.test(name)
          ? t('nameDialog.slash')
          : (creating || canonicalName(name) !== canonicalName(initial)) && taken?.has(canonicalName(name))
            ? t('nameDialog.taken')
            : null

  function handle(event: FormEvent) {
    event.preventDefault()
    if (!problem && (creating || name !== initial)) onSubmit(name)
    else if (!creating && name === initial) onClose()
  }

  return (
    <form className="space-y-4" onSubmit={handle}>
      <Field label={t('nameDialog.label')} error={value !== initial ? (problem ?? undefined) : undefined} required>
        {(field) => (
          <Input {...field} ref={input} value={value} onChange={(e) => setValue(e.target.value)} autoFocus autoComplete="off" />
        )}
      </Field>
      {error ? (
        <Alert variant="error">{nameTaken(error) ? t('nameDialog.taken') : apiErrorMessage(error, t('nameDialog.failed'))}</Alert>
      ) : null}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <Button type="submit" loading={pending} disabled={Boolean(problem) && name !== initial}>
          {submit}
        </Button>
      </DialogFooter>
    </form>
  )
}
