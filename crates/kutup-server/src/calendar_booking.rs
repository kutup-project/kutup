//! Calendar booking pages (docs/plans/calendar-booking-pages.md §4).
//!
//! A page is its owner's: the content sealed under the link's secret (the
//! server never opens it), the owner's own copy of the secret, the access
//! proof's hash, and the **rules** in the clear (ranges, slot length,
//! notice, horizon, `kutup_crypto::calendar_booking_slots`), as event times
//! are. A visitor without an account, holding the link, sees the page's free
//! slots (offered minus busy times of the page's calendar and its conflict
//! calendars, minus slots held on any of the owner's pages) and posts a
//! request sealed to the owner. The request holds its slot until the
//! owner's Kutup turns it into an event it signs and deletes the request
//! (§5): the server never makes the event, and never learns who booked.

use std::net::SocketAddr;

use axum::extract::{ConnectInfo, Path, Query, State};
use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::Json;
use base64::engine::general_purpose::STANDARD;
use base64::Engine as _;
use kutup_crypto::calendar_booking_slots::{free, BookingRulesV1};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::handlers::calendar::coded;
use crate::handlers::calendar_sharing::{access_proof, proof_digest};
use crate::handlers::trusted_uuid;
use crate::middleware::AuthAccount;
use crate::site_settings::{
    CALENDAR_BOOKING_HORIZON_DAYS, CALENDAR_BOOKING_OPEN_REQUESTS, CALENDAR_BOOKING_PAGES,
    CALENDAR_BOOKING_RANGES, CALENDAR_BOOKING_REQUESTS_PER_DAY,
};
use crate::AppState;

/// Public fetches per address (`calendar.rate.booking_fetches`).
static FETCHES: std::sync::LazyLock<crate::ratelimit::RateLimiter> =
    std::sync::LazyLock::new(|| {
        crate::ratelimit::RateLimiter::registered(crate::ratelimit::Limit::CalendarBookingFetches)
    });
/// Requests posted per address (`calendar.rate.booking_requests`).
static REQUESTS: std::sync::LazyLock<crate::ratelimit::RateLimiter> =
    std::sync::LazyLock::new(|| {
        crate::ratelimit::RateLimiter::registered(crate::ratelimit::Limit::CalendarBookingRequests)
    });

/// The header a page's visitor shows its access proof in.
const PROOF_HEADER: &str = "x-kutup-booking-proof";
/// The most conflict calendars a page names (the column's check).
const MAX_CONFLICT_CALENDARS: usize = 20;
/// The largest sealed content and request taken, in base64 (the columns
/// hold 64 KiB).
const MAX_SEALED_B64: usize = 65_536 / 3 * 4 + 4;
const MAX_OWNER_SECRET: usize = 8_192;

fn not_found() -> AppError {
    AppError::not_found("this booking page does not exist")
}

fn now() -> i64 {
    OffsetDateTime::now_utc().unix_timestamp()
}

fn instant(seconds: i64) -> AppResult<OffsetDateTime> {
    OffsetDateTime::from_unix_timestamp(seconds)
        .map_err(|_| AppError::bad_request("a time is out of range"))
}

fn sealed(value: &str, what: &str) -> AppResult<Vec<u8>> {
    if value.is_empty() || value.len() > MAX_SEALED_B64 {
        return Err(AppError::bad_request(format!(
            "{what} is empty or too large"
        )));
    }
    STANDARD
        .decode(value)
        .map_err(|_| AppError::bad_request(format!("{what} is not base64")))
}

