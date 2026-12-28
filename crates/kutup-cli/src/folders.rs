//! The account's folders as a tree (docs/plans/drive-shared-subfolders.md):
//! those reached through a shared one above them opened from their parent's
//! key, and the owner's own kept openable that way — each subfolder's key
//! sealed under its parent's, and a new key for the folders someone lost
//! access to from above. The apps do the same whenever they list folders.

use std::collections::{BTreeMap, HashMap, HashSet};

use anyhow::{anyhow, Context, Result};
use kutup_crypto::drive_envelope::{self, DriveEnvelopeContextV1};

use crate::api::{Client, Collection, ParentKey};
use crate::collection_crypto::{open_key, open_name};
use crate::keyring::Keyring;
use crate::session::Session;

/// As many as the server takes in one request.
const BATCH: usize = 500;

/// Every folder the account can see. Its own tree is brought up to date
/// first ([`settle`]), so what a command does next finds no folder waiting
/// for a key.
pub fn list(client: &Client, sess: &Session) -> Result<Vec<Collection>> {
    let mut cols = client.list_collections()?;
    match settle_listed(client, sess, &cols) {
        Ok(false) => {}
        Ok(true) => cols = client.list_collections()?,
        // The listing itself is fine; the next one tries again.
        Err(e) => eprintln!("note: folder keys not brought up to date: {e:#}"),
    }
    open_below(client, sess, &mut cols);
    Ok(cols)
}

/// [`list`], changing nothing on the server (a dry run).
pub fn read(client: &Client, sess: &Session) -> Result<Vec<Collection>> {
    let mut cols = client.list_collections()?;
    open_below(client, sess, &mut cols);
    Ok(cols)
}

/// After a change to the tree (a folder made, moved, restored, or someone
/// removed from one): the keys it left missing. Never fails the command that
/// made the change; the next listing goes on.
pub fn settle(client: &Client, sess: &Session) {
    let settled = client
        .list_collections()
        .and_then(|cols| settle_listed(client, sess, &cols));
    if let Err(e) = settled {
        eprintln!("note: folder keys not brought up to date: {e:#}");
    }
}

/// Whether anything changed on the server.
fn settle_listed(client: &Client, sess: &Session, cols: &[Collection]) -> Result<bool> {
    let rekeys = due_rekeys(cols);
    let mut rekeyed = 0;
    for col in &rekeys {
        // One that fails (another device was first) waits for the next
        // listing; the server keeps it closed to new content until then.
        match crate::commands::access::keep_everyone(client, sess, col) {
            Ok(()) => rekeyed += 1,
            Err(e) => eprintln!("note: folder {} still needs its new key: {e:#}", col.id),
        }
    }
    // A new key drops the copies made under the old one.
    let fresh;
    let cols = if rekeyed > 0 {
        fresh = client.list_collections()?;
        &fresh
    } else {
        cols
    };
    let stored = write_parent_keys(client, sess, cols)?;
    Ok(rekeyed > 0 || stored > 0)
}

/// The owned folders waiting for a new key, those above before those below.
fn due_rekeys(cols: &[Collection]) -> Vec<&Collection> {
    let parents: HashMap<&str, Option<&str>> = cols
        .iter()
        .map(|c| (c.id.as_str(), c.parent_collection_id.as_deref()))
        .collect();
    let depth = |col: &Collection| {
        let mut above = HashSet::new();
        let mut at = col.parent_collection_id.as_deref();
        while let Some(id) = at.filter(|id| above.insert(*id)) {
            at = parents.get(id).copied().flatten();
        }
        above.len()
    };
    let mut due: Vec<&Collection> = cols
        .iter()
        .filter(|c| !c.is_shared && c.rekey_due)
        .collect();
    due.sort_by_key(|c| depth(c));
    due
}

