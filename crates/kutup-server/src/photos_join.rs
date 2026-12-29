//! Joining an album from its link (docs/plans/photos-join-from-link.md).
//!
//! Every Drive share is an envelope its sender signs, checked by the
//! recipient against the sender's key; so the server never makes anyone a
//! member itself. A signed-in person who holds an album's link (and its
//! password, when it has one) files a **request**; the owner's client reads
//! the open requests and completes each with an ordinary signed share, as
//! *Share* does, then removes it. The owner turns joining on per link (off by
//! default), and turning it off drops that link's open requests.

use axum::extract::{Path, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::handlers::trusted_uuid;
use crate::middleware::AuthAccount;
use crate::AppState;

/// `PUT /api/v1/drive/public-links/{token}/joining` body.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetLinkJoiningRequest {
    /// Whether signed-in people with the link may ask to join the album.
    allow_join: bool,
}

/// `PUT /api/v1/drive/public-links/{token}/joining` — whether people with an
/// album's link may ask to join it. Off drops the link's open requests.
#[utoipa::path(
    put,
    path = "/api/v1/drive/public-links/{token}/joining",
    tag = "photos",
    security(("BearerAuth" = [])),
    params(("token" = String, Path, description = "The link's token")),
    request_body = SetLinkJoiningRequest,
    responses(
        (status = 204, description = "Changed"),
        (status = 404, description = "No such album link of this account"),
    )
)]
pub async fn set_joining(
    State(state): State<AppState>,
    user: AuthAccount,
    Path(token): Path<String>,
    Json(req): Json<SetLinkJoiningRequest>,
) -> AppResult<Response> {
    let owner = trusted_uuid(&user.account_id)?;
    let mut tx = state.pool.begin().await?;
    let link: Option<Uuid> = sqlx::query_scalar(
        "UPDATE drive_public_shares p SET allow_join = $3
           FROM drive_collections c
          WHERE p.token = $1 AND p.owner_account_id = $2 AND p.owner_removed_at IS NULL
            AND p.share_type = 'collection' AND c.id = p.target_id AND c.kind = 'album'
          RETURNING p.id",
    )
    .bind(&token)
    .bind(owner)
    .bind(req.allow_join)
    .fetch_optional(&mut *tx)
    .await?;
    let link = link.ok_or_else(|| AppError::not_found("not found"))?;
    if !req.allow_join {
        sqlx::query("DELETE FROM photos_join_requests WHERE link_id = $1")
            .bind(link)
            .execute(&mut *tx)
            .await?;
    }
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// Where the signed-in person stands with a link's album.
#[derive(Debug, Serialize, ToSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum JoinStanding {
    /// Neither a member nor asked.
    None,
    /// Asked; the owner's Kutup has not completed it yet.
    Requested,
    /// A member already (shared with by name, or a request completed).
    Member,
    /// The album's owner.
    Owner,
}

/// `GET`/`POST /api/v1/drive/public-links/{token}/join` answer.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct JoinState {
    standing: JoinStanding,
    /// The album, to open it once a member.
    album_id: Uuid,
}

/// The link's album, checked as the link page checks it: up, not expired,
/// unlocked with its password proof, an album. Its id, owner and whether
/// joining is on.
async fn link_album(
    state: &AppState,
    proof: &crate::link_password::LinkProof,
    token: &str,
) -> AppResult<(Uuid, Uuid, Uuid, bool)> {
    crate::handlers::link_reports::ensure_link_up(&state.pool, token, true).await?;
    let row: Option<(Uuid, Uuid, Uuid, Option<OffsetDateTime>, bool)> = sqlx::query_as(
        "SELECT p.id, c.id, c.owner_account_id, p.expires_at, p.allow_join
           FROM drive_public_shares p
           JOIN drive_collections c ON c.id = p.target_id
          WHERE p.token = $1 AND p.share_type = 'collection' AND c.kind = 'album'
            AND c.deleted_at IS NULL AND p.owner_removed_at IS NULL",
    )
    .bind(token)
    .fetch_optional(&state.pool)
    .await?;
    let (link, album, owner, expires_at, allow_join) =
        row.ok_or_else(|| AppError::not_found("not found"))?;
    if expires_at.is_some_and(|at| OffsetDateTime::now_utc() > at) {
        return Err(AppError::new(StatusCode::GONE, "link expired"));
    }
    // A protected link: only with its password's proof, as its page.
    crate::link_password::unlock(&state.pool, token, proof).await?;
    Ok((link, album, owner, allow_join))
}