fn no_store(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

/// The rules as the owner sends them, checked against the format and the
/// account's limits.
async fn checked_rules(
    state: &AppState,
    owner: Uuid,
    rules: &serde_json::Value,
) -> AppResult<BookingRulesV1> {
    let bytes = serde_json::to_vec(rules).map_err(|_| AppError::bad_request("rules"))?;
    let rules = BookingRulesV1::decode(&bytes)
        .map_err(|error| coded(AppError::bad_request(error.to_string()), "bookingRules"))?;
    let horizon = CALENDAR_BOOKING_HORIZON_DAYS
        .load_for(&state.pool, owner)
        .await?;
    if i64::from(rules.horizon_days) > horizon {
        return Err(AppError::bad_request("the page books too far ahead")
            .with_details(serde_json::json!({ "code": "bookingHorizon", "max": horizon })));
    }
    let ranges = CALENDAR_BOOKING_RANGES.load_for(&state.pool, owner).await?;
    if (rules.weekly.len() + rules.one_off.len()) as i64 > ranges {
        return Err(AppError::bad_request("the page has too many ranges")
            .with_details(serde_json::json!({ "code": "bookingRanges", "max": ranges })));
    }
    Ok(rules)
}

/// The owner's own calendars among `ids`, each once; refused when one is
/// not the owner's (a page's busy times only ever come from its owner's
/// calendars, never from a calendar shared with them).
async fn own_calendars(state: &AppState, owner: Uuid, ids: &[Uuid]) -> AppResult<Vec<Uuid>> {
    let mut ids = ids.to_vec();
    ids.sort_unstable();
    ids.dedup();
    if ids.len() > MAX_CONFLICT_CALENDARS {
        return Err(AppError::bad_request("too many conflict calendars"));
    }
    let owned: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM calendars WHERE id = ANY($1) AND owner_account_id = $2",
    )
    .bind(&ids)
    .bind(owner)
    .fetch_one(&state.pool)
    .await?;
    if owned != ids.len() as i64 {
        return Err(coded(
            AppError::bad_request("a calendar is not this account's"),
            "notOwnCalendar",
        ));
    }
    Ok(ids)
}

/// `POST /api/v1/calendar/booking-pages` body.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewBookingPage {
    /// The page's id, made by the client (its keys are bound to it).
    pub id: Uuid,
    pub calendar_id: Uuid,
    /// The access proof (base64url); the server keeps its hash.
    pub access_proof: String,
    /// The content sealed under the link's secret (base64).
    pub content: String,
    /// The secret sealed by the owner to itself (base64).
    pub owner_secret: String,
    /// `BookingRulesV1`.
    #[schema(value_type = Object)]
    pub rules: serde_json::Value,
    #[serde(default)]
    pub conflict_calendar_ids: Vec<Uuid>,
}

/// A page as its owner sees it.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct BookingPageView {
    pub id: Uuid,
    pub calendar_id: Uuid,
    pub content: String,
    pub owner_secret: String,
    #[schema(value_type = Object)]
    pub rules: serde_json::Value,
    pub conflict_calendar_ids: Vec<Uuid>,
    pub paused: bool,
    /// Why an operator blocked the page; none while it isn't blocked.
    pub blocked_reason: Option<String>,
    /// Requests waiting for the owner's Kutup.
    pub open_requests: i64,
    #[serde(with = "time::serde::rfc3339")]
    #[schema(value_type = String, format = DateTime)]
    pub created_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    #[schema(value_type = String, format = DateTime)]
    pub updated_at: OffsetDateTime,
}

type PageRow = (
    Uuid,
    Uuid,
    Vec<u8>,
    String,
    serde_json::Value,
    Vec<Uuid>,
    bool,
    i64,
    OffsetDateTime,
    OffsetDateTime,
    Option<String>,
);

const PAGE_COLUMNS: &str = "p.id, p.calendar_id, p.content, p.owner_secret, p.rules,
    p.conflict_calendar_ids, p.paused,
    (SELECT count(*) FROM calendar_booking_requests r WHERE r.page_id = p.id),
    p.created_at, p.updated_at,
    (SELECT b.reason FROM calendar_link_blocks b
      WHERE b.kind = 'bookingPage' AND b.link_id = p.id)";

fn page_view(row: PageRow) -> BookingPageView {
    let (
        id,
        calendar_id,
        content,
        owner_secret,
        rules,
        conflicts,
        paused,
        open,
        created,
        updated,
        blocked_reason,
    ) = row;
    BookingPageView {
        id,
        calendar_id,
        content: STANDARD.encode(content),
        owner_secret,
        rules,
        conflict_calendar_ids: conflicts,
        paused,
        blocked_reason,
        open_requests: open,
        created_at: created,
        updated_at: updated,
    }
}

async fn owned_page(state: &AppState, owner: Uuid, id: Uuid) -> AppResult<BookingPageView> {
    let row: Option<PageRow> = sqlx::query_as(&format!(
        "SELECT {PAGE_COLUMNS} FROM calendar_booking_pages p WHERE p.id = $1 AND p.account_id = $2"
    ))
    .bind(id)
    .bind(owner)
    .fetch_optional(&state.pool)
    .await?;
    row.map(page_view).ok_or_else(not_found)
}

