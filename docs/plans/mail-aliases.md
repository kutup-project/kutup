# Mail aliases ("hide my email")

Status: **built 2026-12-22**; live once a server has `MAIL_ALIAS_DOMAIN`
and its DNS records (docs/self-hosting.md, "Aliases"). It updates the
plan agreed 2026-10-10 (branch `feat/mail-aliases`), which predates custom
domains, account ids, shared mailboxes' own signers and encrypted account
records. What changed is listed in §9. The roadmap entry is
"Aliases ('hide my email')"; the parity row is in
[`mail-parity.md`](mail-parity.md).

## 1. What it is

An address for each site or person you would rather not give your real one:
`netflix.k7f2q@relay.kutup.dev`. Its mail reaches your inbox, marked with the
alias. You answer, or write first, from the alias, and the other side never
learns your address. When it leaks, turn it off.

## 2. Proton

SimpleLogin, now in Proton Pass (`WebClients/packages/pass`:
`lib/alias/alias.requests.ts`, `types/api/pass.ts`,
`components/Item/Alias/`):

- The person picks a **prefix**; the server offers **signed suffixes**, so
  no client can make up another's. Random aliases too.
- Each has a display name, a note, an on/off switch and counts of forwarded,
  replied and blocked mail.
- Whoever writes to an alias becomes its **contact** and can be blocked. A
  contact has a **reverse alias**, an address the person's own mailbox writes
  to so the mail leaves as the alias.
- It forwards to one or more verified mailboxes, outside ones included.
- 10 free, more when paid; also on the person's own domains.

Kutup is the mailbox, so it needs no forwarding and no reverse-alias
addresses: the composer writes From the alias. Proton's alias service can
read each alias's name and note; Kutup's server cannot (§3).

## 3. The address and what is kept

- `prefix.suffix@<alias domain>`: the prefix typed (letters, digits, `-`,
  `_`, up to 30) or a word picked at random; the suffix five random letters
  and digits. The server offers suffixes signed for an hour and checks the
  signature when the alias is made.
- **The alias domain** is `relay.<domain>` (decided 2026-10-20), set by
  `MAIL_ALIAS_DOMAIN`; unset, the server has no aliases and Mail shows none.
- **Name, site and note are encrypted**: one account record per alias (a new
  scope `mailAliases`), sealed under the master key and filed under a hashed
  id, as event colours are. The server cannot read which site an alias is
  for. It does see the address itself, prefix included; the form says so.
- **The server knows whose alias it is**: it has to deliver the mail and
  apply the limits. The promise is towards everyone else.
- **Off** refuses mail and can be turned on again. **Delete** puts the alias
  in a trash, as Proton's: it refuses mail and can be restored; deleting it
  there is final. The address is kept as a tombstone and never given out
  again, also after its owner's account is deleted; its key stays with the
  owner, so old mail still opens.

## 4. Keys that don't name the owner

`GET /mail/keys` answers a person's address with their account id and lists
signed by their account authority. For an alias that would give the owner
away to any Kutup user who looked it up. So an alias is answered as a shared
mailbox is (`mail_group.rs`):

- its own OpenPGP key, made in the owner's browser, its secret sealed under
  the master key;
- its own **signing key** for its key lists, also the owner's, unrelated to
  the account's. The server stores the chain and cannot add or swap a key
  (the October plan had the server sign, which would have let it);
- the lookup carries no account id, authority or binding. WKD on the alias
  domain serves the same key to outside OpenPGP users.

## 5. Receiving

- RCPT on the alias domain: an alias that is on, with an active owner and
  room in their storage, is taken; anything else gets the same `550 5.1.1`,
  so off, deleted and never-made look alike. No catch-all.
- Encrypted on arrival to the alias's key, stored in the owner's mailbox,
  marked "via netflix.k7f2q@…". The person's filters and spam rules apply.
- **Contacts:** each sender becomes the alias's contact, with counts. Mail
  from a blocked one is accepted, dropped and counted, so they aren't told.

## 6. Sending without a trace of the owner