async fn standing(state: &AppState, album: Uuid, owner: Uuid, me: Uuid) -> AppResult<JoinStanding> {
    if owner == me {
        return Ok(JoinStanding::Owner);
    }
    let (member, requested): (bool, bool) = sqlx::query_as(
        "SELECT EXISTS (SELECT 1 FROM drive_open_collection_shares
                         WHERE collection_id = $1 AND recipient_account_id = $2),
                EXISTS (SELECT 1 FROM photos_join_requests
                         WHERE album_id = $1 AND account_id = $2)",
    )
    .bind(album)
    .bind(me)
    .fetch_one(&state.pool)
    .await?;
    Ok(if member {
        JoinStanding::Member
    } else if requested {
        JoinStanding::Requested
    } else {
        JoinStanding::None
    })
}

/// `GET /api/v1/drive/public-links/{token}/join` — whether the signed-in
/// person is the album's owner, a member, has asked, or none of these.
#[utoipa::path(
    get,
    path = "/api/v1/drive/public-links/{token}/join",
    tag = "photos",
    security(("BearerAuth" = [])),
    params(("token" = String, Path, description = "The link's token")),
    responses((status = 200, description = "Where they stand", body = JoinState))
)]
pub async fn join_state(
    State(state): State<AppState>,
    user: AuthAccount,
    proof: crate::link_password::LinkProof,
    Path(token): Path<String>,
) -> AppResult<Json<JoinState>> {
    let me = trusted_uuid(&user.account_id)?;
    let (_, album, owner, _) = link_album(&state, &proof, &token).await?;
    Ok(Json(JoinState {
        standing: standing(&state, album, owner, me).await?,
        album_id: album,
    }))
}

/// `POST /api/v1/drive/public-links/{token}/join` — ask to join the link's
/// album. The owner's Kutup completes it with a signed share; until then the
/// person's standing is `requested`. One open request per person and album,
/// and at most the site's `photos.join_requests_per_day` a day.
#[utoipa::path(
    post,
    path = "/api/v1/drive/public-links/{token}/join",
    tag = "photos",
    security(("BearerAuth" = [])),
    params(("token" = String, Path, description = "The link's token")),
    responses(
        (status = 200, description = "Where they stand now", body = JoinState),
        (status = 403, description = "This link does not let people join (code joiningOff)"),
        (status = 429, description = "Too many requests today (code joinRequestsLimit)"),
    )
)]
pub async fn request_join(
    State(state): State<AppState>,
    user: AuthAccount,
    proof: crate::link_password::LinkProof,
    Path(token): Path<String>,
) -> AppResult<Json<JoinState>> {
    let me = trusted_uuid(&user.account_id)?;
    let (link, album, owner, allow_join) = link_album(&state, &proof, &token).await?;
    let now = standing(&state, album, owner, me).await?;
    if now != JoinStanding::None {
        return Ok(Json(JoinState {
            standing: now,
            album_id: album,
        }));
    }
    // Invited already: opening the link and joining is accepting that.
    let accepted = sqlx::query(
        "UPDATE drive_collection_shares SET accepted_at = now()
          WHERE collection_id = $1 AND recipient_account_id = $2 AND accepted_at IS NULL",
    )
    .bind(album)
    .bind(me)
    .execute(&state.pool)
    .await?;
    if accepted.rows_affected() > 0 {
        return Ok(Json(JoinState {
            standing: JoinStanding::Member,
            album_id: album,
        }));
    }
    if !allow_join {
        return Err(AppError::forbidden("this link does not let people join")
            .with_details(serde_json::json!({ "code": "joiningOff" })));
    }
    let most = crate::site_settings::PHOTOS_JOIN_REQUESTS_PER_DAY
        .load_for(&state.pool, me)
        .await?;
    let today: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM photos_join_requests
          WHERE account_id = $1 AND requested_at > now() - interval '1 day'",
    )
    .bind(me)
    .fetch_one(&state.pool)
    .await?;
    if today >= most {
        return Err(AppError::new(
            StatusCode::TOO_MANY_REQUESTS,
            "too many join requests today",
        )
        .with_details(serde_json::json!({ "code": "joinRequestsLimit", "max": most })));
    }
    sqlx::query(
        "INSERT INTO photos_join_requests (album_id, account_id, link_id)
         VALUES ($1, $2, $3) ON CONFLICT (album_id, account_id) DO NOTHING",
    )
    .bind(album)
    .bind(me)
    .bind(link)
    .execute(&state.pool)
    .await?;
    Ok(Json(JoinState {
        standing: JoinStanding::Requested,
        album_id: album,
    }))
}