/// `POST /api/v1/calendar/booking-pages` — a new booking page on one of
/// the account's own calendars.
#[utoipa::path(
    post,
    path = "/api/v1/calendar/booking-pages",
    tag = "calendar",
    security(("BearerAuth" = [])),
    request_body = NewBookingPage,
    responses(
        (status = 201, body = BookingPageView),
        (status = 400, description = "Bad rules (codes bookingRules, bookingHorizon, bookingRanges) or not the account's calendar (notOwnCalendar)"),
        (status = 409, description = "The id is taken"),
        (status = 422, description = "Too many pages (code bookingPagesLimit)"),
    )
)]
pub async fn create_page(
    State(state): State<AppState>,
    user: AuthAccount,
    Json(req): Json<NewBookingPage>,
) -> AppResult<Response> {
    let owner = trusted_uuid(&user.account_id)?;
    let proof = access_proof(&req.access_proof)
        .ok_or_else(|| AppError::bad_request("the access proof is 32 bytes, base64url"))?;
    let content = sealed(&req.content, "the content")?;
    if req.owner_secret.is_empty() || req.owner_secret.len() > MAX_OWNER_SECRET {
        return Err(AppError::bad_request(
            "the owner's secret is empty or too large",
        ));
    }
    let rules = checked_rules(&state, owner, &req.rules).await?;
    own_calendars(&state, owner, &[req.calendar_id]).await?;
    let conflicts = own_calendars(&state, owner, &req.conflict_calendar_ids).await?;
    let most = CALENDAR_BOOKING_PAGES.load_for(&state.pool, owner).await?;
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "SELECT pg_advisory_xact_lock(hashtextextended('calendar_booking:' || $1::text, 0))",
    )
    .bind(owner)
    .execute(&mut *tx)
    .await?;
    let pages: i64 =
        sqlx::query_scalar("SELECT count(*) FROM calendar_booking_pages WHERE account_id = $1")
            .bind(owner)
            .fetch_one(&mut *tx)
            .await?;
    if pages >= most {
        return Err(
            AppError::new(StatusCode::UNPROCESSABLE_ENTITY, "too many booking pages")
                .with_details(serde_json::json!({ "code": "bookingPagesLimit", "max": most })),
        );
    }
    let inserted = sqlx::query(
        "INSERT INTO calendar_booking_pages
           (id, account_id, calendar_id, access_proof_hash, content, owner_secret, rules,
            conflict_calendar_ids)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (id) DO NOTHING",
    )
    .bind(req.id)
    .bind(owner)
    .bind(req.calendar_id)
    .bind(proof_digest(&proof).to_vec())
    .bind(&content)
    .bind(&req.owner_secret)
    .bind(serde_json::to_value(&rules).map_err(|e| AppError::internal(e.to_string()))?)
    .bind(&conflicts)
    .execute(&mut *tx)
    .await?;
    if inserted.rows_affected() == 0 {
        return Err(AppError::conflict("this booking page id is taken"));
    }
    tx.commit().await?;
    let view = owned_page(&state, owner, req.id).await?;
    Ok((StatusCode::CREATED, Json(view)).into_response())
}

/// `GET /api/v1/calendar/booking-pages` — the account's pages, newest first.
#[utoipa::path(
    get,
    path = "/api/v1/calendar/booking-pages",
    tag = "calendar",
    security(("BearerAuth" = [])),
    responses((status = 200, body = Vec<BookingPageView>))
)]
pub async fn list_pages(
    State(state): State<AppState>,
    user: AuthAccount,
) -> AppResult<Json<Vec<BookingPageView>>> {
    let owner = trusted_uuid(&user.account_id)?;
    let rows: Vec<PageRow> = sqlx::query_as(&format!(
        "SELECT {PAGE_COLUMNS} FROM calendar_booking_pages p WHERE p.account_id = $1
          ORDER BY p.created_at DESC, p.id"
    ))
    .bind(owner)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(rows.into_iter().map(page_view).collect()))
}

