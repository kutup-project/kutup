//! Moderation of public links: reports from anyone who opened one, and what
//! an administrator does with them (docs/architecture.md, "File editor
//! route").
//!
//! The server cannot read what a link shows. A reporter may hand over the
//! whole link, key included, so an administrator can look; it is kept only
//! while the report is open. An administrator dismisses a report, takes the
//! link down, or disables its owner's account (`PUT /api/v1/admin/accounts/{id}`),
//! which takes every link of theirs down with it. A link that is down answers
//! `410` with `code: "linkRemoved"`.

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sqlx::PgPool;
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::audit_log::AdminAction;
use crate::error::{AppError, AppResult};
use crate::handlers::admin::audit;
use crate::middleware::AdminAccount;
use crate::AppState;

/// Why someone reports a link.
const REASONS: [&str; 5] = ["phishing", "malware", "illegal", "abuse", "other"];
const MAX_DETAILS_CHARS: usize = 2000;
const MAX_LINK_CHARS: usize = 2048;
/// A reported link's password: what a link password can be at most (1024 bytes).
const MAX_LINK_PASSWORD_CHARS: usize = 1024;
/// Open reports kept per link: more say nothing new, and a script could
/// otherwise fill the table through one token.
const MAX_OPEN_REPORTS_PER_LINK: i64 = 50;

/// The `410` a link that was taken down answers, whatever is asked of it.
pub(crate) fn link_removed() -> AppError {
    AppError::new(StatusCode::GONE, "this link was removed")
        .with_details(json!({ "code": "linkRemoved" }))
}

/// Refuses a link that may not be opened now (`crate::public_sharing`).
pub(crate) async fn ensure_link_up(pool: &PgPool, token: &str, signed_in: bool) -> AppResult<()> {
    crate::public_sharing::ensure_link_up(pool, token, signed_in).await
}