/// A request waiting for the owner's Kutup.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct JoinRequestRow {
    id: Uuid,
    album_id: Uuid,
    account_id: Uuid,
    /// `user@server`: who asked, as the sharing dialog names people.
    account: String,
    #[serde(with = "time::serde::rfc3339")]
    #[schema(value_type = String, format = DateTime)]
    requested_at: OffsetDateTime,
}

/// `GET /api/v1/photos/join-requests` — the open requests to join this
/// account's albums, oldest first, for its client to complete.
#[utoipa::path(
    get,
    path = "/api/v1/photos/join-requests",
    tag = "photos",
    security(("BearerAuth" = [])),
    responses((status = 200, description = "Open requests", body = Vec<JoinRequestRow>))
)]
pub async fn list_requests(
    State(state): State<AppState>,
    user: AuthAccount,
) -> AppResult<Json<Vec<JoinRequestRow>>> {
    let me = trusted_uuid(&user.account_id)?;
    let rows: Vec<(Uuid, Uuid, Uuid, String, OffsetDateTime)> = sqlx::query_as(
        "SELECT r.id, r.album_id, r.account_id, a.username, r.requested_at
           FROM photos_join_requests r
           JOIN drive_collections c ON c.id = r.album_id
           JOIN drive_public_shares p ON p.id = r.link_id
           JOIN accounts a ON a.id = r.account_id
          WHERE c.owner_account_id = $1 AND c.deleted_at IS NULL
            AND p.allow_join AND p.owner_removed_at IS NULL
          ORDER BY r.requested_at
          LIMIT 200",
    )
    .bind(me)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(
        rows.into_iter()
            .map(
                |(id, album_id, account_id, username, requested_at)| JoinRequestRow {
                    id,
                    album_id,
                    account_id,
                    account: format!("{username}@{}", state.config.chat_server_name),
                    requested_at,
                },
            )
            .collect(),
    ))
}

/// `DELETE /api/v1/photos/join-requests/{id}` — a request done (its share
/// sealed) or declined, by the album's owner.
#[utoipa::path(
    delete,
    path = "/api/v1/photos/join-requests/{id}",
    tag = "photos",
    security(("BearerAuth" = [])),
    params(("id" = String, Path, description = "Request id")),
    responses(
        (status = 204, description = "Removed"),
        (status = 404, description = "No such request on this account's albums"),
    )
)]
pub async fn resolve_request(
    State(state): State<AppState>,
    user: AuthAccount,
    Path(id): Path<String>,
) -> AppResult<StatusCode> {
    let me = trusted_uuid(&user.account_id)?;
    let id = Uuid::parse_str(&id).map_err(|_| AppError::not_found("not found"))?;
    let removed = sqlx::query(
        "DELETE FROM photos_join_requests r USING drive_collections c
          WHERE r.id = $1 AND c.id = r.album_id AND c.owner_account_id = $2",
    )
    .bind(id)
    .bind(me)
    .execute(&state.pool)
    .await?;
    if removed.rows_affected() == 0 {
        return Err(AppError::not_found("not found"));
    }
    Ok(StatusCode::NO_CONTENT)
}