/// `PUT /api/v1/calendar/booking-pages/{id}` body: what changes.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangeBookingPage {
    /// The content sealed again under the same secret (base64).
    pub content: Option<String>,
    #[schema(value_type = Option<Object>)]
    pub rules: Option<serde_json::Value>,
    pub conflict_calendar_ids: Option<Vec<Uuid>>,
    pub paused: Option<bool>,
}

/// `PUT /api/v1/calendar/booking-pages/{id}` — the owner changes a page;
/// its link stays the same. Requests already made keep their slots.
#[utoipa::path(
    put,
    path = "/api/v1/calendar/booking-pages/{id}",
    tag = "calendar",
    security(("BearerAuth" = [])),
    params(("id" = Uuid, Path)),
    request_body = ChangeBookingPage,
    responses((status = 200, body = BookingPageView), (status = 400), (status = 404))
)]
pub async fn change_page(
    State(state): State<AppState>,
    user: AuthAccount,
    Path(id): Path<Uuid>,
    Json(req): Json<ChangeBookingPage>,
) -> AppResult<Json<BookingPageView>> {
    let owner = trusted_uuid(&user.account_id)?;
    owned_page(&state, owner, id).await?;
    let content = req
        .content
        .as_deref()
        .map(|value| sealed(value, "the content"))
        .transpose()?;
    let rules = match &req.rules {
        Some(rules) => Some(
            serde_json::to_value(checked_rules(&state, owner, rules).await?)
                .map_err(|e| AppError::internal(e.to_string()))?,
        ),
        None => None,
    };
    let conflicts = match &req.conflict_calendar_ids {
        Some(ids) => Some(own_calendars(&state, owner, ids).await?),
        None => None,
    };
    sqlx::query(
        "UPDATE calendar_booking_pages SET
            content = COALESCE($3, content),
            rules = COALESCE($4, rules),
            conflict_calendar_ids = COALESCE($5, conflict_calendar_ids),
            paused = COALESCE($6, paused),
            updated_at = now()
          WHERE id = $1 AND account_id = $2",
    )
    .bind(id)
    .bind(owner)
    .bind(content)
    .bind(rules)
    .bind(conflicts)
    .bind(req.paused)
    .execute(&state.pool)
    .await?;
    Ok(Json(owned_page(&state, owner, id).await?))
}

/// `DELETE /api/v1/calendar/booking-pages/{id}` — the page and its open
/// requests go; its link opens nothing after.
#[utoipa::path(
    delete,
    path = "/api/v1/calendar/booking-pages/{id}",
    tag = "calendar",
    security(("BearerAuth" = [])),
    params(("id" = Uuid, Path)),
    responses((status = 204), (status = 404))
)]
pub async fn delete_page(
    State(state): State<AppState>,
    user: AuthAccount,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let owner = trusted_uuid(&user.account_id)?;
    let deleted =
        sqlx::query("DELETE FROM calendar_booking_pages WHERE id = $1 AND account_id = $2")
            .bind(id)
            .bind(owner)
            .execute(&state.pool)
            .await?;
    if deleted.rows_affected() == 0 {
        return Err(not_found());
    }
    Ok(StatusCode::NO_CONTENT)
}

/// A request waiting for the owner's Kutup.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct BookingRequestView {
    pub id: Uuid,
    pub page_id: Uuid,
    /// The slot, Unix seconds (the sealed request is bound to `start`).
    pub start: i64,
    pub end: i64,
    /// Sealed to the owner's account key (base64).
    pub sealed: String,
    #[serde(with = "time::serde::rfc3339")]
    #[schema(value_type = String, format = DateTime)]
    pub created_at: OffsetDateTime,
}

/// `GET /api/v1/calendar/booking-requests` — the open requests on all of
/// the account's pages, oldest first, for its Calendar to complete.
#[utoipa::path(
    get,
    path = "/api/v1/calendar/booking-requests",
    tag = "calendar",
    security(("BearerAuth" = [])),
    responses((status = 200, body = Vec<BookingRequestView>))
)]
pub async fn list_requests(
    State(state): State<AppState>,
    user: AuthAccount,
) -> AppResult<Json<Vec<BookingRequestView>>> {
    let owner = trusted_uuid(&user.account_id)?;
    let rows: Vec<(
        Uuid,
        Uuid,
        OffsetDateTime,
        OffsetDateTime,
        Vec<u8>,
        OffsetDateTime,
    )> = sqlx::query_as(
        "SELECT id, page_id, slot_start, slot_end, sealed, created_at
               FROM calendar_booking_requests WHERE account_id = $1
              ORDER BY created_at, id LIMIT 500",
    )
    .bind(owner)
    .fetch_all(&state.pool)
    .await?;
    Ok(Json(
        rows.into_iter()
            .map(
                |(id, page_id, start, end, sealed, created_at)| BookingRequestView {
                    id,
                    page_id,
                    start: start.unix_timestamp(),
                    end: end.unix_timestamp(),
                    sealed: STANDARD.encode(sealed),
                    created_at,
                },
            )
            .collect(),
    ))
}