/// Resolves every open report on `owner`'s links (their account was disabled).
pub(crate) async fn resolve_reports_of_owner(
    pool: &PgPool,
    owner: Uuid,
    admin: Uuid,
) -> AppResult<()> {
    sqlx::query(
        "UPDATE drive_public_link_reports r
            SET resolved_at = NOW(), resolved_by_account_id = $2, resolution = 'disabled', link = NULL, link_password = NULL
           FROM drive_public_shares p
          WHERE r.share_id = p.id AND p.owner_account_id = $1 AND r.resolved_at IS NULL",
    )
    .bind(owner)
    .bind(admin)
    .execute(pool)
    .await?;
    Ok(())
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReportLinkRequest {
    /// `phishing`, `malware`, `illegal`, `abuse` or `other`.
    reason: String,
    #[serde(default)]
    details: String,
    /// The whole link, key included, when the reporter lets administrators
    /// look: a public page of this server's for this token.
    #[serde(default)]
    link: Option<String>,
    /// A password-protected link's password, when the reporter gives it with
    /// the link (as Proton's report form): kept only while the report is open.
    #[serde(default)]
    link_password: Option<String>,
}

/// Whether `link` is one of this server's public pages for `token`: an
/// administrator opens it, so it must not lead anywhere else.
fn is_link_to(state: &AppState, link: &str, token: &str) -> bool {
    let Ok(url) = url::Url::parse(link) else {
        return false;
    };
    let origin = url.origin().ascii_serialization();
    let apps = &state.config.apps;
    let ours = [&apps.drive, &apps.office, &apps.photos]
        .iter()
        .any(|app| app.trim_end_matches('/') == origin);
    let mut path = url.path_segments().into_iter().flatten();
    ours && url.username().is_empty()
        && url.password().is_none()
        && path.next() == Some("s")
        && path.next() == Some(token)
        // A link to one file in a folder's: `/s/<token>/<fileId>`.
        && path.next().is_none_or(|file| Uuid::parse_str(file).is_ok() && path.next().is_none())
}

/// `POST /api/v1/drive/public-links/{token}/report` — report a public link to the server's
/// administrators. Anonymous; rate-limited per address, which is not kept.
#[utoipa::path(
    post,
    path = "/api/v1/drive/public-links/{token}/report",
    tag = "drive",
    params(("token" = String, Path, description = "Share token (the capability)")),
    request_body = ReportLinkRequest,
    responses(
        (status = 204, description = "Reported"),
        (status = 404, description = "No such link"),
        (status = 410, description = "The link was removed")
    )
)]
pub async fn report_public_link(
    State(state): State<AppState>,
    viewer: crate::middleware::Viewer,
    Path(token): Path<String>,
    Json(req): Json<ReportLinkRequest>,
) -> AppResult<Response> {
    if !REASONS.contains(&req.reason.as_str()) {
        return Err(AppError::bad_request("unknown reason"));
    }
    let details = req.details.trim();
    if details.chars().count() > MAX_DETAILS_CHARS {
        return Err(AppError::bad_request("details are too long"));
    }
    let link = match req.link.as_deref().map(str::trim).filter(|l| !l.is_empty()) {
        Some(link)
            if link.chars().count() > MAX_LINK_CHARS || !is_link_to(&state, link, &token) =>
        {
            return Err(AppError::bad_request("the link is not this public link"))
        }
        other => other,
    };
    let link_password = match req.link_password.as_deref().filter(|p| !p.is_empty()) {
        Some(_) if link.is_none() => {
            return Err(AppError::bad_request("a link password comes with the link"))
        }
        Some(p) if p.chars().count() > MAX_LINK_PASSWORD_CHARS => {
            return Err(AppError::bad_request("the link password is too long"))
        }
        other => other,
    };
    ensure_link_up(&state.pool, &token, viewer.signed_in).await?;
    let share: Option<Uuid> =
        sqlx::query_scalar("SELECT id FROM drive_public_shares WHERE token = $1")
            .bind(&token)
            .fetch_optional(&state.pool)
            .await?;
    let Some(share) = share else {
        return Err(AppError::not_found("not found"));
    };
    // Past the cap, a report is accepted and not stored: the link is already
    // waiting for an administrator.
    sqlx::query(
        "INSERT INTO drive_public_link_reports (share_id, reason, details, link, link_password)
         SELECT $1, $2, $3, $4, $6
          WHERE (SELECT COUNT(*) FROM drive_public_link_reports WHERE share_id = $1 AND resolved_at IS NULL) < $5",
    )
    .bind(share)
    .bind(&req.reason)
    .bind(details)
    .bind(link)
    .bind(MAX_OPEN_REPORTS_PER_LINK)
    .bind(link_password)
    .execute(&state.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// One report, with the link and account it is about.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct LinkReport {
    id: Uuid,
    reason: String,
    details: String,
    /// The whole link, when the reporter gave it (open reports only).
    link: Option<String>,
    /// A password-protected link's password, when the reporter gave it
    /// (open reports only).
    link_password: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339::option")]
    resolved_at: Option<OffsetDateTime>,
    /// `dismissed`, `removed`, `disabled` or `blocked`.
    resolution: Option<String>,
    share_id: Uuid,
    /// `collection` (a folder or album) or `file`.
    share_type: String,
    #[serde(with = "time::serde::rfc3339")]
    share_created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339::option")]
    share_removed_at: Option<OffsetDateTime>,
    /// Why an operator blocked the link (`legalOrder`, `abuse`, `other`);
    /// none while it isn't blocked.
    share_blocked_reason: Option<String>,
    owner_account_id: Uuid,
    owner_username: String,
    owner_is_active: bool,
    /// Open reports on the same link, this one included.
    open_reports_on_link: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportsQuery {
    /// `open` (default) or `resolved` (the latest 100).
    #[serde(default)]
    status: Option<String>,
}

/// A report as the list reads it.
#[derive(sqlx::FromRow)]
struct ReportRow {
    id: Uuid,
    reason: String,
    details: String,
    link: Option<String>,
    link_password: Option<String>,
    created_at: OffsetDateTime,
    resolved_at: Option<OffsetDateTime>,
    resolution: Option<String>,
    share_id: Uuid,
    share_type: String,
    share_created_at: OffsetDateTime,
    share_removed_at: Option<OffsetDateTime>,
    share_blocked_reason: Option<String>,
    owner_account_id: Uuid,
    owner_username: Option<String>,
    owner_is_active: bool,
    open_reports_on_link: i64,
}

/// `GET /api/v1/admin/reports` — reports on public links, oldest open first
/// (or the latest resolved).
#[utoipa::path(
    get,
    path = "/api/v1/admin/reports",
    tag = "admin",
    security(("BearerAuth" = [])),
    params(("status" = Option<String>, Query, description = "`open` (default) or `resolved`")),
    responses((status = 200, description = "Reports", body = [LinkReport]))
)]
pub async fn list_reports(
    State(state): State<AppState>,
    _admin: AdminAccount,
    Query(q): Query<ReportsQuery>,
) -> AppResult<Response> {
    let resolved = match q.status.as_deref() {
        None | Some("open") => false,
        Some("resolved") => true,
        Some(_) => return Err(AppError::bad_request("unknown status")),
    };
    let rows: Vec<ReportRow> = sqlx::query_as(if resolved {
        "SELECT r.id, r.reason, r.details, r.link, r.link_password, r.created_at, r.resolved_at, r.resolution,
                p.id AS share_id, p.share_type, p.created_at AS share_created_at,
                p.removed_at AS share_removed_at, p.blocked_reason AS share_blocked_reason,
                u.id AS owner_account_id, u.username AS owner_username, u.state = 'active' AS owner_is_active,
                (SELECT COUNT(*) FROM drive_public_link_reports o WHERE o.share_id = p.id AND o.resolved_at IS NULL)
                  AS open_reports_on_link
           FROM drive_public_link_reports r
           JOIN drive_public_shares p ON p.id = r.share_id
           JOIN accounts u ON u.id = p.owner_account_id
          WHERE r.resolved_at IS NOT NULL
          ORDER BY r.resolved_at DESC LIMIT 100"
    } else {
        "SELECT r.id, r.reason, r.details, r.link, r.link_password, r.created_at, r.resolved_at, r.resolution,
                p.id AS share_id, p.share_type, p.created_at AS share_created_at,
                p.removed_at AS share_removed_at, p.blocked_reason AS share_blocked_reason,
                u.id AS owner_account_id, u.username AS owner_username, u.state = 'active' AS owner_is_active,
                (SELECT COUNT(*) FROM drive_public_link_reports o WHERE o.share_id = p.id AND o.resolved_at IS NULL)
                  AS open_reports_on_link
           FROM drive_public_link_reports r
           JOIN drive_public_shares p ON p.id = r.share_id
           JOIN accounts u ON u.id = p.owner_account_id
          WHERE r.resolved_at IS NULL
          ORDER BY r.created_at ASC LIMIT 500"
    })
    .fetch_all(&state.pool)
    .await?;
    let reports: Vec<LinkReport> = rows
        .into_iter()
        .map(|r| LinkReport {
            id: r.id,
            reason: r.reason,
            details: r.details,
            link: r.link,
            link_password: r.link_password,
            created_at: r.created_at,
            resolved_at: r.resolved_at,
            resolution: r.resolution,
            share_id: r.share_id,
            share_type: r.share_type,
            share_created_at: r.share_created_at,
            share_removed_at: r.share_removed_at,
            share_blocked_reason: r.share_blocked_reason,
            owner_account_id: r.owner_account_id,
            owner_username: r.owner_username.unwrap_or_default(),
            owner_is_active: r.owner_is_active,
            open_reports_on_link: r.open_reports_on_link,
        })
        .collect();
    Ok(Json(reports).into_response())
}

