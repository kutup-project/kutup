//! A share with someone here is an invitation until they accept it
//! (docs/plans/drive-invitations.md). While it waits it opens nothing: the
//! checks read `drive_open_collection_shares` and `drive_open_file_shares`.
//! Declining and leaving are one request: the share goes. The key it carried
//! is not changed by that; an owner who wants a new one removes the person.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::Json;
use serde::Serialize;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::handlers::collections::waiting_collections;
use crate::handlers::file_shares::{shared_files, SharedFile};
use crate::handlers::trusted_uuid;
use crate::middleware::AuthAccount;
use crate::models::CollectionRow;
use crate::AppState;

/// What waits for an answer, as the lists of what is shared show it.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ShareInvitations {
    pub folders: Vec<CollectionRow>,
    pub files: Vec<SharedFile>,
    /// Photos' albums.
    pub albums: Vec<CollectionRow>,
}

fn share_id(id: &str) -> AppResult<Uuid> {
    Uuid::parse_str(id).map_err(|_| AppError::not_found("not found"))
}

/// `GET /api/v1/drive/shared-with-me/invitations` — folders, files and albums
/// shared with you that you have not accepted, with the envelopes to read
/// their names. Nothing in them opens until you accept.
#[utoipa::path(
    get,
    path = "/api/v1/drive/shared-with-me/invitations",
    tag = "drive",
    operation_id = "listShareInvitations",
    security(("BearerAuth" = [])),
    responses((status = 200, description = "What waits for your answer", body = ShareInvitations))
)]
pub async fn list(
    State(state): State<AppState>,
    user: AuthAccount,
) -> AppResult<Json<ShareInvitations>> {
    let me = trusted_uuid(&user.account_id)?;
    Ok(Json(ShareInvitations {
        folders: waiting_collections(&state, me, "folder").await?,
        files: shared_files(&state, me, true).await?,
        albums: waiting_collections(&state, me, "album").await?,
    }))
}

/// `POST /api/v1/drive/shared-with-me/{id}/accept` — accept an invitation, by
/// its share id. Accepting twice is fine.
#[utoipa::path(
    post,
    path = "/api/v1/drive/shared-with-me/{id}/accept",
    tag = "drive",
    operation_id = "acceptShareInvitation",
    security(("BearerAuth" = [])),
    params(("id" = String, Path, description = "Share id")),
    responses(
        (status = 204, description = "Accepted"),
        (status = 404, description = "No such share with you (it may have been taken back)")
    )
)]
pub async fn accept(
    State(state): State<AppState>,
    user: AuthAccount,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    let me = trusted_uuid(&user.account_id)?;
    let id = share_id(&id)?;
    for table in ["drive_collection_shares", "drive_file_shares"] {
        let accepted = sqlx::query(&format!(
            "UPDATE {table} SET accepted_at = COALESCE(accepted_at, now())
              WHERE id = $1 AND recipient_account_id = $2"
        ))
        .bind(id)
        .bind(me)
        .execute(&state.pool)
        .await?;
        if accepted.rows_affected() > 0 {
            return Ok(StatusCode::NO_CONTENT);
        }
    }
    Err(AppError::not_found("not found"))
}

/// `DELETE /api/v1/drive/shared-with-me/{id}` — decline an invitation, or
/// leave what you accepted, by its share id. From an album the photos you put
/// in leave with you.
#[utoipa::path(
    delete,
    path = "/api/v1/drive/shared-with-me/{id}",
    tag = "drive",
    operation_id = "giveUpShare",
    security(("BearerAuth" = [])),
    params(("id" = String, Path, description = "Share id")),
    responses(
        (status = 204, description = "No longer shared with you"),
        (status = 404, description = "No such share with you")
    )
)]
pub async fn give_up(
    State(state): State<AppState>,
    user: AuthAccount,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    let me = trusted_uuid(&user.account_id)?;
    let id = share_id(&id)?;
    let mut tx = state.pool.begin().await?;
    let collection: Option<Uuid> = sqlx::query_scalar(
        "SELECT collection_id FROM drive_collection_shares WHERE id = $1 AND recipient_account_id = $2",
    )
    .bind(id)
    .bind(me)
    .fetch_optional(&mut *tx)
    .await?;
    if let Some(collection) = collection {
        // A folder has no album items: the same end for both.
        crate::albums::end_membership(&mut tx, collection, me).await?;
    } else {
        let gone = sqlx::query(
            "DELETE FROM drive_file_shares WHERE id = $1 AND recipient_account_id = $2",
        )
        .bind(id)
        .bind(me)
        .execute(&mut *tx)
        .await?;
        if gone.rows_affected() == 0 {
            return Err(AppError::not_found("not found"));
        }
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}