/// `DELETE /api/v1/calendar/booking-requests/{id}` — the owner's Kutup made
/// the event (which now holds the time) or declined the request.
#[utoipa::path(
    delete,
    path = "/api/v1/calendar/booking-requests/{id}",
    tag = "calendar",
    security(("BearerAuth" = [])),
    params(("id" = Uuid, Path)),
    responses((status = 204), (status = 404))
)]
pub async fn delete_request(
    State(state): State<AppState>,
    user: AuthAccount,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let owner = trusted_uuid(&user.account_id)?;
    let deleted =
        sqlx::query("DELETE FROM calendar_booking_requests WHERE id = $1 AND account_id = $2")
            .bind(id)
            .bind(owner)
            .execute(&state.pool)
            .await?;
    if deleted.rows_affected() == 0 {
        return Err(AppError::not_found("no such booking request"));
    }
    Ok(StatusCode::NO_CONTENT)
}

/// A page as its public endpoints see it, after the proof.
struct PublicPage {
    id: Uuid,
    owner: Uuid,
    calendar: Uuid,
    content: Vec<u8>,
    rules: BookingRulesV1,
    conflicts: Vec<Uuid>,
    paused: bool,
}

/// The page, if the caller is within its rate and shows the page's proof.
/// A missing or wrong proof is the same `404` as no page at all.
async fn public_page(
    state: &AppState,
    addr: SocketAddr,
    headers: &HeaderMap,
    signed_in: bool,
    id: Uuid,
) -> AppResult<PublicPage> {
    let address =
        crate::middleware::client_key(crate::middleware::client_ip_from_headers(headers), addr);
    if !FETCHES.allow(&address) {
        return Err(AppError::too_many_requests("too many requests")
            .with_details(serde_json::json!({ "code": "rateLimited" })));
    }
    let proof = headers
        .get(PROOF_HEADER)
        .and_then(|value| value.to_str().ok())
        .and_then(access_proof)
        .ok_or_else(not_found)?;
    type Row = (
        Uuid,
        Uuid,
        Vec<u8>,
        Vec<u8>,
        serde_json::Value,
        Vec<Uuid>,
        bool,
    );
    let row: Option<Row> = sqlx::query_as(
        "SELECT account_id, calendar_id, access_proof_hash, content, rules,
                conflict_calendar_ids, paused
           FROM calendar_booking_pages WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(&state.pool)
    .await?;
    let Some((owner, calendar, hash, content, rules, conflicts, paused)) = row else {
        return Err(not_found());
    };
    if !kutup_crypto::primitives::ct_eq(&hash, &proof_digest(&proof)) {
        return Err(not_found());
    }
    crate::public_sharing::ensure_calendar_link_up(
        &state.pool,
        owner,
        crate::public_sharing::CalendarPublication::BookingPage(id),
        signed_in,
    )
    .await?;
    let rules = serde_json::to_vec(&rules)
        .ok()
        .and_then(|bytes| BookingRulesV1::decode(&bytes).ok())
        .ok_or_else(|| AppError::internal("a booking page's rules do not read"))?;
    Ok(PublicPage {
        id,
        owner,
        calendar,
        content,
        rules,
        conflicts,
        paused,
    })
}

/// The spans that take a page's slots away in `[from, to)`: busy times of
/// the page's calendar and its conflict calendars (those still the owner's)
/// and the slots held on any of the owner's pages.
async fn taken<'e, E: sqlx::PgExecutor<'e>>(
    state: &AppState,
    executor: E,
    page: &PublicPage,
    from: i64,
    to: i64,
) -> AppResult<Vec<(i64, i64)>> {
    let mut calendars = page.conflicts.clone();
    calendars.push(page.calendar);
    let calendars: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM calendars WHERE id = ANY($1) AND owner_account_id = $2")
            .bind(&calendars)
            .bind(page.owner)
            .fetch_all(&state.pool)
            .await?;
    let mut spans = Vec::new();
    for block in
        crate::calendar_busy::blocks(&state.pool, &calendars, instant(from)?, instant(to)?).await?
    {
        let (start, end) = (
            block.start_utc.unix_timestamp(),
            block.end_utc.unix_timestamp(),
        );
        spans.push(if block.full_day {
            page.rules
                .local_days(start, end)
                .map_err(|e| AppError::internal(e.to_string()))?
        } else {
            (start, end)
        });
    }
    let held: Vec<(OffsetDateTime, OffsetDateTime)> = sqlx::query_as(
        "SELECT slot_start, slot_end FROM calendar_booking_requests
          WHERE account_id = $1 AND slot_end > $2 AND slot_start < $3",
    )
    .bind(page.owner)
    .bind(instant(from)?)
    .bind(instant(to)?)
    .fetch_all(executor)
    .await?;
    spans.extend(
        held.into_iter()
            .map(|(s, e)| (s.unix_timestamp(), e.unix_timestamp())),
    );
    Ok(spans)
}

/// What a page's visitor opens.
#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct PublicBookingPage {
    /// Sealed under the link's secret (base64).
    pub content: String,
    pub slot_minutes: u16,
    /// The page's zone (its weekly ranges'); slots are shown in the
    /// visitor's own.
    pub time_zone: String,
    pub horizon_days: u16,
    pub paused: bool,
}

