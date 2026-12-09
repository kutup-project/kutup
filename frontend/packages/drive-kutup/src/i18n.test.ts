import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mergeMessages } from '@kutup/i18n'
import { checkLocales } from '@kutup/i18n/testing'
import sharedEn from '@kutup/i18n/locales/en.json'
import sharedTr from '@kutup/i18n/locales/tr.json'
import screensEn from '@kutup/drive-screens/locales/en.json'
import screensTr from '@kutup/drive-screens/locales/tr.json'
import editorsEn from '@kutup/editors/locales/en.json'
import editorsTr from '@kutup/editors/locales/tr.json'
import en from './locales/en.json'
import tr from './locales/tr.json'

// Kutup's source's own strings (sharing dialogs, upload, copy and move toasts, the
// signature banner, the file page's way back): every key it asks for is in this package,
// the shared messages, the Drive screens' or the editors' (which it is mounted with),
// whatever app loads it.
describe('Kutup\'s source\'s locales', () => {
  it('define every key the source uses, identically in en and tr, none empty', () => {
    const report = checkLocales({
      en: mergeMessages(mergeMessages(mergeMessages(sharedEn, screensEn), editorsEn), en),
      tr: mergeMessages(mergeMessages(mergeMessages(sharedTr, screensTr), editorsTr), tr),
      sourceDirs: [join(__dirname)],
    })
    expect(report).toEqual({ onlyInEn: [], onlyInTr: [], empty: [], missing: [] })
  })
})