/// The owned subfolders whose key is not sealed under their parent's newest
/// one, each with its parent.
fn due_parent_keys(cols: &[Collection]) -> Vec<(&Collection, &Collection)> {
    let owned: HashMap<&str, &Collection> = cols
        .iter()
        .filter(|c| !c.is_shared)
        .map(|c| (c.id.as_str(), c))
        .collect();
    owned
        .values()
        .filter_map(|col| {
            let parent = *owned.get(col.parent_collection_id.as_deref()?)?;
            // A new key first; the copies follow it.
            let due = !col.rekey_due
                && !parent.rekey_due
                && col.parent_key_epoch != Some(parent.key_epoch);
            due.then_some((*col, parent))
        })
        .collect()
}

fn write_parent_keys(client: &Client, sess: &Session, cols: &[Collection]) -> Result<u64> {
    let due = due_parent_keys(cols);
    if due.is_empty() {
        return Ok(0);
    }
    let roots = sess.roots()?;
    // One that does not open leaves the others to be written.
    let keys: Vec<ParentKey> = due
        .into_iter()
        .filter_map(|(col, parent)| {
            let sealed = || -> Result<ParentKey> {
                Ok(ParentKey {
                    id: col.id.clone(),
                    parent_id: parent.id.clone(),
                    key_epoch: col.key_epoch,
                    parent_key_epoch: parent.key_epoch,
                    envelope: drive_envelope::seal_b64(
                        &open_key(col, &roots, sess)?,
                        &open_key(parent, &roots, sess)?,
                        DriveEnvelopeContextV1::parent_collection_key(
                            &col.id,
                            &parent.id,
                            col.key_epoch,
                            parent.key_epoch,
                        )?,
                    )?,
                })
            };
            sealed().ok()
        })
        .collect();
    let mut stored = 0;
    for batch in keys.chunks(BATCH) {
        stored += client
            .set_parent_keys(batch)
            .context("store the subfolders' keys")?;
    }
    Ok(stored)
}

/// Opens each folder below a shared one from its parent's key, from the
/// shared folder down. One that does not open keeps no key: whatever needs
/// it says so, and what is below it can't be opened either.
fn open_below(client: &Client, sess: &Session, cols: &mut [Collection]) {
    open_below_with(sess, cols, |parent, key| {
        Keyring::load(client, parent, key, sess)
    });
}

/// [`open_below`], a folder's older keys read as `history` does (a share
/// from another server has its own route for them).
pub fn open_below_with(
    sess: &Session,
    cols: &mut [Collection],
    history: impl Fn(&Collection, &[u8]) -> Result<Keyring>,
) {
    let mut below: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    for (at, col) in cols.iter().enumerate() {
        if col.is_from_above() {
            if let Some(parent) = &col.parent_collection_id {
                below.entry(parent.clone()).or_default().push(at);
            }
        }
    }
    if below.is_empty() {
        return;
    }
    let Ok(roots) = sess.roots() else { return };
    let mut level: Vec<usize> = (0..cols.len())
        .filter(|at| cols[*at].is_shared && !cols[*at].is_from_above())
        .collect();
    while let Some(parent_at) = level.pop() {
        // Each folder's children once, whatever the list says: a loop ends.
        let Some(children) = below.remove(&cols[parent_at].id) else {
            continue;
        };
        let parent = cols[parent_at].clone();
        let Ok(parent_key) = open_key(&parent, &roots, sess) else {
            continue;
        };
        let mut ring: Option<Keyring> = None;
        for at in children {
            let opened = open_from_parent(&cols[at], &parent, |epoch| {
                if epoch == parent.key_epoch {
                    return Ok(parent_key.clone());
                }
                if ring.is_none() {
                    ring = Some(history(&parent, &parent_key)?);
                }
                ring.as_ref()
                    .ok_or_else(|| anyhow!("no key history"))?
                    .at(epoch)
                    .map(<[u8]>::to_vec)
            });
            let Ok(key) = opened else { continue };
            cols[at].key_from_parent = Some(key);
            // Checked against the owner's signed statement before anything
            // is opened with it or below it.
            if open_key(&cols[at], &roots, sess).is_ok() {
                level.push(at);
            } else {
                cols[at].key_from_parent = None;
            }
        }
    }
}

