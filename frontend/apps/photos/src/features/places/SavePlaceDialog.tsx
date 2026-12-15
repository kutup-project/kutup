import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import { PLACE_RADII_KM, type SavedPlace } from '@kutup/crypto/photosLibrary'
import { Button } from '@kutup/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@kutup/ui/components/dialog'
import { Field } from '@kutup/ui/components/field'
import { Input } from '@kutup/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@kutup/ui/components/select'
import { useLibraryContext } from '../library/libraryContext'

/** A place's name, at most this many characters (Rust checks it too). */
const MAX_NAME = 100
/** Ente's default radius. */
const DEFAULT_RADIUS_KM = 40

/**
 * Save a place (docs/plans/photos-saved-places.md): a new one at `centre`,
 * or `place` renamed, re-sized or moved to `centre`. `onSaved` gets it once
 * stored.
 */
export function SavePlaceDialog({ open, onClose, centre, place, onSaved }: {
  open: boolean
  onClose: () => void
  /** Where it is: a photo's point or the map's centre; for an edit, the place's own unless moved. */
  centre: { lat: number; lon: number }
  place?: SavedPlace
  onSaved?: (place: SavedPlace) => void
}) {
  const { t } = useTranslation()
  const { marks } = useLibraryContext()
  const [name, setName] = useState(place?.name ?? '')
  const [radius, setRadius] = useState<number>(place?.radiusKm ?? DEFAULT_RADIUS_KM)
  const [pending, setPending] = useState(false)
  useEffect(() => {
    if (!open) return
    setName(place?.name ?? '')
    setRadius(place?.radiusKm ?? DEFAULT_RADIUS_KM)
  }, [open, place])
  const save = async () => {
    const saved: SavedPlace = { id: place?.id ?? crypto.randomUUID(), name: name.trim(), lat: centre.lat, lon: centre.lon, radiusKm: radius }
    setPending(true)
    try {
      await marks.savePlace(saved)
      toast.success(t('savedPlaces.saved', { name: saved.name }))
      onSaved?.(saved)
      onClose()
    } catch {
      toast.error(t('savedPlaces.failed'))
    } finally {
      setPending(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="save-place-dialog">
        <DialogHeader>
          <DialogTitle>{place ? t('savedPlaces.editTitle') : t('savedPlaces.newTitle')}</DialogTitle>
          <DialogDescription>{t('savedPlaces.private')}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim()) void save()
          }}
        >
          <Field label={t('savedPlaces.name')}>
            {(field) => (
              <Input {...field} autoFocus value={name} maxLength={MAX_NAME} onChange={(e) => setName(e.target.value)} data-testid="save-place-name" />
            )}
          </Field>
          <Field label={t('savedPlaces.radius')}>
            {(field) => (
              <Select value={String(radius)} onValueChange={(value) => setRadius(Number(value))}>
                <SelectTrigger id={field.id} data-testid="save-place-radius">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PLACE_RADII_KM.map((km) => (
                    <SelectItem key={km} value={String(km)}>
                      {t('savedPlaces.km', { count: km })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </Field>
          <p className="font-mono text-xs text-muted-foreground">
            {centre.lat.toFixed(5)}, {centre.lon.toFixed(5)}
          </p>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={pending || !name.trim()} data-testid="save-place-submit">
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
