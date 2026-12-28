//! Moving files and folders (docs/plans/drive-move.md).
//!
//! Everything sealed under a file's key is bound to the file alone; only the
//! file-key wrap names its folder. Moving a file therefore replaces that one
//! envelope, sealed by the client for the destination, and nothing else. A
//! folder's key is sealed to its owner, not to its parent, so moving a folder
//! changes nothing encrypted at all.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use kutup_crypto::drive_envelope::DriveEnvelopeContextV1;
use serde::{Deserialize, Serialize};
use sqlx::{Postgres, Transaction};
use utoipa::ToSchema;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::handlers::files::validate_envelope;
use crate::handlers::trusted_uuid;
use crate::middleware::AuthAccount;
use crate::AppState;

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MoveFileRequest {
    /// The folder the client saw the file in (compare-and-swap).
    pub from_collection_id: String,
    pub to_collection_id: String,
    /// The destination's current epoch, which the envelope is sealed at.
    pub to_key_epoch: i32,
    /// The file's current key sealed under the destination's key.
    pub file_key_envelope: String,
    /// Its name's and content's hashes under the destination's hash key
    /// (docs/plans/drive-unique-names.md); they belong to the folder. The
    /// name hash is required, as Proton's move recomputes its `Hash`.
    #[serde(default)]
    pub name_hash: Option<String>,
    #[serde(default)]
    pub content_hash: Option<String>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct MoveFileResult {
    pub collection_id: String,
    pub key_epoch: i32,
}

/// Whether `user_id` may add to or remove from `collection_id`, and its
/// owner: the owner, or a member who can edit. Holds the folder until the
/// transaction ends, so a rotation or removal waits.
pub(crate) async fn writable_folder(
    tx: &mut Transaction<'_, Postgres>,
    user_id: Uuid,
    collection_id: Uuid,
) -> AppResult<(Uuid, i32)> {
    let folder: Option<(Uuid, i32, bool)> = sqlx::query_as(
        r#"SELECT c.owner_account_id, c.key_epoch,
                  c.owner_account_id = $2
                  OR EXISTS(SELECT 1 FROM kutup_folder_shares(c.id, $2) cs WHERE cs.can_upload)
           FROM drive_collections c WHERE c.id = $1 AND c.deleted_at IS NULL FOR SHARE"#,
    )
    .bind(collection_id)
    .bind(user_id)
    .fetch_optional(&mut **tx)
    .await?;
    match folder {
        Some((owner, epoch, true)) => Ok((owner, epoch)),
        Some(_) => Err(AppError::forbidden("forbidden")),
        None => Err(AppError::not_found("not found")),
    }
}

/// Whether the folder waits for a new key (`rekey_due`): nothing new is
/// sealed under the one it has.
pub(crate) async fn rekey_due(
    tx: &mut Transaction<'_, Postgres>,
    collection_id: Uuid,
) -> AppResult<bool> {
    Ok(
        sqlx::query_scalar("SELECT rekey_due FROM drive_collections WHERE id = $1")
            .bind(collection_id)
            .fetch_one(&mut **tx)
            .await?,
    )
}

/// `POST /api/v1/drive/files/{id}/move` — move a file to another folder of the same
/// owner. Needs edit rights on both. The client re-seals only the file's
/// key for the destination; a file its source folder has rotated past is
/// re-keyed first, so no one removed from the source can follow it.
#[utoipa::path(
    post,
    path = "/api/v1/drive/files/{id}/move",
    tag = "drive",
    security(("BearerAuth" = [])),
    params(("id" = String, Path, description = "File id")),
    request_body = MoveFileRequest,
    responses(
        (status = 200, description = "Moved", body = MoveFileResult),
        (status = 400, description = "Invalid envelope, or the same folder, or another owner's folder"),
        (status = 409, description = "The file moved or needs a re-key, or the destination's key changed")
    )
)]
pub async fn move_file(
    State(state): State<AppState>,
    user: AuthAccount,
    Path(id): Path<String>,
    Json(req): Json<MoveFileRequest>,
) -> AppResult<Response> {
    let user_id = trusted_uuid(&user.account_id)?;
    let file_id = Uuid::parse_str(&id).map_err(|_| AppError::not_found("not found"))?;
    let from = Uuid::parse_str(&req.from_collection_id)
        .map_err(|_| AppError::bad_request("invalid request"))?;
    let to = crate::handlers::files::canonical_uuid(&req.to_collection_id)?;
    if from == to {
        return Err(AppError::bad_request("the file is already in that folder"));
    }

    let mut tx = state.pool.begin().await?;
    let file: Option<(Uuid, i32, i32)> = sqlx::query_as(
        "SELECT collection_id, key_epoch, key_generation
         FROM drive_files WHERE id = $1 AND deleted_at IS NULL FOR UPDATE",
    )
    .bind(file_id)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((current, wrapped_at, generation)) = file else {
        return Err(AppError::not_found("not found"));
    };
    // Access before anything about the file's state is revealed.
    let (source_owner, source_epoch) = writable_folder(&mut tx, user_id, current).await?;
    let (target_owner, target_epoch) = writable_folder(&mut tx, user_id, to).await?;
    if current != from {
        return Err(AppError::conflict("the file moved"));
    }
    // Quota and ownership stay with one owner; across owners it is a copy.
    if source_owner != target_owner {
        return Err(AppError::bad_request(
            "a file moves only between folders of the same owner",
        ));
    }
    if wrapped_at != source_epoch {
        return Err(AppError::conflict("file needs a re-key"));
    }
    if target_epoch != req.to_key_epoch || rekey_due(&mut tx, to).await? {
        return Err(AppError::conflict("folder key changed"));
    }
    validate_envelope(
        &req.file_key_envelope,
        DriveEnvelopeContextV1::file_key(
            &file_id.to_string(),
            &to.to_string(),
            target_epoch as u32,
            generation as u32,
        )
        .map_err(|_| AppError::bad_request("invalid Drive envelope"))?,
    )?;
    // The hashes belong to the folder: recomputed under the destination's key.
    let name_hash = crate::drive_names::require_name_hash(req.name_hash.as_deref())?;
    let content_hash = crate::drive_names::parse_content_hash(req.content_hash.as_deref())?;
    let place = crate::drive_names::Place::Folder(to);
    crate::drive_names::lock_place(&mut tx, place).await?;
    crate::drive_names::ensure_name_free(&mut tx, place, &name_hash, Some(file_id)).await?;
    sqlx::query(
        "UPDATE drive_files SET collection_id = $2, key_epoch = $3, file_key_envelope = kutup_unb64($4),
                          name_hash = decode($5, 'hex'), content_hash = decode($6, 'hex')
         WHERE id = $1",
    )
    .bind(file_id)
    .bind(to)
    .bind(target_epoch)
    .bind(&req.file_key_envelope)
    .bind(&name_hash)
    .bind(&content_hash)
    .execute(&mut *tx)
    .await
    .map_err(crate::drive_names::map_unique_violation)?;
    tx.commit().await?;
    // Who may open it changed: live sessions reconnect and are checked again.
    state.hub.close_room(&file_id.to_string());
    state.collab_federation.close_file(&state, file_id);
    Ok(Json(MoveFileResult {
        collection_id: to.to_string(),
        key_epoch: target_epoch,
    })
    .into_response())
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MoveCollectionRequest {
    /// The new parent folder, or none for the top level.
    pub parent_collection_id: Option<String>,
    /// Its name's hash in the new place (docs/plans/drive-unique-names.md).
    #[serde(default)]
    pub name_hash: Option<String>,
    /// At the top level, the Drive-root generation of its hash key.
    #[serde(default)]
    pub name_hash_generation: Option<u32>,
}

/// One folder's key under its parent folder's key.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ParentKey {
    pub id: String,
    pub parent_id: String,
    /// The folder's key epoch, and the parent's: both must be the newest.
    pub key_epoch: i32,
    pub parent_key_epoch: i32,
    /// Drive envelope purpose 17.
    pub envelope: String,
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetParentKeysRequest {
    pub keys: Vec<ParentKey>,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct SetParentKeysResult {
    /// How many were stored: one whose folder moved or was re-keyed
    /// meanwhile is skipped, and the client writes it again from what it
    /// then sees.
    pub stored: u64,
}

/// The most copies one request carries; the client sends as many requests as
/// it needs.
const PARENT_KEYS_PER_REQUEST: usize = 500;

/// `PUT /api/v1/drive/collections/parent-keys` — the owner's folders' keys,
/// each sealed under its parent folder's key, so that whoever a parent is
/// shared with can open what is below it
/// (docs/plans/drive-shared-subfolders.md). Owner only.
#[utoipa::path(
    put,
    path = "/api/v1/drive/collections/parent-keys",
    tag = "drive",
    security(("BearerAuth" = [])),
    request_body = SetParentKeysRequest,
    responses(
        (status = 200, description = "How many were stored", body = SetParentKeysResult),
        (status = 400, description = "Too many, or an envelope for another folder"),
    )
)]
pub async fn set_parent_keys(
    State(state): State<AppState>,
    user: AuthAccount,
    Json(req): Json<SetParentKeysRequest>,
) -> AppResult<Response> {
    let owner = trusted_uuid(&user.account_id)?;
    if req.keys.len() > PARENT_KEYS_PER_REQUEST {
        return Err(AppError::bad_request("too many folder keys in one request"));
    }
    let mut stored = 0;
    let mut tx = state.pool.begin().await?;
    for key in &req.keys {
        let folder = crate::handlers::files::canonical_uuid(&key.id)?;
        let parent = crate::handlers::files::canonical_uuid(&key.parent_id)?;
        let epoch = |value: i32| {
            u32::try_from(value).map_err(|_| AppError::bad_request("invalid key epoch"))
        };
        validate_envelope(
            &key.envelope,
            DriveEnvelopeContextV1::parent_collection_key(
                &key.id,
                &key.parent_id,
                epoch(key.key_epoch)?,
                epoch(key.parent_key_epoch)?,
            )
            .map_err(|_| AppError::bad_request("invalid Drive envelope"))?,
        )?;
        stored += sqlx::query(
            "UPDATE drive_collections c
                SET parent_key_envelope = kutup_unb64($6), parent_key_epoch = $5
               FROM drive_collections p
              WHERE c.id = $1 AND c.owner_account_id = $3 AND c.parent_collection_id = $2
                AND c.key_epoch = $4 AND c.deleted_at IS NULL
                AND NOT c.rekey_due AND NOT p.rekey_due
                AND p.id = $2 AND p.owner_account_id = $3 AND p.key_epoch = $5",
        )
        .bind(folder)
        .bind(parent)
        .bind(owner)
        .bind(key.key_epoch)
        .bind(key.parent_key_epoch)
        .bind(&key.envelope)
        .execute(&mut *tx)
        .await?
        .rows_affected();
    }
    tx.commit().await?;
    Ok(Json(SetParentKeysResult { stored }).into_response())
}

