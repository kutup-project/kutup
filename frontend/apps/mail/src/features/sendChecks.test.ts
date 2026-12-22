import type { MailAccount } from '@kutup/mail-core/api'
import { describe, expect, it } from 'vitest'
import { isNoReplyAddress, leavesAlias, mentionedAttachment, messageIdFrom, otherAddressIn, ownWords } from './sendChecks'
import type { ComposerTarget } from './composerState'

describe('the checks before a send (Proton)', () => {
  it('knows no-reply addresses as Proton does', () => {
    for (const address of ['noreply@shop.test', 'no-reply@shop.test', 'No_Reply@shop.test', 'do.not.reply@bank.test', 'donotreply+x@bank.test', 'alerts-noreply@x.test']) {
      expect(isNoReplyAddress(address), address).toBe(true)
    }
    for (const address of ['reply@x.test', 'nora@x.test', 'support@noreply.test']) {
      expect(isNoReplyAddress(address), address).toBe(false)
    }
  })

  it('finds an attachment mentioned in English or Turkish', () => {
    expect(mentionedAttachment('Hi, please find attached the report.')).toBe('find attached')
    expect(mentionedAttachment('I have\n attached it')).toBe('I have attached')
    expect(mentionedAttachment('Raporu ekte bulabilirsiniz.')).toBe('ekte')
    expect(mentionedAttachment('Dosyayı EKLEDİM, bakar mısın?')).toBe('dosyayı ekledim')
    expect(mentionedAttachment('Bunu dikkate alalım.')).toBeNull()
    expect(mentionedAttachment('Nothing to see here.')).toBeNull()
  })

  it('reads only what the sender wrote: no quote, no signature', () => {
    const signature = '<p>— Ayşe, see attached CV on my site</p>'
    const html = `<p>Thanks!</p><p></p>${signature}<p>On Monday Bob wrote:</p><blockquote><p>I have attached the file</p></blockquote>`
    expect(mentionedAttachment(ownWords({ html }, signature))).toBeNull()
    expect(ownWords({ html: '<p>See attached.</p>' })).toBe('See attached.')
    expect(mentionedAttachment(ownWords({ plain: 'Thanks\n> see attached\n>> find attached' }))).toBeNull()
    expect(mentionedAttachment(ownWords({ plain: 'see attached\n> old' }))).toBe('see attached')
  })
})

describe('writing from an alias', () => {
  const sender = (address: string) => ({ addressId: address, address, name: '', signature: '', publicKey: '', key: {} as never })
  const from = { address: 'shop.x@relay.test', addresses: ['ada@kutup.test', 'ada.old@kutup.test'], senders: [sender('ada@kutup.test'), sender('shop.x@relay.test'), sender('bank.y@relay.test')] }
  it('finds another address of the account, in any case, and not its own', () => {
    expect(otherAddressIn(from, 'On Monday, <a href="mailto:Ada@Kutup.test">Ada</a> wrote')).toBe('ada@kutup.test')
    expect(otherAddressIn(from, 'bank.y@relay.test')).toBe('bank.y@relay.test')
    expect(otherAddressIn(from, 'write to shop.x@relay.test')).toBeNull()
  })
  it('puts the Message-ID on the domain it is from', () => {
    expect(messageIdFrom('u-1@kutup.test', 'shop.x@relay.test')).toBe('u-1@relay.test')
    expect(messageIdFrom('u-1@relay.test', 'shop.x@relay.test')).toBe('u-1@relay.test')
  })
})

describe('leaving an alias', () => {
  const account = { senders: [{ addressId: 'own' }, { addressId: 'al-1' }] } as unknown as MailAccount
  const target = (kind: string, change: object) => ({ kind, ...change }) as unknown as ComposerTarget
  it('is asked about in every message that belongs to one, whoever wrote last', () => {
    for (const kind of ['reply', 'replyAll', 'draft']) {
      for (const direction of ['inbound', 'outbound']) {
        const through = target(kind, { message: { aliasId: 'al-1', direction } })
        expect(leavesAlias(through, 'own', account)).toBe(true)
        expect(leavesAlias(through, null, account)).toBe(true)
        expect(leavesAlias(through, 'al-1', account)).toBe(false)
      }
      expect(leavesAlias(target(kind, { message: { aliasId: null } }), 'own', account)).toBe(false)
    }
  })
  it('is asked about in a draft saved from another address in its conversation', () => {
    const draft = target('draft', { message: { aliasId: null }, conversationAliasId: 'al-1' })
    expect(leavesAlias(draft, 'own', account)).toBe(true)
    expect(leavesAlias(draft, 'al-1', account)).toBe(false)
  })
  it('is asked about when a send taken back lost its alias, not when the writer chose another', () => {
    expect(leavesAlias(target('resume', { fromAddressId: 'al-off' }), 'own', account)).toBe(true)
    expect(leavesAlias(target('resume', { fromAddressId: 'al-1' }), 'own', account)).toBe(false)
    expect(leavesAlias(target('new', {}), 'own', account)).toBe(false)
  })
})
