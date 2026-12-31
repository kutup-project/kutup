import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { ConfirmDestructive } from '@kutup/ui/components/confirm-destructive'
import { Field } from '@kutup/ui/components/field'
import { Input } from '@kutup/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@kutup/ui/components/select'
import { useBlockLink, type BlockReason, type LinkToBlock } from './api'

const BLOCK_REASONS: BlockReason[] = ['legalOrder', 'abuse', 'other']

/** Why a link is blocked, and the order's number, before it is. */
export function BlockLinkDialog({ link, onClose }: { link: LinkToBlock & { ownerUsername: string }; onClose: () => void }) {
  const { t } = useTranslation()
  const block = useBlockLink()
  const [reason, setReason] = useState<BlockReason>('legalOrder')
  const [reference, setReference] = useState('')
  return (
    <ConfirmDestructive
      open
      onOpenChange={(o) => !o && onClose()}
      title={t('admin.reports.blockTitle')}
      description={
        <div className="space-y-3">
          <p>{t('admin.reports.blockDescription', { name: link.ownerUsername })}</p>
          {link.shareType === 'calendar' ? <p>{t('admin.links.wholeCalendar')}</p> : null}
          <Select value={reason} onValueChange={(value) => setReason(value as BlockReason)}>
            <SelectTrigger aria-label={t('admin.reports.blockReason')}>
              <SelectValue placeholder={t('admin.reports.blockReason')} />
            </SelectTrigger>
            <SelectContent>
              {BLOCK_REASONS.map((r) => (
                <SelectItem key={r} value={r}>
                  {t(`admin.reports.blockReasons.${r}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Field label={t('admin.reports.blockReference')} description={t('admin.reports.blockReferenceHint')}>
            {(field) => <Input {...field} value={reference} maxLength={200} onChange={(e) => setReference(e.target.value)} />}
          </Field>
        </div>
      }
      submit={t('admin.reports.block')}
      pending={block.isPending}
      error={block.error}
      errorFallback={t('admin.reports.actionFailed')}
      onConfirm={() =>
        block.mutate(
          { link, reason, reference },
          {
            onSuccess: () => {
              toast.success(t('admin.reports.blocked'))
              onClose()
            },
          },
        )
      }
    />
  )
}