/// The open report `id`'s link and its owner.
async fn open_report(pool: &PgPool, id: &str) -> AppResult<(Uuid, Uuid, Uuid)> {
    let id = Uuid::parse_str(id).map_err(|_| AppError::not_found("not found"))?;
    let row: Option<(Uuid, Uuid)> = sqlx::query_as(
        "SELECT p.id, p.owner_account_id
           FROM drive_public_link_reports r
           JOIN drive_public_shares p ON p.id = r.share_id
          WHERE r.id = $1 AND r.resolved_at IS NULL",
    )
    .bind(id)
    .fetch_optional(pool)
    .await?;
    let (share, owner) = row.ok_or_else(|| AppError::not_found("not found"))?;
    Ok((id, share, owner))
}

fn admin_id(admin: &AdminAccount) -> AppResult<Uuid> {
    Uuid::parse_str(&admin.account_id).map_err(|_| AppError::unauthorized("unauthorized"))
}

/// `POST /api/v1/admin/reports/{id}/dismiss` — nothing wrong: close the report.
#[utoipa::path(
    post,
    path = "/api/v1/admin/reports/{id}/dismiss",
    tag = "admin",
    security(("BearerAuth" = [])),
    params(("id" = String, Path, description = "Report id")),
    responses((status = 204, description = "Dismissed"), (status = 404, description = "No such open report"))
)]
pub async fn dismiss_report(
    State(state): State<AppState>,
    admin: AdminAccount,
    Path(id): Path<String>,
) -> AppResult<Response> {
    let (report, share, owner) = open_report(&state.pool, &id).await?;
    sqlx::query(
        "UPDATE drive_public_link_reports
            SET resolved_at = NOW(), resolved_by_account_id = $2, resolution = 'dismissed', link = NULL, link_password = NULL
          WHERE id = $1 AND resolved_at IS NULL",
    )
    .bind(report)
    .bind(admin_id(&admin)?)
    .execute(&state.pool)
    .await?;
    audit(
        &state.pool,
        &admin.account_id,
        AdminAction::ReportDismiss,
        Some(owner),
        json!({ "reportId": report, "shareId": share }),
    )
    .await;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// `POST /api/v1/admin/reports/{id}/remove-link` — take the reported link down
/// and close every open report on it.
#[utoipa::path(
    post,
    path = "/api/v1/admin/reports/{id}/remove-link",
    tag = "admin",
    security(("BearerAuth" = [])),
    params(("id" = String, Path, description = "Report id")),
    responses((status = 204, description = "Link removed"), (status = 404, description = "No such open report"))
)]
pub async fn remove_reported_link(
    State(state): State<AppState>,
    admin: AdminAccount,
    Path(id): Path<String>,
) -> AppResult<Response> {
    let (report, share, owner) = open_report(&state.pool, &id).await?;
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "UPDATE drive_public_shares SET removed_at = COALESCE(removed_at, NOW()) WHERE id = $1",
    )
    .bind(share)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE drive_public_link_reports
            SET resolved_at = NOW(), resolved_by_account_id = $2, resolution = 'removed', link = NULL, link_password = NULL
          WHERE share_id = $1 AND resolved_at IS NULL",
    )
    .bind(share)
    .bind(admin_id(&admin)?)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    audit(
        &state.pool,
        &admin.account_id,
        AdminAction::ShareRemove,
        Some(owner),
        json!({ "reportId": report, "shareId": share }),
    )
    .await;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// A public link as an administrator sees it: never what it shows, which the
