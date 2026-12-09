import { KutupLogo } from '@kutup/ui/components/brand'

/** Kutup's logo in the file page's header (`FileChrome.Logo`). */
export function KutupFileLogo({ className }: { className?: string }) {
  return <KutupLogo size={22} className={className} />
}