/// `GET /api/v1/calendar/booking/{id}` — a page as its visitors open it,
/// with its access proof (`X-Kutup-Booking-Proof`); without one, or with a
/// wrong one, `404`.
#[utoipa::path(
    get,
    path = "/api/v1/calendar/booking/{id}",
    tag = "calendar",
    params(("id" = Uuid, Path)),
    responses((status = 200, body = PublicBookingPage), (status = 404), (status = 410), (status = 429))
)]
pub async fn public_page_view(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    viewer: Option<AuthAccount>,
    Path(id): Path<Uuid>,
) -> AppResult<Response> {
    let page = public_page(&state, addr, &headers, viewer.is_some(), id).await?;
    Ok(no_store(
        Json(PublicBookingPage {
            content: STANDARD.encode(&page.content),
            slot_minutes: page.rules.slot_minutes,
            time_zone: page.rules.time_zone.clone(),
            horizon_days: page.rules.horizon_days,
            paused: page.paused,
        })
        .into_response(),
    ))
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct SlotWindow {
    /// Unix seconds.
    pub from: i64,
    pub to: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct Slot {
    pub start: i64,
    pub end: i64,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct FreeSlots {
    pub slots: Vec<Slot>,
}

/// `GET /api/v1/calendar/booking/{id}/slots?from&to` — the page's free
/// slots in a window of up to 42 days: offered, minus busy and held times.
/// Nothing else of the owner's events leaves. A paused page has none.
#[utoipa::path(
    get,
    path = "/api/v1/calendar/booking/{id}/slots",
    tag = "calendar",
    params(("id" = Uuid, Path), SlotWindow),
    responses((status = 200, body = FreeSlots), (status = 400), (status = 404), (status = 429))
)]
pub async fn public_slots(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    viewer: Option<AuthAccount>,
    Path(id): Path<Uuid>,
    Query(window): Query<SlotWindow>,
) -> AppResult<Response> {
    let page = public_page(&state, addr, &headers, viewer.is_some(), id).await?;
    if page.paused {
        return Ok(no_store(
            Json(FreeSlots { slots: Vec::new() }).into_response(),
        ));
    }
    let offered = page
        .rules
        .offered(window.from, window.to, now())
        .map_err(|e| AppError::bad_request(e.to_string()))?;
    let slots = match (offered.first(), offered.last()) {
        (Some(first), Some(last)) => {
            let taken = taken(&state, &state.pool, &page, first.0, last.1).await?;
            free(&offered, &taken)
        }
        _ => Vec::new(),
    };
    Ok(no_store(
        Json(FreeSlots {
            slots: slots
                .into_iter()
                .map(|(start, end)| Slot { start, end })
                .collect(),
        })
        .into_response(),
    ))
}

/// `POST /api/v1/calendar/booking/{id}/requests` body.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewBookingRequest {
    /// The slot's start, Unix seconds.
    pub start: i64,
    /// Sealed to the owner's account key, bound to the page and `start`.
    pub sealed: String,
}