/// server cannot read.
#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct AdminPublicLink {
    share_id: Uuid,
    /// `collection` (a folder or an album), `file`, `calendar` or `bookingPage`.
    share_type: String,
    #[serde(with = "time::serde::rfc3339")]
    #[schema(value_type = String, format = DateTime)]
    created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(value_type = Option<String>, format = DateTime)]
    expires_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(value_type = Option<String>, format = DateTime)]
    removed_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(value_type = Option<String>, format = DateTime)]
    blocked_at: Option<OffsetDateTime>,
    /// This link's own block.
    blocked_reason: Option<String>,
    blocked_reference: Option<String>,
    /// Why it doesn't open, by its own block or another link's to the same
    /// file, folder or calendar.
    target_blocked_reason: Option<String>,
    owner_account_id: Uuid,
    owner_username: String,
    owner_is_active: bool,
}

const ADMIN_LINK_SQL: &str =
    "SELECT p.id AS share_id, p.share_type, p.created_at, p.expires_at, p.removed_at,
            p.blocked_at, p.blocked_reason, p.blocked_reference,
            COALESCE(p.blocked_reason, kutup_target_blocked(p.share_type, p.target_id))
              AS target_blocked_reason,
            u.id AS owner_account_id, COALESCE(u.username, '') AS owner_username,
            u.state = 'active' AS owner_is_active
       FROM drive_public_shares p JOIN accounts u ON u.id = p.owner_account_id";

