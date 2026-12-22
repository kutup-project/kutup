/**
 * Proton's checks before a send (`useSendVerifications.tsx`): a no-reply
 * recipient, a missing subject, and an attachment the text mentions but the
 * message lacks. Each asks "Send anyway?" in the composer.
 */
import type { MailAccount } from '@kutup/mail-core/api'
import type { ComposerTarget } from './composerState'

/** Proton's `isNoReplyEmail`: the local part, dots, underscores and hyphens gone, holds "noreply" or "donotreply". */
export function isNoReplyAddress(address: string): boolean {
  const local = address.trim().toLowerCase().split('@')[0] ?? ''
  const folded = local.split('+')[0].replace(/[._-]/g, '')
  return folded.includes('noreply') || folded.includes('donotreply')
}

// Proton's English phrases (`emailAttachment.ts` EN_REGEX).
const EN =
  /see attached|see attachment|see included|is attached|attached is|are attached|attached are|attached to this email|attached to this message|I'm attaching|I am attaching|I've attached|I have attached|I attach|I attached|find attached|find the attached|find included|find the included|attached file|see the attached|see attachments|attached files|see the attachment|here is the attachment|attached you will find/i
// Kutup's Turkish ones (Proton has no Turkish), as whole words: "ekte" is
// never a part of "dikkate".
const TR =
  /(?<![\p{L}\p{N}])(ekte|ekteki|ekli dosya|ekli dosyalar|ek olarak gönder|ek olarak sun|ekledim|ekliyorum|eklenmiştir|iliştirdim|iliştiriyorum|ekte bulabilirsiniz|ekte gönderiyorum|ekte sunuyorum|dosyayı ekledim|dosyaları ekledim)(?![\p{L}\p{N}])/iu

/** The phrase that mentions an attachment, if the text has one (English or Turkish, whatever the app's language). */
export function mentionedAttachment(text: string): string | null {
  const flat = text.replace(/\s+/g, ' ')
  // Turkish in Turkish lower case: "EKLEDİM" is "ekledim", which /i alone misses.
  return flat.match(EN)?.[0] ?? flat.toLocaleLowerCase('tr-TR').match(TR)?.[0] ?? null
}

/**
 * What the sender wrote: the body without the quoted message and without the
 * signature (Proton's `locateBlockquote` and `removeSignatureFromHTMLMessage`),
 * so a mention in the mail answered, or in a signature, never asks.
 */
export function ownWords(body: { html: string } | { plain: string }, signature?: string): string {
  if ('plain' in body) {
    return body.plain
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('>'))
      .join('\n')
  }
  const html = signature ? body.html.split(signature).join('') : body.html
  const doc = new DOMParser().parseFromString(html, 'text/html')
  doc.querySelectorAll('blockquote').forEach((quote) => quote.remove())
  return doc.body.textContent ?? ''
}

/** An address of the account's other than the one it writes from that `written` contains (mail from an alias would give it away). */
export function otherAddressIn(account: Pick<MailAccount, 'address' | 'addresses' | 'senders'>, written: string): string | null {
  const text = written.toLowerCase()
  const others = [...account.addresses, ...account.senders.map((sender) => sender.address)].filter((address) => address !== account.address)
  return others.find((address) => text.includes(address.toLowerCase())) ?? null
}

/** `messageId` on the domain of `address`: its random part stays, so a draft keeps one id per address. */
export function messageIdFrom(messageId: string, address: string): string {
  const domain = address.split('@')[1] ?? ''
  return messageId.endsWith(`@${domain}`) ? messageId : `${messageId.split('@')[0]}@${domain}`
}

/**
 * Whether a message that belongs to an alias would go from another address
 * (`senderId`; null for a shared mailbox), and so show it: a reply in a
 * conversation through the alias, to their message or the account's own; a
 * draft written from it, or in such a conversation; a send taken back whose alias can't send any more.
 */
export function leavesAlias(target: ComposerTarget, senderId: string | null, account: Pick<MailAccount, 'senders'>): boolean {
  switch (target.kind) {
    case 'reply':
    case 'replyAll':
    case 'draft': {
      const alias = target.message.aliasId ?? target.conversationAliasId
      return !!alias && senderId !== alias
    }
    case 'resume':
      return target.fromAddressId !== undefined && senderId !== target.fromAddressId && !account.senders.some((s) => s.addressId === target.fromAddressId)
    default:
      return false
  }
}