/// `POST /api/v1/calendar/booking/{id}/requests` — a visitor asks for a
/// slot. Checked and held under the owner's lock: two visitors after one
/// slot get one `201` and one `409 slotTaken`.
#[utoipa::path(
    post,
    path = "/api/v1/calendar/booking/{id}/requests",
    tag = "calendar",
    params(("id" = Uuid, Path)),
    request_body = NewBookingRequest,
    responses(
        (status = 201, description = "Held for the owner"),
        (status = 400, description = "Not a slot the page offers (code slotNotOffered)"),
        (status = 404),
        (status = 409, description = "Taken (code slotTaken) or the page is paused (code bookingPaused)"),
        (status = 429, description = "Too many (codes rateLimited, bookingDayLimit, openBookingsLimit)"),
    )
)]
pub async fn public_request(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    viewer: Option<AuthAccount>,
    Path(id): Path<Uuid>,
    Json(req): Json<NewBookingRequest>,
) -> AppResult<StatusCode> {
    let page = public_page(&state, addr, &headers, viewer.is_some(), id).await?;
    let address =
        crate::middleware::client_key(crate::middleware::client_ip_from_headers(&headers), addr);
    if !REQUESTS.allow(&address) {
        return Err(AppError::too_many_requests("too many bookings asked for")
            .with_details(serde_json::json!({ "code": "rateLimited" })));
    }
    if page.paused {
        return Err(coded(
            AppError::conflict("this booking page is paused"),
            "bookingPaused",
        ));
    }
    let sealed = sealed(&req.sealed, "the request")?;
    let end = page
        .rules
        .offers(req.start, now())
        .map_err(|e| AppError::bad_request(e.to_string()))?
        .ok_or_else(|| {
            coded(
                AppError::bad_request("the page does not offer this slot"),
                "slotNotOffered",
            )
        })?;
    let per_day = CALENDAR_BOOKING_REQUESTS_PER_DAY
        .load_for(&state.pool, page.owner)
        .await?;
    let open = CALENDAR_BOOKING_OPEN_REQUESTS
        .load_for(&state.pool, page.owner)
        .await?;
    let mut tx = state.pool.begin().await?;
    sqlx::query(
        "SELECT pg_advisory_xact_lock(hashtextextended('calendar_booking:' || $1::text, 0))",
    )
    .bind(page.owner)
    .execute(&mut *tx)
    .await?;
    let (today, waiting): (i64, i64) = sqlx::query_as(
        "SELECT count(*) FILTER (WHERE page_id = $2 AND created_at > now() - interval '1 day'),
                count(*)
           FROM calendar_booking_requests WHERE account_id = $1",
    )
    .bind(page.owner)
    .bind(page.id)
    .fetch_one(&mut *tx)
    .await?;
    if today >= per_day {
        return Err(
            AppError::too_many_requests("this page took enough bookings today")
                .with_details(serde_json::json!({ "code": "bookingDayLimit" })),
        );
    }
    if waiting >= open {
        return Err(AppError::too_many_requests("too many bookings are waiting")
            .with_details(serde_json::json!({ "code": "openBookingsLimit" })));
    }
    let taken = taken(&state, &mut *tx, &page, req.start, end).await?;
    if free(&[(req.start, end)], &taken).is_empty() {
        return Err(coded(AppError::conflict("this slot is taken"), "slotTaken"));
    }
    let inserted = sqlx::query(
        "INSERT INTO calendar_booking_requests (page_id, account_id, slot_start, slot_end, sealed)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (page_id, slot_start) DO NOTHING",
    )
    .bind(page.id)
    .bind(page.owner)
    .bind(instant(req.start)?)
    .bind(instant(end)?)
    .bind(&sealed)
    .execute(&mut *tx)
    .await?;
    if inserted.rows_affected() == 0 {
        return Err(coded(AppError::conflict("this slot is taken"), "slotTaken"));
    }
    tx.commit().await?;
    Ok(StatusCode::CREATED)
}