/// The calendar links and booking pages `source` names, as [`ADMIN_LINK_SQL`].
fn calendar_links_sql(source: &str) -> String {
    format!(
        "WITH l AS ({source})
         SELECT l.link_id AS share_id, l.kind AS share_type, l.created_at,
                NULL::timestamptz AS expires_at, NULL::timestamptz AS removed_at,
                b.blocked_at, b.reason AS blocked_reason, b.reference AS blocked_reference,
                COALESCE(b.reason, (SELECT o.reason FROM calendar_link_blocks o
                                     WHERE o.calendar_id = l.calendar_id
                                     ORDER BY (o.reason = 'legalOrder') DESC, o.blocked_at LIMIT 1))
                  AS target_blocked_reason,
                u.id AS owner_account_id, COALESCE(u.username, '') AS owner_username,
                u.state = 'active' AS owner_is_active
           FROM l JOIN accounts u ON u.id = l.owner_account_id
           LEFT JOIN calendar_link_blocks b ON b.kind = l.kind AND b.link_id = l.link_id"
    )
}

/// The one of kind `$1` with id `$2`; a blocked one its owner deleted too.
const ONE_CALENDAR_LINK: &str =
    "SELECT 'calendar' AS kind, k.id AS link_id, k.created_at, c.owner_account_id, k.calendar_id
       FROM calendar_links k JOIN calendars c ON c.id = k.calendar_id
      WHERE $1 = 'calendar' AND k.id = $2
     UNION
     SELECT 'bookingPage', p.id, p.created_at, p.account_id, NULL
       FROM calendar_booking_pages p WHERE $1 = 'bookingPage' AND p.id = $2
     UNION
     SELECT kind, link_id, link_created_at, owner_account_id, calendar_id
       FROM calendar_link_blocks WHERE kind = $1 AND link_id = $2";

/// What an address names.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub enum PublicLinkKind {
    /// Drive's, Photos' or Office's (`/s/{token}`).
    #[default]
    Share,
    /// A calendar's (`/l/{id}`, or its feed's address).
    Calendar,
    /// `/book/{id}`.
    BookingPage,
}

/// `POST /api/v1/admin/public-links/lookup` body.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct LookupLinkRequest {
    #[serde(default)]
    kind: PublicLinkKind,
    /// The address's token or id. The part after `#` (or a feed's `key`) is
    /// the link's key: a client never sends it.
    token: String,
}

async fn calendar_link(pool: &PgPool, kind: &str, id: &str) -> AppResult<Option<AdminPublicLink>> {
    let Ok(id) = Uuid::parse_str(id) else {
        return Ok(None);
    };
    Ok(sqlx::query_as(&calendar_links_sql(ONE_CALENDAR_LINK))
        .bind(kind)
        .bind(id)
        .fetch_optional(pool)
        .await?)
}

/// `POST /api/v1/admin/public-links/lookup` — the public link an address
/// names, so one nobody reported (a court order gives its address) can be
/// blocked. In the body, so the token reaches no access log.
#[utoipa::path(
    post,
    path = "/api/v1/admin/public-links/lookup",
    tag = "admin",
    security(("BearerAuth" = [])),
    request_body = LookupLinkRequest,
    responses((status = 200, description = "The link", body = AdminPublicLink), (status = 404, description = "No such link"))
)]
pub async fn lookup_link(
    State(state): State<AppState>,
    _admin: AdminAccount,
    Json(req): Json<LookupLinkRequest>,
) -> AppResult<Response> {
    let link: Option<AdminPublicLink> = match req.kind {
        PublicLinkKind::Share => {
            sqlx::query_as(&format!("{ADMIN_LINK_SQL} WHERE p.token = $1"))
                .bind(&req.token)
                .fetch_optional(&state.pool)
                .await?
        }
        PublicLinkKind::Calendar => calendar_link(&state.pool, "calendar", &req.token).await?,
        PublicLinkKind::BookingPage => {
            calendar_link(&state.pool, "bookingPage", &req.token).await?
        }
    };
    let link = link.ok_or_else(|| AppError::not_found("not found"))?;
    Ok(Json(link).into_response())
}