The From picker lists aliases that are on; a reply to mail that came through
an alias starts from it. From, Message-ID, envelope sender, DKIM domain,
Autocrypt and signatures are the alias's. Mail counts against the owner's
sending limits.

Everything Kutup sends **by itself** uses the default address today, so each
of these needs a rule for mail that came through an alias:

| What | For an alias |
|---|---|
| Auto-reply | not sent |
| Read receipt | sent from the alias, when the reader agrees |
| Unsubscribe by mail | sent from the alias |
| Calendar answer to an invitation | sent from the alias |
| Forwarding to another address | works; an automatic bounce never names that address |
| Profile picture, account key binding | not offered: nothing ties the alias to an account |
| The signature text | the alias's own, empty at first: the default one often holds a real name |
| Quoted text in a reply | the composer warns when the draft contains one of the owner's other addresses |

The server refuses a message From an alias whose headers name any other
address of the account, except as a recipient.

## 7. Server shape

- An alias is a row of `mail_addresses` with its own **state, `alias`**, and
  a `mail_aliases` row for the rest (on or off, trashed, counts), so threads,
  search and the key tables need nothing new. The state makes it safe by
  default: nearly every query on that table asks for `active` or `receiving`
  addresses and so never meets an alias; receiving, sending and key lookup
  take them in on purpose. Reviewed 2026-12-22, every use in the server. As
  an ordinary `active` row an alias would have been:
  - turned into a retired address by a username rename (`renames.rs`: active,
    no custom domain);
  - answered with its owner's username by the address resolver
    (`mail_groups.rs` `resolve_account`), and with their account id by the key
    lookup (`mail_keys.rs`);
  - picked as the default address, or as where notices go
    (`mail_addresses.rs`, `notice.rs`).

  The few queries without a state, or with "not active", are changed one by
  one: the address list, old addresses' keys, the identities a rename clears,
  and an account reset, which ends aliases (their keys are gone).
  A test makes an account with aliases and checks all of these.
- New tables: `mail_aliases`, `mail_alias_contacts`, and
  `mail_alias_tombstones`, which keeps only a hash of the address once its
  account is deleted.
- Stalwart gets the alias domain through the reconciler that already runs
  custom domains, with its own DKIM keys.
- Site settings, each per account too: aliases per account (**50**, decided),
  made per hour (10), contacts kept per alias.
- **Moderation** (the user's requirement, 2026-12-22): an administrator who
  has a reported alias looks its address up and gets the account it belongs
  to, also for a deleted alias (the tombstone keeps the account until that
  account is deleted), then stops that alias, all of the account's aliases,
  or the account. An account's page shows how many aliases it has and its
  counts of mail sent from them. Each lookup is written to the admin audit
  log. Names, sites and notes stay unreadable: matching never needs them.

## 8. DNS, before it goes live

For `relay.kutup.dev`: MX to `mail.kutup.dev`, SPF, DKIM (two keys, printed
by the server) and DMARC. Today it has only an address record. The exact
lines come with the release. The server offers no aliases until MX, SPF and
DMARC are right, and logs which are not; Stalwart names its own DKIM
selectors, so `scripts/check-mail-ready.sh` checks those
(docs/self-hosting.md, "Aliases").

## 9. What changed since October

- A0 (ignoring dots, dashes and capitals in names) is dropped: done since,
  as name folding (`username-renames.md`).
- Key lists signed by the alias's own signer, not by the server.
- Name, site and note encrypted.
- The table in §6.
- Limits are site settings, not environment variables.

## 10. Slices

1. **Server and crypto:** the record scope, migration, options and create,
   receive, contacts, send, key lookup, settings; the mail gate (real
   Stalwart): receives, refuses when off, blocks, and a sent message scanned
   for the owner's address, username, account id and key.
2. **Mail:** Settings → Aliases (list, make, copy, off, delete, contacts),
   the From picker, "via" labels, the §6 rules; browser specs.
3. **Administration (moderation above), self-hosting docs, DNS checks**, then the DNS records and
   the release.

Later: aliases on your own domains, and offering one from Kutup Pass in
sign-up forms.