fn open_from_parent(
    col: &Collection,
    parent: &Collection,
    parent_key: impl FnOnce(u32) -> Result<Vec<u8>>,
) -> Result<Vec<u8>> {
    // A folder is its parent's owner's: another's statement is not for this
    // tree, and the owner's keys are the ones the share was verified with.
    if col.owner_account_id != parent.owner_account_id
        || col.owner_authority_public_key != parent.owner_authority_public_key
    {
        return Err(anyhow!("the folder is not its parent's owner's"));
    }
    let (envelope, epoch) = col
        .parent_key_envelope
        .as_deref()
        .zip(col.parent_key_epoch)
        .ok_or_else(|| anyhow!("its key is not sealed under its parent's yet"))?;
    Ok(drive_envelope::open_b64(
        envelope,
        &parent_key(epoch)?,
        DriveEnvelopeContextV1::parent_collection_key(&col.id, &parent.id, col.key_epoch, epoch)?,
    )?)
}

/// The folder's key and name, for the owner's changes to it.
pub fn open(col: &Collection, sess: &Session) -> Result<(Vec<u8>, String)> {
    let key = open_key(col, &sess.roots()?, sess)?;
    let name = open_name(col, &key)?;
    Ok((key, name))
}

/// The folders shown at the top level: those with no folder above, and
/// shared ones whose place is in a folder the account can't see.
pub fn is_top_level(col: &Collection, cols: &[Collection]) -> bool {
    match &col.parent_collection_id {
        None => true,
        Some(parent) => !cols.iter().any(|c| c.id == *parent),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OWNER: &str = "11111111-1111-4111-8111-111111111111";

    fn owned(name: &str, parent: Option<&Collection>, sess: &Session) -> (Collection, [u8; 32]) {
        let (made, key) =
            crate::collection_crypto::create_owned(name, parent.map(|p| p.id.clone()), OWNER, sess)
                .unwrap();
        let statement = kutup_crypto::collection_epoch::CollectionEpochStatementV1::decode_b64(
            &made.epoch_statement,
        )
        .unwrap();
        let col = Collection {
            id: made.id,
            owner_account_id: OWNER.into(),
            name_envelope: made.name_envelope,
            owner_key_envelope: Some(made.owner_key_envelope),
            key_epoch: 1,
            name_revision: 1,
            epoch_statement: made.epoch_statement,
            epoch_statement_hash: statement.statement_hash(),
            parent_collection_id: made.parent_collection_id,
            ..Default::default()
        };
        (col, key)
    }

    /// `child` as someone it is shared with from above gets it.
    fn from_above(
        child: &Collection,
        key: &[u8],
        parent: (&Collection, &[u8]),
        sess: &Session,
    ) -> Collection {
        let context =
            DriveEnvelopeContextV1::parent_collection_key(&child.id, &parent.0.id, 1, 1).unwrap();
        Collection {
            is_shared: true,
            owner_key_envelope: None,
            owner_authority_public_key: Some(authority(sess)),
            parent_key_envelope: Some(drive_envelope::seal_b64(key, parent.1, context).unwrap()),
            parent_key_epoch: Some(1),
            ..child.clone()
        }
    }

    fn authority(sess: &Session) -> String {
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD
            .encode(sess.identity().unwrap().authority_public_key())
    }

    #[test]
    fn a_folder_below_opens_from_its_parent_and_from_nothing_else() {
        let sess = Session::for_tests([7; 32]);
        let (top, top_key) = owned("top", None, &sess);
        let (sub, sub_key) = owned("sub", Some(&top), &sess);
        let shared_top = Collection {
            is_shared: true,
            owner_authority_public_key: Some(authority(&sess)),
            ..top.clone()
        };
        let row = from_above(&sub, &sub_key, (&top, &top_key), &sess);
        assert!(row.is_from_above());
        let opened = open_from_parent(&row, &shared_top, |_| Ok(top_key.to_vec())).unwrap();
        assert_eq!(opened, sub_key);

        // Another key, another owner's authority, or no copy: closed.
        assert!(open_from_parent(&row, &shared_top, |_| Ok(vec![9; 32])).is_err());
        let other = Collection {
            owner_authority_public_key: Some("other".into()),
            ..row.clone()
        };
        assert!(open_from_parent(&other, &shared_top, |_| Ok(top_key.to_vec())).is_err());
        let waiting = Collection {
            parent_key_envelope: None,
            parent_key_epoch: None,
            ..row.clone()
        };
        assert!(waiting.is_from_above());
        assert!(open_from_parent(&waiting, &shared_top, |_| Ok(top_key.to_vec())).is_err());

        // A key the server made up opens as an envelope but is not the one
        // the owner signed.
        let fake = Collection {
            key_from_parent: Some(vec![3; 32]),
            ..row.clone()
        };
        assert!(open_key(&fake, &sess.roots().unwrap(), &sess).is_err());
        let real = Collection {
            key_from_parent: Some(opened),
            ..row
        };
        assert_eq!(
            open_key(&real, &sess.roots().unwrap(), &sess).unwrap(),
            sub_key
        );
    }

    #[test]
    fn copies_are_due_until_they_are_under_the_parents_newest_key() {
        let sess = Session::for_tests([7; 32]);
        let (top, _) = owned("top", None, &sess);
        let (mut sub, _) = owned("sub", Some(&top), &sess);
        let due = |cols: &[Collection]| due_parent_keys(cols).len();
        assert_eq!(due(&[top.clone(), sub.clone()]), 1);
        sub.parent_key_epoch = Some(1);
        assert_eq!(due(&[top.clone(), sub.clone()]), 0);
        // The parent was re-keyed; then not while either waits for a key.
        let newer = Collection {
            key_epoch: 2,
            ..top.clone()
        };
        assert_eq!(due(&[newer.clone(), sub.clone()]), 1);
        let waiting = Collection {
            rekey_due: true,
            ..newer
        };
        assert_eq!(due(&[waiting, sub.clone()]), 0);
        // A shared parent is not the owner's to write under.
        let shared = Collection {
            is_shared: true,
            key_epoch: 2,
            ..top
        };
        assert_eq!(due(&[shared, sub]), 0);
    }

    #[test]
    fn new_keys_go_from_the_top_down_and_a_loop_ends() {
        let folder = |id: &str, parent: Option<&str>| Collection {
            id: id.into(),
            parent_collection_id: parent.map(Into::into),
            rekey_due: true,
            ..Default::default()
        };
        let cols = [
            folder("c", Some("b")),
            folder("b", Some("a")),
            folder("a", None),
        ];
        let order: Vec<&str> = due_rekeys(&cols).iter().map(|c| c.id.as_str()).collect();
        assert_eq!(order, ["a", "b", "c"]);
        let looped = [folder("x", Some("y")), folder("y", Some("x"))];
        assert_eq!(due_rekeys(&looped).len(), 2);
    }

    #[test]
    fn a_shared_folder_in_an_unseen_one_is_at_the_top() {
        let shared = Collection {
            id: "s".into(),
            parent_collection_id: Some("unseen".into()),
            is_shared: true,
            ..Default::default()
        };
        let below = Collection {
            id: "b".into(),
            parent_collection_id: Some("s".into()),
            is_shared: true,
            ..Default::default()
        };
        let cols = [shared, below];
        assert!(is_top_level(&cols[0], &cols));
        assert!(!is_top_level(&cols[1], &cols));
    }
}