/// `GET /api/v1/admin/public-links/blocked` — the links an operator blocked,
/// the latest 500 first.
#[utoipa::path(
    get,
    path = "/api/v1/admin/public-links/blocked",
    tag = "admin",
    security(("BearerAuth" = [])),
    responses((status = 200, description = "Blocked links", body = [AdminPublicLink]))
)]
pub async fn list_blocked_links(
    State(state): State<AppState>,
    _admin: AdminAccount,
) -> AppResult<Response> {
    let mut links: Vec<AdminPublicLink> = sqlx::query_as(&format!(
        "{ADMIN_LINK_SQL} WHERE p.blocked_at IS NOT NULL ORDER BY p.blocked_at DESC LIMIT 500"
    ))
    .fetch_all(&state.pool)
    .await?;
    let calendars: Vec<AdminPublicLink> = sqlx::query_as(&format!(
        "{} ORDER BY b.blocked_at DESC LIMIT 500",
        calendar_links_sql(
            "SELECT kind, link_id, link_created_at AS created_at, owner_account_id, calendar_id
               FROM calendar_link_blocks"
        )
    ))
    .fetch_all(&state.pool)
    .await?;
    links.extend(calendars);
    links.sort_by_key(|link| std::cmp::Reverse(link.blocked_at));
    links.truncate(500);
    Ok(Json(links).into_response())
}

/// Why an operator blocks a link (docs/plans/server-personal-data.md, A11).
const BLOCK_REASONS: [&str; 3] = ["legalOrder", "abuse", "other"];

/// `POST /api/v1/admin/public-links/{id}/block` body.
#[derive(Debug, Default, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", default)]
pub struct BlockLinkRequest {
    /// `legalOrder` (the link answers 451), `abuse` or `other` (410).
    reason: String,
    /// An order's number or another reference, for the administrators only.
    reference: Option<String>,
}

impl BlockLinkRequest {
    /// The reference to keep, once the reason and it are ones we take.
    fn checked(&self) -> AppResult<Option<&str>> {
        if !BLOCK_REASONS.contains(&self.reason.as_str()) {
            return Err(AppError::bad_request(
                "reason must be legalOrder, abuse or other",
            ));
        }
        let reference = self
            .reference
            .as_deref()
            .map(str::trim)
            .filter(|r| !r.is_empty());
        if reference.is_some_and(|r| r.chars().count() > 200) {
            return Err(AppError::bad_request("the reference is too long"));
        }
        Ok(reference)
    }
}

