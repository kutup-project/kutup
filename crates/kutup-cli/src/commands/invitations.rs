//! `kutup share invitations|accept|decline|leave`: what people on this server
//! share with this account is an invitation until it says yes
//! (docs/plans/drive-invitations.md).

use anyhow::{Context, Result};
use base64::Engine;
use kutup_crypto::account_ref::AccountRef;
use kutup_crypto::named_share::FileShareEnvelopeV1;
use serde::Serialize;

use crate::api::{Collection, SharedFile};
use crate::commands::confirm;
use crate::context::{require_session, Ctx};
use crate::errors::NotFound;
use crate::session::Session;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Invitation {
    /// The share, to accept or decline it by.
    id: String,
    /// `folder`, `file` or `album`.
    what: &'static str,
    /// The folder, file or album itself.
    item_id: String,
    /// `None` when its envelope does not open or its signature is not the
    /// sharer's: it can only be declined.
    name: Option<String>,
    owner: String,
    /// Whether the sharer is who this account knows by that address.
    identity: &'static str,
    can_edit: bool,
}

/// A shared file's name, with the key its share carries.
fn file_name(shared: &SharedFile, session: &Session) -> Result<String> {
    let signing = base64::engine::general_purpose::STANDARD
        .decode(&shared.sharer_signing_public_key)
        .context("the sharer's signing key")?;
    let sharer = AccountRef::new(&shared.server, &shared.sharer_account_id).context("sharer")?;
    let key = FileShareEnvelopeV1::decode_b64(&shared.share_envelope)?.open(
        &shared.file.id,
        shared.key_generation,
        &sharer,
        &shared.sharer_incarnation_id,
        &signing,
        &session.person()?,
        &session.identity()?.incarnation_id(),
        &session.private_key_bytes()?,
    )?;
    Ok(crate::file_crypto::open_metadata(&shared.file, &key)?.name)
}

fn waiting(ctx: &Ctx, profile: &str) -> Result<Vec<Invitation>> {
    let answer = ctx.client.share_invitations()?;
    let me = crate::identity::Me::of(ctx, profile)?;
    let roots = ctx.session.roots()?;
    let identity = |account: &str, signing: Option<&str>, incarnation: Option<&str>| {
        crate::identity::check(
            ctx,
            &me,
            account,
            &crate::identity::Claimed {
                signing,
                incarnation,
                ..Default::default()
            },
        )
        .map(|status| status.label())
        .unwrap_or("unknown")
    };
    let collection = |col: &Collection, what: &'static str| {
        let owner = col.owner_account.clone().unwrap_or_default();
        Invitation {
            id: col.share_id.clone().unwrap_or_default(),
            what,
            item_id: col.id.clone(),
            name: crate::collection_crypto::open_key(col, &roots, &ctx.session)
                .and_then(|key| crate::collection_crypto::open_name(col, &key))
                .ok(),
            identity: identity(
                &owner,
                col.owner_drive_signing_public_key.as_deref(),
                col.owner_incarnation_id.as_deref(),
            ),
            owner,
            can_edit: col.can_upload,
        }
    };
    let mut out: Vec<Invitation> = Vec::new();
    out.extend(answer.folders.iter().map(|c| collection(c, "folder")));
    out.extend(answer.files.iter().map(|shared| Invitation {
        id: shared.share_id.clone(),
        what: "file",
        item_id: shared.file.id.clone(),
        name: file_name(shared, &ctx.session).ok(),
        identity: identity(
            &shared.sharer_account,
            Some(&shared.sharer_signing_public_key),
            Some(&shared.sharer_incarnation_id),
        ),
        owner: shared.sharer_account.clone(),
        can_edit: shared.can_edit,
    }));
    out.extend(answer.albums.iter().map(|c| collection(c, "album")));
    Ok(out)
}

pub fn list(profile: &str, json: bool) -> Result<()> {
    let ctx = require_session(profile)?;
    let waiting = waiting(&ctx, profile)?;
    if json {
        return crate::output::print_json(&waiting);
    }
    if waiting.is_empty() {
        println!("(no invitations waiting)");
        return Ok(());
    }
    println!(
        "{}",
        crate::output::header(format!(
            "{:<36}  {:<6}  {:<30}  {:<30}  {:<9}  YOU COULD",
            "ID", "WHAT", "FROM", "NAME", "IDENTITY"
        ))
    );
    for i in &waiting {
        println!(
            "{:<36}  {:<6}  {:<30}  {:<30}  {:<9}  {}",
            i.id,
            i.what,
            i.owner,
            i.name.as_deref().unwrap_or("(undecryptable)"),
            i.identity,
            if i.can_edit { "edit" } else { "view" }
        );
    }
    Ok(())
}

/// The one `id` names, by its share's id or its item's.
fn find(ctx: &Ctx, profile: &str, id: &str) -> Result<Invitation> {
    waiting(ctx, profile)?
        .into_iter()
        .find(|i| i.id == id || i.item_id == id)
        .ok_or_else(|| NotFound(format!("no invitation {id} waiting")).into())
}

fn done(json: bool, id: &str, answer: &str, said: String) -> Result<()> {
    if json {
        return crate::output::print_json(&serde_json::json!({ "id": id, answer: true }));
    }
    println!("{said}");
    Ok(())
}

pub fn accept(profile: &str, json: bool, id: &str) -> Result<()> {
    let ctx = require_session(profile)?;
    let invitation = find(&ctx, profile, id)?;
    let name = invitation
        .name
        .as_deref()
        .context("this invitation cannot be read, so it is not accepted; decline it instead")?;
    ctx.client.accept_share(&invitation.id)?;
    done(
        json,
        &invitation.id,
        "accepted",
        format!("Accepted {} from {}", name, invitation.owner),
    )
}

pub fn decline(profile: &str, json: bool, id: &str, yes: bool) -> Result<()> {
    let ctx = require_session(profile)?;
    let invitation = find(&ctx, profile, id)?;
    let name = invitation.name.as_deref().unwrap_or("(undecryptable)");
    confirm(&format!("Decline {name} from {}?", invitation.owner), yes)?;
    ctx.client.give_up_share(&invitation.id)?;
    done(
        json,
        &invitation.id,
        "declined",
        format!("Declined {name} from {}", invitation.owner),
    )
}

pub fn leave(profile: &str, json: bool, collection_id: &str, yes: bool) -> Result<()> {
    let ctx = require_session(profile)?;
    let share = ctx
        .client
        .list_collections()?
        .into_iter()
        .find(|c| c.id == collection_id)
        .and_then(|c| c.share_id)
        .ok_or_else(|| {
            NotFound(format!(
                "no folder {collection_id} shared with you by itself"
            ))
        })?;
    confirm(
        &format!("Leave folder {collection_id}? To see it again you need a new invitation."),
        yes,
    )?;
    ctx.client.give_up_share(&share)?;
    done(
        json,
        collection_id,
        "left",
        format!("Left folder {collection_id}"),
    )
}