/// `POST /api/v1/drive/collections/{id}/move` — put a folder under another of the
/// owner's folders, or at the top level. Owner only. A folder never goes
/// into itself or anything under it.
#[utoipa::path(
    post,
    path = "/api/v1/drive/collections/{id}/move",
    tag = "drive",
    security(("BearerAuth" = [])),
    params(("id" = String, Path, description = "Collection id")),
    request_body = MoveCollectionRequest,
    responses(
        (status = 204, description = "Moved"),
        (status = 400, description = "Into itself, or under a folder that is not the owner's")
    )
)]
pub async fn move_collection(
    State(state): State<AppState>,
    user: AuthAccount,
    Path(id): Path<String>,
    Json(req): Json<MoveCollectionRequest>,
) -> AppResult<Response> {
    let user_id = trusted_uuid(&user.account_id)?;
    let folder = Uuid::parse_str(&id).map_err(|_| AppError::not_found("not found"))?;
    let parent = req
        .parent_collection_id
        .as_deref()
        .map(crate::handlers::files::canonical_uuid)
        .transpose()?;

    let mut tx = state.pool.begin().await?;
    // One tree change per owner at a time: two moves checked side by side
    // could otherwise each pass and together close a loop.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))")
        .bind(format!("kutup:folder-tree:{user_id}"))
        .execute(&mut *tx)
        .await?;
    let owned: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM drive_collections
                       WHERE id = $1 AND owner_account_id = $2 AND deleted_at IS NULL)",
    )
    .bind(folder)
    .bind(user_id)
    .fetch_one(&mut *tx)
    .await?;
    if !owned {
        return Err(AppError::not_found("not found"));
    }
    if let Some(parent) = parent {
        // The destination and every folder above it: none may be the folder.
        let (parent_owned, loops): (bool, bool) = sqlx::query_as(
            r#"WITH RECURSIVE above AS (
                 SELECT id, parent_collection_id FROM drive_collections
                 WHERE id = $1 AND owner_account_id = $3 AND deleted_at IS NULL
                 UNION ALL
                 SELECT c.id, c.parent_collection_id FROM drive_collections c
                 JOIN above a ON c.id = a.parent_collection_id
               )
               SELECT EXISTS(SELECT 1 FROM above WHERE id = $1),
                      EXISTS(SELECT 1 FROM above WHERE id = $2)"#,
        )
        .bind(parent)
        .bind(folder)
        .bind(user_id)
        .fetch_one(&mut *tx)
        .await?;
        if !parent_owned {
            return Err(AppError::bad_request("invalid parent collection"));
        }
        if loops {
            return Err(AppError::bad_request(
                "a folder cannot move into itself or a folder inside it",
            ));
        }
    }
    // Out of a folder whose link or share includes subfolders: its viewers hold
    // the moved keys, so it and what is below it need new ones. One on a
    // folder above both places still reaches it.
    let leaves_access: bool = sqlx::query_scalar(
        r#"WITH RECURSIVE old_place AS (
             SELECT parent_collection_id AS id FROM drive_collections WHERE id = $1
             UNION
             SELECT c.parent_collection_id FROM drive_collections c JOIN old_place o ON c.id = o.id
           ), new_place AS (
             SELECT $2::uuid AS id
             UNION
             SELECT c.parent_collection_id FROM drive_collections c JOIN new_place n ON c.id = n.id
           )
           SELECT EXISTS(SELECT 1 FROM drive_public_shares p
                          WHERE p.include_subfolders
                            AND p.target_id IN (SELECT id FROM old_place)
                            AND p.target_id NOT IN (SELECT id FROM new_place WHERE id IS NOT NULL))
               OR EXISTS(SELECT 1 FROM drive_collection_shares s
                          WHERE s.include_subfolders
                            AND s.collection_id IN (SELECT id FROM old_place)
                            AND s.collection_id NOT IN (SELECT id FROM new_place WHERE id IS NOT NULL))
               OR EXISTS(SELECT 1 FROM drive_federated_outgoing_shares s
                          WHERE s.include_subfolders
                            AND s.collection_id IN (SELECT id FROM old_place)
                            AND s.collection_id NOT IN (SELECT id FROM new_place WHERE id IS NOT NULL))"#,
    )
    .bind(folder)
    .bind(parent)
    .fetch_one(&mut *tx)
    .await?;
    if leaves_access {
        sqlx::query("SELECT kutup_mark_rekey($1, true)")
            .bind(folder)
            .execute(&mut *tx)
            .await?;
    }
    let name_hash = crate::drive_names::require_name_hash(req.name_hash.as_deref())?;
    let place = crate::drive_names::Place::of(parent, user_id);
    crate::drive_names::lock_place(&mut tx, place).await?;
    crate::drive_names::ensure_name_free(&mut tx, place, &name_hash, Some(folder)).await?;
    let generation =
        crate::drive_names::hash_generation(&mut tx, place, req.name_hash_generation).await?;
    sqlx::query(
        "UPDATE drive_collections SET parent_collection_id = $2, name_hash = decode($3, 'hex'), name_hash_generation = $4
         WHERE id = $1",
    )
        .bind(folder)
        .bind(parent)
        .bind(&name_hash)
        .bind(generation)
        .execute(&mut *tx)
        .await
        .map_err(crate::drive_names::map_unique_violation)?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}