/// Blocks a calendar's link or a booking page (`kind` as in
/// `calendar_link_blocks`), again to change the reason. Audited as a Drive
/// link's block is.
async fn block_calendar_link(
    state: &AppState,
    admin: &AdminAccount,
    kind: &str,
    id: &str,
    req: &BlockLinkRequest,
) -> AppResult<Response> {
    let id = Uuid::parse_str(id).map_err(|_| AppError::not_found("not found"))?;
    let reference = req.checked()?;
    let admin_uuid = admin_id(admin)?;
    let mut tx = state.pool.begin().await?;
    let owner: Option<Uuid> = sqlx::query_scalar(&format!(
        "WITH l AS ({ONE_CALENDAR_LINK})
         INSERT INTO calendar_link_blocks
                (kind, link_id, link_created_at, owner_account_id, calendar_id,
                 reason, reference, blocked_by_account_id)
         SELECT kind, link_id, created_at, owner_account_id, calendar_id, $3, $4, $5 FROM l
         ON CONFLICT (kind, link_id) DO UPDATE
            SET reason = EXCLUDED.reason, reference = EXCLUDED.reference,
                blocked_by_account_id = EXCLUDED.blocked_by_account_id, blocked_at = now()
         RETURNING owner_account_id"
    ))
    .bind(kind)
    .bind(id)
    .bind(&req.reason)
    .bind(reference)
    .bind(admin_uuid)
    .fetch_optional(&mut *tx)
    .await?;
    let owner = owner.ok_or_else(|| AppError::not_found("not found"))?;
    crate::audit_log::append_in(
        &mut tx,
        crate::audit_log::Actor::Admin(admin_uuid),
        AdminAction::ShareBlock,
        Some(owner),
        &json!({ "shareId": id, "reason": req.reason, "reference": reference }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// Lifts [`block_calendar_link`]'s block.
async fn unblock_calendar_link(
    state: &AppState,
    admin: &AdminAccount,
    kind: &str,
    id: &str,
) -> AppResult<Response> {
    let id = Uuid::parse_str(id).map_err(|_| AppError::not_found("not found"))?;
    let admin_uuid = admin_id(admin)?;
    let mut tx = state.pool.begin().await?;
    let lifted: Option<(Uuid, String)> = sqlx::query_as(
        "DELETE FROM calendar_link_blocks WHERE kind = $1 AND link_id = $2
         RETURNING owner_account_id, reason",
    )
    .bind(kind)
    .bind(id)
    .fetch_optional(&mut *tx)
    .await?;
    let (owner, reason) = lifted.ok_or_else(|| AppError::not_found("not found"))?;
    crate::audit_log::append_in(
        &mut tx,
        crate::audit_log::Actor::Admin(admin_uuid),
        AdminAction::ShareUnblock,
        Some(owner),
        &json!({ "shareId": id, "reason": reason }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// `POST /api/v1/admin/calendar-links/{id}/block` — block a calendar's link,
/// and with it every link to that calendar, new ones too. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/calendar-links/{id}/block",
    tag = "admin",
    security(("BearerAuth" = [])),
    params(("id" = String, Path, description = "Calendar link id")),
    request_body = BlockLinkRequest,
    responses((status = 204, description = "Blocked"), (status = 404, description = "No such link"))
)]
pub async fn block_calendar(
    State(state): State<AppState>,
    admin: AdminAccount,
    Path(id): Path<String>,
    Json(req): Json<BlockLinkRequest>,
) -> AppResult<Response> {
    block_calendar_link(&state, &admin, "calendar", &id, &req).await
}

/// `DELETE /api/v1/admin/calendar-links/{id}/block` — lift the block. Audited.
#[utoipa::path(
    delete,
    path = "/api/v1/admin/calendar-links/{id}/block",
    tag = "admin",
    security(("BearerAuth" = [])),
    params(("id" = String, Path, description = "Calendar link id")),
    responses((status = 204, description = "Unblocked"), (status = 404, description = "Not blocked"))
)]
pub async fn unblock_calendar(
    State(state): State<AppState>,
    admin: AdminAccount,
    Path(id): Path<String>,
) -> AppResult<Response> {
    unblock_calendar_link(&state, &admin, "calendar", &id).await
}

/// `POST /api/v1/admin/booking-pages/{id}/block` — block one booking page. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/booking-pages/{id}/block",
    tag = "admin",
    security(("BearerAuth" = [])),
    params(("id" = String, Path, description = "Booking page id")),
    request_body = BlockLinkRequest,
    responses((status = 204, description = "Blocked"), (status = 404, description = "No such page"))
)]
pub async fn block_booking_page(
    State(state): State<AppState>,
    admin: AdminAccount,
    Path(id): Path<String>,
    Json(req): Json<BlockLinkRequest>,
) -> AppResult<Response> {
    block_calendar_link(&state, &admin, "bookingPage", &id, &req).await
}

/// `DELETE /api/v1/admin/booking-pages/{id}/block` — lift the block. Audited.
#[utoipa::path(
    delete,
    path = "/api/v1/admin/booking-pages/{id}/block",
    tag = "admin",
    security(("BearerAuth" = [])),
    params(("id" = String, Path, description = "Booking page id")),
    responses((status = 204, description = "Unblocked"), (status = 404, description = "Not blocked"))
)]
pub async fn unblock_booking_page(
    State(state): State<AppState>,
    admin: AdminAccount,
    Path(id): Path<String>,
) -> AppResult<Response> {
    unblock_calendar_link(&state, &admin, "bookingPage", &id).await
}

/// `POST /api/v1/admin/public-links/{id}/block` — block one public link: it answers
/// `451` (a legal order) or `410` (another reason) with `linkBlocked`, and
/// its open reports are closed as `blocked`. Blocking again changes the
/// reason. Audited.
#[utoipa::path(
    post,
    path = "/api/v1/admin/public-links/{id}/block",
    tag = "admin",
    security(("BearerAuth" = [])),
    params(("id" = String, Path, description = "Public link (share) id")),
    request_body = BlockLinkRequest,
    responses((status = 204, description = "Blocked"), (status = 404, description = "No such link"))
)]
pub async fn block_link(
    State(state): State<AppState>,
    admin: AdminAccount,
    Path(id): Path<String>,
    Json(req): Json<BlockLinkRequest>,
) -> AppResult<Response> {
    let share = Uuid::parse_str(&id).map_err(|_| AppError::not_found("not found"))?;
    let reference = req.checked()?;
    let admin_uuid = admin_id(&admin)?;
    let mut tx = state.pool.begin().await?;
    let owner: Option<Uuid> = sqlx::query_scalar(
        "UPDATE drive_public_shares p
            SET blocked_at = now(), blocked_reason = $2, blocked_reference = $3, blocked_by_account_id = $4
          WHERE p.id = $1
          RETURNING p.owner_account_id",
    )
    .bind(share)
    .bind(&req.reason)
    .bind(reference)
    .bind(admin_uuid)
    .fetch_optional(&mut *tx)
    .await?;
    let Some(owner) = owner else {
        return Err(AppError::not_found("not found"));
    };
    sqlx::query(
        // Erased on every resolution, as the others: a resolved report keeps
        // no link or link password (the table's CHECKs); the block's own
        // record (reason, reference, the audit log) is what stays.
        "UPDATE drive_public_link_reports
            SET resolved_at = NOW(), resolved_by_account_id = $2, resolution = 'blocked',
                link = NULL, link_password = NULL
          WHERE share_id = $1 AND resolved_at IS NULL",
    )
    .bind(share)
    .bind(admin_uuid)
    .execute(&mut *tx)
    .await?;
    // In the block's own transaction: the record of who blocked what, why.
    crate::audit_log::append_in(
        &mut tx,
        crate::audit_log::Actor::Admin(admin_uuid),
        AdminAction::ShareBlock,
        Some(owner),
        &json!({
            "shareId": share,
            "reason": req.reason,
            "reference": reference,
        }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

/// `DELETE /api/v1/admin/public-links/{id}/block` — lift a link's block. Audited.
#[utoipa::path(
    delete,
    path = "/api/v1/admin/public-links/{id}/block",
    tag = "admin",
    security(("BearerAuth" = [])),
    params(("id" = String, Path, description = "Public link (share) id")),
    responses((status = 204, description = "Unblocked"), (status = 404, description = "No such link"))
)]
pub async fn unblock_link(
    State(state): State<AppState>,
    admin: AdminAccount,
    Path(id): Path<String>,
) -> AppResult<Response> {
    let share = Uuid::parse_str(&id).map_err(|_| AppError::not_found("not found"))?;
    let admin_uuid = admin_id(&admin)?;
    let mut tx = state.pool.begin().await?;
    let row: Option<(Uuid, Option<String>, bool)> = sqlx::query_as(
        "SELECT p.owner_account_id, p.blocked_reason, p.owner_removed_at IS NOT NULL
           FROM drive_public_shares p
          WHERE p.id = $1 FOR UPDATE OF p",
    )
    .bind(share)
    .fetch_optional(&mut *tx)
    .await?;
    let Some((owner, was, owner_removed)) = row else {
        return Err(AppError::not_found("not found"));
    };
    let Some(reason) = was else {
        return Ok(StatusCode::NO_CONTENT.into_response());
    };
    if owner_removed {
        // Its owner removed it while it was blocked: kept only for the block.
        sqlx::query("DELETE FROM drive_public_shares WHERE id = $1")
            .bind(share)
            .execute(&mut *tx)
            .await?;
    } else {
        sqlx::query(
            "UPDATE drive_public_shares
                SET blocked_at = NULL, blocked_reason = NULL, blocked_reference = NULL,
                    blocked_by_account_id = NULL
              WHERE id = $1",
        )
        .bind(share)
        .execute(&mut *tx)
        .await?;
    }
    crate::audit_log::append_in(
        &mut tx,
        crate::audit_log::Actor::Admin(admin_uuid),
        AdminAction::ShareUnblock,
        Some(owner),
        &json!({ "shareId": share, "reason": reason }),
    )
    .await?;
    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT.into_response())
}

#[cfg(test)]
mod tests {
    #[test]
    fn reasons_match_the_schema() {
        let schema = include_str!("../../migrations/20261112000000_baseline.up.sql");
        for reason in super::REASONS {
            assert!(schema.contains(&format!("'{reason}'")), "{reason}");
        }
    }

    #[test]
    fn block_reasons_match_the_schema() {
        let schema = include_str!("../../migrations/20261112000000_baseline.up.sql");
        for reason in super::BLOCK_REASONS {
            assert!(schema.contains(&format!("'{reason}'")), "{reason}");
        }
    }
}
