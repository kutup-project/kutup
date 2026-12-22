//! Mail aliases ("hide my email"; docs/plans/mail-aliases.md): addresses on
//! the alias domain (`MAIL_ALIAS_DOMAIN`) whose mail reaches their owner's
//! mailbox, and which tell nobody else whose they are.
//!
//! An alias is an address row in the state `alias`, so a query for an
//! account's own addresses never meets one. What it is for (name, site,
//! note) is an account record only the owner's devices read. Its keys are
//! its own: an OpenPGP key sealed under the master key like an address
//! key's, and a key-list signer drawn for it alone, so [`lookup`] answers
//! with a chain that names no account, as a shared mailbox's does.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::Json;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use kutup_crypto::account_record::{self, AccountRecordPurpose};
use kutup_crypto::mail_group::verify_group_key_chain;
use kutup_crypto::mail_key::{self, FLAG_NOT_OBSOLETE};
use kutup_crypto::primitives::{self, Suite};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use tokio::sync::Mutex;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::audit_log::{self, Actor, AdminAction};
use crate::error::{AppError, AppResult};
use crate::handlers::calendar::coded;
use crate::handlers::mail_keys::{MailKeyLookup, PublicMailKey, SignedKeyList};
use crate::handlers::trusted_uuid;
use crate::mail::domains::records::{self, Lookup, Resolver};
use crate::middleware::{AdminAccount, AuthAccount};
use crate::site_settings::{MAIL_ALIASES_PER_ACCOUNT, MAIL_ALIAS_CONTACTS};
use crate::AppState;

/// Aliases made per account (`mail.rate.aliases`).
static MADE: LazyLock<crate::ratelimit::RateLimiter> = LazyLock::new(|| {
    crate::ratelimit::RateLimiter::registered(crate::ratelimit::Limit::MailAliases)
});

/// The longest prefix a person picks.
pub const MAX_PREFIX_LEN: usize = 30;
const SUFFIX_LEN: usize = 5;
/// Letters and digits hard to misread for one another.
const SUFFIX_ALPHABET: &[u8; 31] = b"abcdefghjkmnpqrstuvwxyz23456789";
/// How many suffixes are offered at once, and for how long each is good.
const SUFFIXES_OFFERED: usize = 3;
const SUFFIX_SECONDS: i64 = 60 * 60;

fn random_text(alphabet: &[u8], length: usize) -> String {
    (0..length)
        .map(|_| alphabet[primitives::random_below(alphabet.len() as u64) as usize] as char)
        .collect()
}

/// A prefix that can be said aloud, for who doesn't pick one.
fn random_prefix() -> String {
    (0..4)
        .map(|_| random_text(b"bdfgklmnprstvz", 1) + &random_text(b"aeiou", 1))
        .collect()
}

/// A prefix as typed: letters, digits, `-` and `_`, starting and ending with
/// a letter or digit. No dot: the last one starts the suffix.
fn checked_prefix(prefix: &str) -> Option<String> {
    let prefix = prefix.trim().to_ascii_lowercase();
    let word = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    let bytes = prefix.as_bytes();
    let good = (1..=MAX_PREFIX_LEN).contains(&bytes.len())
        && word(bytes[0])
        && word(bytes[bytes.len() - 1])
        && bytes.iter().all(|&b| word(b) || b == b'-' || b == b'_');
    good.then_some(prefix)
}

fn suffix_tag(secret: &str, account: Uuid, suffix: &str, expires: i64) -> primitives::Tag {
    let key = primitives::subkey(
        Suite::V1,
        secret.as_bytes(),
        kutup_crypto::labels::MAIL_ALIAS_SUFFIX_V1,
    );
    primitives::mac(
        Suite::V1,
        key.as_ref(),
        &[
            account.as_bytes(),
            &expires.to_be_bytes(),
            suffix.as_bytes(),
        ],
    )
}

/// `suffix.expires.tag`: a suffix this server offered `account`, so nobody
/// asks for one they made up (or saw in someone else's alias).
fn sign_suffix(secret: &str, account: Uuid, suffix: &str, expires: i64) -> String {
    let tag = suffix_tag(secret, account, suffix, expires);
    format!(
        "{suffix}.{expires}.{}",
        URL_SAFE_NO_PAD.encode(tag.as_bytes())
    )
}

fn open_suffix(secret: &str, account: Uuid, signed: &str, now: i64) -> Option<String> {
    let mut parts = signed.splitn(3, '.');
    let (suffix, expires, tag) = (parts.next()?, parts.next()?, parts.next()?);
    let expires: i64 = expires.parse().ok()?;
    let tag = URL_SAFE_NO_PAD.decode(tag).ok()?;
    let expected = suffix_tag(secret, account, suffix, expires);
    (primitives::ct_eq(expected.as_bytes(), &tag) && now < expires).then(|| suffix.to_owned())
}

/// The alias domain, or a refusal while the server has none.
fn domain(state: &AppState) -> AppResult<&str> {
    state.config.mail_alias_domain.as_deref().ok_or_else(|| {
        coded(
            AppError::not_found("this server has no aliases"),
            "aliasesOff",
        )
    })
}

/// The alias domain's DNS records that are missing or wrong: aliases last,
/// so none is made before mail reaches them and theirs is believed. DKIM is
/// not among them (Stalwart names its selectors):
/// `scripts/check-mail-ready.sh` checks it.
async fn dns_problems(
    resolver: &dyn Resolver,
    domain: &str,
    mx_host: &str,
    backup_mx: Option<&str>,
) -> Vec<&'static str> {
    let mut problems = Vec::new();
    let mx = resolver.mx(domain).await;
    if !matches!(
        records::mx_state(&mx, mx_host, backup_mx),
        Some(records::mx::GOOD | records::mx::BACKUP)
    ) {
        problems.push("MX");
    }
    let spf = match resolver.txt(domain).await {
        Lookup::Found(txt) => txt
            .iter()
            .filter(|record| {
                let record = record.trim().to_ascii_lowercase();
                record == "v=spf1" || record.starts_with("v=spf1 ")
            })
            .count(),
        _ => 0,
    };
    if spf != 1 {
        problems.push("SPF");
    }
    if !matches!(
        records::dmarc_state(&resolver.txt(&format!("_dmarc.{domain}")).await),
        Some(records::dmarc::GOOD | records::dmarc::RELAXED)
    ) {
        problems.push("DMARC");
    }
    problems
}

/// Whether new aliases may be offered on `domain`: its DNS was right once
/// since the server started (one that goes wrong later stops nobody, and
/// aliases already made never depend on it). Asked again at most once a
/// minute. A server without a mail host sends and receives nothing: there
/// is no DNS to check.
async fn dns_ready(state: &AppState, domain: &str) -> AppResult<bool> {
    static GOOD: AtomicBool = AtomicBool::new(false);
    static ASKED: Mutex<Option<Instant>> = Mutex::const_new(None);
    if state.config.mail_hostname.is_empty() || GOOD.load(Ordering::Relaxed) {
        return Ok(true);
    }
    // One asks; the others wait for its answer.
    let mut asked = ASKED.lock().await;
    if GOOD.load(Ordering::Relaxed) {
        return Ok(true);
    }
    if asked.is_some_and(|at| at.elapsed() < Duration::from_secs(60)) {
        return Ok(false);
    }
    let problems = dns_problems(
        crate::handlers::mail_domains::resolver(state)?,
        domain,
        &state.config.mail_hostname,
        state.config.mail_backup_mx.as_deref(),
    )
    .await;
    *asked = Some(Instant::now());
    if problems.is_empty() {
        GOOD.store(true, Ordering::Relaxed);
        return Ok(true);
    }
    tracing::warn!(
        domain,
        records = problems.join(", "),
        "no aliases are offered: the alias domain's DNS records are missing or wrong"
    );
    Ok(false)
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AliasSuffix {
    /// What follows the prefix: `.k7f2q@<alias domain>`.
    pub text: String,
    /// Handed back when the alias is made; good for an hour.
    pub signed: String,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AliasOptions {
    pub domain: String,
    pub suffixes: Vec<AliasSuffix>,
    /// A prefix for who doesn't pick one.
    pub random_prefix: String,
    pub used: i64,
    pub limit: i64,
}

async fn used(conn: impl sqlx::PgExecutor<'_>, owner: Uuid) -> sqlx::Result<i64> {
    sqlx::query_scalar(
        "SELECT count(*) FROM mail_aliases WHERE account_id = $1 AND deleted_at IS NULL",
    )
    .bind(owner)
    .fetch_one(conn)
    .await
}

/// `GET /api/v1/mail/aliases/options` — suffixes to choose from, and how
/// many aliases the account may still make.
#[utoipa::path(
    get,
    path = "/api/v1/mail/aliases/options",
    tag = "mail",
    security(("BearerAuth" = [])),
    responses((status = 200, body = AliasOptions), (status = 404, description = "No aliases here (code aliasesOff)"))
)]
pub async fn options(
    State(state): State<AppState>,
    user: AuthAccount,
) -> AppResult<Json<AliasOptions>> {
    let owner = trusted_uuid(&user.account_id)?;
    let domain = domain(&state)?;
    if !dns_ready(&state, domain).await? {
        return Err(coded(
            AppError::not_found("aliases are not set up on this server yet"),
            "aliasesOff",
        ));
    }
    let expires = OffsetDateTime::now_utc().unix_timestamp() + SUFFIX_SECONDS;
    let suffixes = (0..SUFFIXES_OFFERED)
        .map(|_| {
            let suffix = random_text(SUFFIX_ALPHABET, SUFFIX_LEN);
            AliasSuffix {
                text: format!(".{suffix}@{domain}"),
                signed: sign_suffix(&state.config.jwt_secret, owner, &suffix, expires),
            }
        })
        .collect();
    Ok(Json(AliasOptions {
        domain: domain.to_owned(),
        suffixes,
        random_prefix: random_prefix(),
        used: used(&state.pool, owner).await?,
        limit: MAIL_ALIASES_PER_ACCOUNT
            .load_for(&state.pool, owner)
            .await?,
    }))
}

/// `POST /api/v1/mail/aliases` body.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewAlias {
    pub prefix: String,
    /// One of the offered suffixes, as signed.
    pub signed_suffix: String,
    /// Binary OpenPGP public key for the alias's address, base64.
    pub public_key: String,
    /// Its secret key under the master key (purpose `MailAddressPrivateKey`).
    pub private_key_envelope: String,
    /// The alias's own key-list signer (Ed25519, base64); never the
    /// account's authority key.
    pub signer_public_key: String,
    /// The first key list, signed by it.
    pub key_list: SignedKeyList,
}

#[derive(Debug, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AliasView {
    pub id: Uuid,
    pub address: String,
    pub enabled: bool,
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(value_type = Option<String>, format = DateTime)]
    pub trashed_at: Option<OffsetDateTime>,
    /// Stopped by an administrator: it can't be turned on.
    pub stopped: bool,
    /// Deleted for good (listed with `deleted=true` only).
    pub deleted: bool,
    pub received: i64,
    pub sent: i64,
    pub blocked: i64,
    #[serde(with = "time::serde::rfc3339::option")]
    #[schema(value_type = Option<String>, format = DateTime)]
    pub last_used_at: Option<OffsetDateTime>,
    #[serde(with = "time::serde::rfc3339")]
    #[schema(value_type = String, format = DateTime)]
    pub created_at: OffsetDateTime,
    /// The first signer of its key lists (base64).
    pub signer_public_key: String,
    /// Its keys, the primary first, with their sealed secrets.
    pub keys: Vec<AliasKey>,
    /// Its signed key lists, oldest first: the owner's devices check its
    /// keys against them, by the signer their own record names.
    pub key_lists: Vec<SignedKeyList>,
}

#[derive(Debug, Clone, Serialize, ToSchema)]
#[serde(rename_all = "camelCase")]
pub struct AliasKey {
    pub fingerprint: String,
    pub public_key: String,
    pub private_key_envelope: String,
    pub primary: bool,
}

/// The account's aliases: `only` one, or all, the deleted ones too when
/// `deleted`.
async fn views(
    state: &AppState,
    owner: Uuid,
    only: Option<Uuid>,
    deleted: bool,
) -> AppResult<Vec<AliasView>> {
    #[derive(sqlx::FromRow)]
    struct Row {
        address_id: Uuid,
        address: String,
        enabled: bool,
        trashed_at: Option<OffsetDateTime>,
        stopped: bool,
        deleted: bool,
        received: i64,
        sent: i64,
        blocked: i64,
        last_used_at: Option<OffsetDateTime>,
        created_at: OffsetDateTime,
        signer_public_key: Vec<u8>,
    }
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT l.address_id, a.address, l.enabled, l.trashed_at, l.stopped_at IS NOT NULL AS stopped,
                l.deleted_at IS NOT NULL AS deleted,
                l.received, l.sent, l.blocked, l.last_used_at, l.created_at, l.signer_public_key
           FROM mail_aliases l JOIN mail_addresses a ON a.id = l.address_id
          WHERE l.account_id = $1
            AND (($2::uuid IS NULL AND ($3 OR l.deleted_at IS NULL)) OR l.address_id = $2)
          ORDER BY l.created_at DESC, l.address_id",
    )
    .bind(owner)
    .bind(only)
    .bind(deleted)
    .fetch_all(&state.pool)
    .await?;
    let ids: Vec<Uuid> = rows.iter().map(|row| row.address_id).collect();
    #[allow(clippy::type_complexity)]
    let keys: Vec<(Uuid, String, Vec<u8>, Vec<u8>, bool)> = sqlx::query_as(
        "SELECT address_id, fingerprint, public_key, private_key_envelope, is_primary
           FROM mail_address_keys WHERE address_id = ANY($1)
          ORDER BY is_primary DESC, created_at DESC",
    )
    .bind(&ids)
    .fetch_all(&state.pool)
    .await?;
    let lists: Vec<(Uuid, Vec<u8>, Vec<u8>)> = sqlx::query_as(
        "SELECT address_id, data, signature FROM mail_key_lists
          WHERE address_id = ANY($1) ORDER BY sequence",
    )
    .bind(&ids)
    .fetch_all(&state.pool)
    .await?;
    Ok(rows
        .into_iter()
        .map(|row| AliasView {
            key_lists: lists
                .iter()
                .filter(|list| list.0 == row.address_id)
                .map(|(_, data, signature)| SignedKeyList {
                    data: STANDARD.encode(data),
                    signature: STANDARD.encode(signature),
                })
                .collect(),
            keys: keys
                .iter()
                .filter(|key| key.0 == row.address_id)
                .map(|(_, fingerprint, public, envelope, primary)| AliasKey {
                    fingerprint: fingerprint.clone(),
                    public_key: STANDARD.encode(public),
                    private_key_envelope: STANDARD.encode(envelope),
                    primary: *primary,
                })
                .collect(),
            id: row.address_id,
            address: row.address,
            enabled: row.enabled,
            trashed_at: row.trashed_at,
            stopped: row.stopped,
            deleted: row.deleted,
            received: row.received,
            sent: row.sent,
            blocked: row.blocked,
            last_used_at: row.last_used_at,
            created_at: row.created_at,
            signer_public_key: STANDARD.encode(row.signer_public_key),
        })
        .collect())
}

async fn view(state: &AppState, owner: Uuid, id: Uuid) -> AppResult<AliasView> {
    views(state, owner, Some(id), true)
        .await?
        .pop()
        .ok_or_else(|| AppError::not_found("no such alias of yours"))
}

#[derive(Debug, Deserialize, utoipa::IntoParams)]
pub struct ListAliases {
    /// Those deleted for good too: their keys still open the mail they
    /// received.
    #[serde(default)]
    pub deleted: bool,
}

/// `GET /api/v1/mail/aliases` — the account's aliases, newest first, those
/// in the trash included.
#[utoipa::path(
    get,
    path = "/api/v1/mail/aliases",
    tag = "mail",
    security(("BearerAuth" = [])),
    params(ListAliases),
    responses((status = 200, body = Vec<AliasView>))
)]
pub async fn list(
    State(state): State<AppState>,
    user: AuthAccount,
    Query(query): Query<ListAliases>,
) -> AppResult<Json<Vec<AliasView>>> {
    let owner = trusted_uuid(&user.account_id)?;
    Ok(Json(views(&state, owner, None, query.deleted).await?))
}

fn b64(value: &str, field: &str) -> AppResult<Vec<u8>> {
    STANDARD
        .decode(value)
        .map_err(|_| AppError::bad_request(format!("{field} must be base64")))
}

/// `POST /api/v1/mail/aliases` — makes an alias with its first key.
#[utoipa::path(
    post,
    path = "/api/v1/mail/aliases",
    tag = "mail",
    security(("BearerAuth" = [])),
    request_body = NewAlias,
    responses(
        (status = 201, body = AliasView),
        (status = 400, description = "Bad prefix (aliasPrefix), a suffix not offered or expired (aliasSuffix), or bad keys"),
        (status = 403, description = "An administrator stopped the account's aliases (aliasStopped)"),
        (status = 409, description = "The address was ever used (aliasTaken)"),
        (status = 422, description = "The account has all its aliases (aliasLimit)"),
        (status = 429, description = "Too many made in an hour (rateLimited)"),
    )
)]
pub async fn create(
    State(state): State<AppState>,
    user: AuthAccount,
    Json(req): Json<NewAlias>,
) -> AppResult<(StatusCode, Json<AliasView>)> {
    let owner = trusted_uuid(&user.account_id)?;
    let domain = domain(&state)?;
    let prefix = checked_prefix(&req.prefix).ok_or_else(|| {
        coded(
            AppError::bad_request("a prefix is 1 to 30 letters, digits, - or _"),
            "aliasPrefix",
        )
    })?;
    let suffix = open_suffix(
        &state.config.jwt_secret,
        owner,
        &req.signed_suffix,
        OffsetDateTime::now_utc().unix_timestamp(),
    )
    .ok_or_else(|| {
        coded(
            AppError::bad_request("this suffix was not offered, or no longer is"),
            "aliasSuffix",
        )
    })?;
    let address = format!("{prefix}.{suffix}@{domain}");

    let public_key = b64(&req.public_key, "publicKey")?;
    let info = mail_key::inspect_address_public_key(&public_key, &address)
        .map_err(|error| AppError::bad_request(error.to_string()))?;
    let envelope = account_record::decode_record_b64(
        &req.private_key_envelope,
        AccountRecordPurpose::MailAddressPrivateKey,
    )
    .map_err(|_| AppError::bad_request("privateKeyEnvelope is not an account envelope"))?;
    let (binding, authority): (String, Option<Vec<u8>>) = sqlx::query_as(
        "SELECT COALESCE(key_binding::text, ''), account_authority_public_key
           FROM accounts WHERE id = $1",
    )
    .bind(owner)
    .fetch_one(&state.pool)
    .await?;
    account_record::validate_for(
        &envelope,
        AccountRecordPurpose::MailAddressPrivateKey,
        &binding,
        &[],
    )
    .map_err(|_| AppError::bad_request("privateKeyEnvelope is not this account's mail key"))?;
    let signer: [u8; 32] = b64(&req.signer_public_key, "signerPublicKey")?
        .try_into()
        .map_err(|_| AppError::bad_request("signerPublicKey is 32 bytes"))?;
    // It would name the owner to everyone who looks the alias up.
    if authority.as_deref() == Some(&signer[..]) {
        return Err(AppError::bad_request(
            "an alias is not signed by the account's authority key",
        ));
    }
    let id = Uuid::new_v4();
    let data = b64(&req.key_list.data, "keyList.data")?;
    let signature = b64(&req.key_list.signature, "keyList.signature")?;
    let chain = verify_group_key_chain(&id.to_string(), &signer, &[(&data, &signature)], &[])
        .map_err(|error| AppError::bad_request(format!("keyList: {error}")))?;
    let flags = match chain.newest.keys.as_slice() {
        [only]
            if chain.newest.address == address
                && only.primary
                && only.flags & FLAG_NOT_OBSOLETE != 0
                && only.fingerprint == info.fingerprint
                && only.sha256_fingerprint == info.sha256_fingerprint =>
        {
            only.flags
        }
        _ => {
            return Err(AppError::bad_request(
                "keyList must list the alias's one key, as its primary",
            ))
        }
    };

    let most = MAIL_ALIASES_PER_ACCOUNT
        .load_for(&state.pool, owner)
        .await?;
    let mut tx = state.pool.begin().await?;
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('mail_aliases:' || $1::text, 0))")
        .bind(owner)
        .execute(&mut *tx)
        .await?;
    let stopped: bool =
        sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM mail_alias_stops WHERE account_id = $1)")
            .bind(owner)
            .fetch_one(&mut *tx)
            .await?;
    if stopped {
        return Err(coded(
            AppError::forbidden("an administrator stopped this account's aliases"),
            "aliasStopped",
        ));
    }
    if used(&mut *tx, owner).await? >= most {
        return Err(AppError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "the account has all its aliases",
        )
        .with_details(serde_json::json!({ "code": "aliasLimit", "max": most })));
    }
    if !MADE.allow(&user.account_id) {
        return Err(AppError::too_many_requests("too many aliases made")
            .with_details(serde_json::json!({ "code": "rateLimited" })));
    }
    let taken = || {
        coded(
            AppError::conflict("this alias was already used"),
            "aliasTaken",
        )
    };
    // Never an address some deleted account had.
    let inserted = sqlx::query(
        "INSERT INTO mail_addresses (id, account_id, address, state)
         SELECT $1, $2, $3, 'alias'
          WHERE NOT EXISTS (
                SELECT 1 FROM mail_alias_tombstones
                 WHERE address_hash = sha256(convert_to(
                       kutup_fold(split_part($3, '@', 1)) || '@' || split_part($3, '@', 2), 'UTF8')))
         ON CONFLICT (folded) WHERE state <> 'freed' DO NOTHING",
    )
    .bind(id)
    .bind(owner)
    .bind(&address)
    .execute(&mut *tx)
    .await?;
    if inserted.rows_affected() == 0 {
        return Err(taken());
    }
    sqlx::query(
        "INSERT INTO mail_aliases (address_id, account_id, signer_public_key) VALUES ($1, $2, $3)",
    )
    .bind(id)
    .bind(owner)
    .bind(signer.as_slice())
    .execute(&mut *tx)
    .await?;
    let keyed = sqlx::query(
        "INSERT INTO mail_address_keys
           (address_id, fingerprint, sha256_fingerprint, public_key, private_key_envelope, is_primary, flags)
         VALUES ($1, $2, $3, $4, $5, true, $6)
         ON CONFLICT (fingerprint) DO NOTHING",
    )
    .bind(id)
    .bind(hex::encode(info.fingerprint))
    .bind(hex::encode(info.sha256_fingerprint))
    .bind(&public_key)
    .bind(&envelope)
    .bind(flags as i32)
    .execute(&mut *tx)
    .await?;
    if keyed.rows_affected() == 0 {
        return Err(AppError::conflict("this key is already in use"));
    }
    sqlx::query(
        "INSERT INTO mail_key_lists (address_id, sequence, data, signature) VALUES ($1, 1, $2, $3)",
    )
    .bind(id)
    .bind(&data)
    .bind(&signature)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok((StatusCode::CREATED, Json(view(&state, owner, id).await?)))
}

/// `PATCH /api/v1/mail/aliases/{id}` body: what changes.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ChangeAlias {
    /// Off refuses mail to it and from it.
    pub enabled: Option<bool>,
    /// Into the trash, or back out of it.
    pub trashed: Option<bool>,
}

/// `PATCH /api/v1/mail/aliases/{id}` — turns an alias on or off, or moves
/// it to the trash and back.
#[utoipa::path(
    patch,
    path = "/api/v1/mail/aliases/{id}",
    tag = "mail",
    security(("BearerAuth" = [])),
    params(("id" = Uuid, Path)),
    request_body = ChangeAlias,
    responses(
        (status = 200, body = AliasView),
        (status = 403, description = "An administrator stopped it (aliasStopped)"),
        (status = 404),
    )
)]
pub async fn change(
    State(state): State<AppState>,
    user: AuthAccount,
    Path(id): Path<Uuid>,
    Json(req): Json<ChangeAlias>,
) -> AppResult<Json<AliasView>> {
    let owner = trusted_uuid(&user.account_id)?;
    let changed = sqlx::query(
        "UPDATE mail_aliases SET
            enabled = COALESCE($3, enabled),
            trashed_at = CASE WHEN $4 IS NULL THEN trashed_at
                              WHEN $4 THEN COALESCE(trashed_at, now()) END
          WHERE address_id = $1 AND account_id = $2 AND deleted_at IS NULL
            AND NOT (stopped_at IS NOT NULL AND COALESCE($3, false))",
    )
    .bind(id)
    .bind(owner)
    .bind(req.enabled)
    .bind(req.trashed)
    .execute(&state.pool)
    .await?;
    let alias = view(&state, owner, id).await?;
    if changed.rows_affected() == 0 {
        return Err(if alias.stopped {
            coded(
                AppError::forbidden("an administrator stopped this alias"),
                "aliasStopped",
            )
        } else {
            AppError::not_found("no such alias of yours")
        });
    }
    Ok(Json(alias))
}

/// `DELETE /api/v1/mail/aliases/{id}` — deletes an alias in the trash for
/// good. Its address is never given to anyone again; its key stays with the
/// owner, so the mail it received still opens.
#[utoipa::path(
    delete,
    path = "/api/v1/mail/aliases/{id}",
    tag = "mail",
    security(("BearerAuth" = [])),
    params(("id" = Uuid, Path)),
    responses((status = 204), (status = 404), (status = 409, description = "Not in the trash (aliasNotTrashed)"))
)]
pub async fn delete(
    State(state): State<AppState>,
    user: AuthAccount,
    Path(id): Path<Uuid>,
) -> AppResult<StatusCode> {
    let owner = trusted_uuid(&user.account_id)?;
    let deleted = sqlx::query(
        "UPDATE mail_aliases SET enabled = false, deleted_at = now()
          WHERE address_id = $1 AND account_id = $2 AND deleted_at IS NULL
            AND trashed_at IS NOT NULL",
    )
    .bind(id)
    .bind(owner)
    .execute(&state.pool)
    .await?;
    if deleted.rows_affected() == 0 {
        let live: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM mail_aliases
                             WHERE address_id = $1 AND account_id = $2 AND deleted_at IS NULL)",
        )
        .bind(id)
        .bind(owner)
        .fetch_one(&state.pool)
        .await?;
        return Err(if live {
            coded(
                AppError::conflict("move the alias to the trash first"),
                "aliasNotTrashed",
            )
        } else {
            AppError::not_found("no such alias of yours")
        });
    }
    Ok(StatusCode::NO_CONTENT)
}

/// An alias that takes mail now, for `GET /api/v1/mail/keys`: its keys and
/// its own signer's chain, under its own id. Nothing in it names the
/// account. An alias that is off, trashed, stopped or deleted is no address
/// at all, as one never made.
pub(crate) async fn lookup(state: &AppState, address: &str) -> AppResult<Option<MailKeyLookup>> {
    let row: Option<(Uuid, String, Vec<u8>)> = sqlx::query_as(
        "SELECT a.id, a.address, l.signer_public_key
           FROM mail_addresses a
           JOIN mail_aliases l ON l.address_id = a.id
           JOIN accounts u ON u.id = l.account_id AND u.state = 'active'
          WHERE a.state = 'alias' AND a.folded = kutup_address_folded($1)
            AND l.enabled AND l.trashed_at IS NULL AND l.deleted_at IS NULL
            AND l.stopped_at IS NULL",
    )
    .bind(address)
    .fetch_optional(&state.pool)
    .await?;
    let Some((id, address, signer)) = row else {
        return Ok(None);
    };
    let keys: Vec<(String, String, Vec<u8>, bool, i32)> = sqlx::query_as(
        "SELECT fingerprint, sha256_fingerprint, public_key, is_primary, flags
           FROM mail_address_keys WHERE address_id = $1
          ORDER BY is_primary DESC, created_at DESC",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;
    let lists: Vec<(Vec<u8>, Vec<u8>)> = sqlx::query_as(
        "SELECT data, signature FROM mail_key_lists WHERE address_id = $1 ORDER BY sequence",
    )
    .bind(id)
    .fetch_all(&state.pool)
    .await?;
    Ok(Some(MailKeyLookup {
        address,
        server: state.config.chat_server_name.clone(),
        account_id: None,
        account_authority_public_key: None,
        group_id: Some(id),
        first_signer: Some(STANDARD.encode(signer)),
        signer_handovers: Vec::new(),
        keys: keys
            .into_iter()
            .map(
                |(fingerprint, sha256_fingerprint, public_key, primary, flags)| PublicMailKey {
                    fingerprint,
                    sha256_fingerprint,
                    public_key: STANDARD.encode(public_key),
                    primary,
                    flags,
                },
            )
            .collect(),
        key_lists: lists
            .into_iter()
            .map(|(data, signature)| SignedKeyList {
                data: STANDARD.encode(data),
                signature: STANDARD.encode(signature),
            })
            .collect(),
    }))
}

// ----- receiving (docs/plans/mail-aliases.md §5) -----

/// Whether `address` is on this server's alias domain.
pub(crate) fn on_domain(state: &AppState, address: &str) -> bool {
    let domain = address.trim().rsplit_once('@').map(|(_, domain)| domain);
    matches!((domain, state.config.mail_alias_domain.as_deref()),
        (Some(domain), Some(aliases)) if domain.eq_ignore_ascii_case(aliases))
}

/// The alias `recipient` names, if it takes mail now (a `+tag` ignored, any
/// spelling). None otherwise, the same for one that is off, trashed,
/// stopped, deleted or was never made.
pub(crate) async fn recipient_row(
    state: &AppState,
    recipient: &str,
) -> sqlx::Result<Option<crate::mail::RecipientRow>> {
    let Some((local, domain)) = recipient.trim().rsplit_once('@') else {
        return Ok(None);
    };
    let local = local.split_once('+').map_or(local, |(base, _)| base);
    let Some(address) = crate::mail::typed_address(&format!("{local}@{domain}")) else {
        return Ok(None);
    };
    sqlx::query_as(
        "SELECT a.id, a.account_id, k.public_key, u.storage_used_bytes
           FROM mail_addresses a
           JOIN mail_aliases l ON l.address_id = a.id
           JOIN accounts u ON u.id = a.account_id AND u.state = 'active'
           LEFT JOIN mail_address_keys k ON k.address_id = a.id AND k.is_primary
          WHERE a.state = 'alias'
            AND a.folded = kutup_fold(split_part($1, '@', 1)) || '@' || split_part($1, '@', 2)
            AND l.enabled AND l.trashed_at IS NULL AND l.deleted_at IS NULL
            AND l.stopped_at IS NULL",
    )
    .bind(address)
    .fetch_optional(&state.pool)
    .await
}

/// A contact as an alias keeps it: lowercased; none for no usable address.
fn contact_key(address: &str) -> Option<String> {
    let address = address.trim().to_lowercase();
    (address.contains('@') && (3..=320).contains(&address.len())).then_some(address)
}

/// Whether `from` is a contact blocked on the alias `address_id` (false for
/// an address that is no alias), counted when it is.
pub(crate) async fn blocks(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    address_id: Uuid,
    from: &str,
) -> sqlx::Result<bool> {
    let Some(from) = contact_key(from) else {
        return Ok(false);
    };
    let blocked = sqlx::query(
        "WITH contact AS (
             UPDATE mail_alias_contacts SET blocked = blocked + 1, last_seen_at = now()
              WHERE alias_id = $1 AND address = $2 AND blocked_at IS NOT NULL
              RETURNING alias_id)
         UPDATE mail_aliases SET blocked = blocked + 1
          WHERE address_id IN (SELECT alias_id FROM contact)",
    )
    .bind(address_id)
    .bind(from)
    .execute(&mut **tx)
    .await?;
    Ok(blocked.rows_affected() > 0)
}

/// Counts a message stored through `address_id`, if it is an alias, and
/// keeps its sender as the alias's contact.
pub(crate) async fn received(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    address_id: Uuid,
    from: &str,
) -> sqlx::Result<()> {
    let alias = sqlx::query(
        "UPDATE mail_aliases SET received = received + 1, last_used_at = now()
          WHERE address_id = $1",
    )
    .bind(address_id)
    .execute(&mut **tx)
    .await?;
    let Some(from) = contact_key(from).filter(|_| alias.rows_affected() > 0) else {
        return Ok(());
    };
    let new: bool = sqlx::query_scalar(
        "INSERT INTO mail_alias_contacts (alias_id, address, received) VALUES ($1, $2, 1)
         ON CONFLICT (alias_id, address) DO UPDATE
            SET received = mail_alias_contacts.received + 1, last_seen_at = now()
         RETURNING received = 1 AND sent = 0",
    )
    .bind(address_id)
    .bind(&from)
    .fetch_one(&mut **tx)
    .await?;
    if new {
        trim_contacts(tx, address_id).await?;
    }
    Ok(())
}

/// Forgets the contacts past `mail.alias_contacts`, the longest unheard of
/// first; never a blocked one: forgetting it would let its mail in again.
async fn trim_contacts(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    address_id: Uuid,
) -> sqlx::Result<()> {
    let most = MAIL_ALIAS_CONTACTS.load(&mut **tx).await?;
    sqlx::query(
        "DELETE FROM mail_alias_contacts WHERE id IN (
            SELECT id FROM mail_alias_contacts
             WHERE alias_id = $1 AND blocked_at IS NULL
             ORDER BY last_seen_at
             LIMIT GREATEST(0, (SELECT count(*) FROM mail_alias_contacts
                                 WHERE alias_id = $1) - $2))",
    )
    .bind(address_id)
    .bind(most)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

// ----- sending (docs/plans/mail-aliases.md §6) -----

/// Counts a message sent from an alias, and keeps whom it went to.
pub(crate) async fn sent(
    tx: &mut sqlx::Transaction<'_, sqlx::Postgres>,
    address_id: Uuid,
    to: &[&str],
) -> sqlx::Result<()> {
    sqlx::query(
        "UPDATE mail_aliases SET sent = sent + 1, last_used_at = now() WHERE address_id = $1",
    )
    .bind(address_id)
    .execute(&mut **tx)
    .await?;
    let mut to: Vec<String> = to.iter().filter_map(|a| contact_key(a)).collect();
    to.sort();
    to.dedup();
    sqlx::query(
        "INSERT INTO mail_alias_contacts (alias_id, address, sent)
         SELECT $1, contact, 1 FROM unnest($2::text[]) AS contact
         ON CONFLICT (alias_id, address) DO UPDATE
            SET sent = mail_alias_contacts.sent + 1, last_seen_at = now()",
    )
    .bind(address_id)
    .bind(&to)
    .execute(&mut **tx)
    .await?;
    trim_contacts(tx, address_id).await
}

/// Every other address of the alias's owner, old ones and other aliases
/// too: what mail from the alias may not name.
pub(crate) async fn owners_addresses(
    pool: &sqlx::PgPool,
    address_id: Uuid,
) -> sqlx::Result<Vec<String>> {
    sqlx::query_scalar(
        "SELECT other.address FROM mail_addresses a
           JOIN mail_addresses other ON other.account_id = a.account_id AND other.id <> a.id
          WHERE a.id = $1",
    )
    .bind(address_id)
    .fetch_all(pool)
    .await
}

/// Whether `message`'s headers name one of `addresses` anywhere but among
/// its recipients (one may write to oneself from an alias).
pub(crate) fn names_owner(message: &[u8], addresses: &[String]) -> bool {
    let end = message
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .unwrap_or(message.len());
    let head = String::from_utf8_lossy(&message[..end]).to_lowercase();
    let mut recipients = false;
    head.split("\r\n").any(|line| {
        // A folded line belongs to the field above it.
        if !line.starts_with([' ', '\t']) {
            recipients = line.starts_with("to:") || line.starts_with("cc:");
        }
        !recipients
            && addresses
                .iter()
                .any(|address| line.contains(address.as_str()))
    })
}

// ----- contacts -----

#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct AliasContact {
    pub id: Uuid,
    pub address: String,
    pub is_blocked: bool,
    pub received: i64,
    pub sent: i64,
    pub blocked: i64,
    #[serde(with = "time::serde::rfc3339")]
    #[schema(value_type = String, format = DateTime)]
    pub last_seen_at: OffsetDateTime,
}

/// `GET /api/v1/mail/aliases/{id}/contacts` — who wrote to the alias, or was
/// written to from it, the latest first.
#[utoipa::path(
    get,
    path = "/api/v1/mail/aliases/{id}/contacts",
    tag = "mail",
    security(("BearerAuth" = [])),
    params(("id" = Uuid, Path)),
    responses((status = 200, body = Vec<AliasContact>), (status = 404))
)]
pub async fn contacts(
    State(state): State<AppState>,
    user: AuthAccount,
    Path(id): Path<Uuid>,
) -> AppResult<Json<Vec<AliasContact>>> {
    let owner = trusted_uuid(&user.account_id)?;
    view(&state, owner, id).await?;
    Ok(Json(
        sqlx::query_as(
            "SELECT id, address, blocked_at IS NOT NULL AS is_blocked, received, sent, blocked,
                    last_seen_at
               FROM mail_alias_contacts WHERE alias_id = $1
              ORDER BY last_seen_at DESC, id LIMIT 1000",
        )
        .bind(id)
        .fetch_all(&state.pool)
        .await?,
    ))
}

/// `PUT /api/v1/mail/aliases/{id}/contacts` body.
#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BlockContact {
    pub address: String,
    pub blocked: bool,
}

/// `PUT /api/v1/mail/aliases/{id}/contacts` — blocks or unblocks an address
/// on this alias (one that never wrote to it too).
#[utoipa::path(
    put,
    path = "/api/v1/mail/aliases/{id}/contacts",
    tag = "mail",
    security(("BearerAuth" = [])),
    params(("id" = Uuid, Path)),
    request_body = BlockContact,
    responses((status = 204), (status = 400), (status = 404))
)]
pub async fn block_contact(
    State(state): State<AppState>,
    user: AuthAccount,
    Path(id): Path<Uuid>,
    Json(req): Json<BlockContact>,
) -> AppResult<StatusCode> {
    let owner = trusted_uuid(&user.account_id)?;
    view(&state, owner, id).await?;
    let address =
        contact_key(&req.address).ok_or_else(|| AppError::bad_request("not an address"))?;
    sqlx::query(
        "INSERT INTO mail_alias_contacts (alias_id, address, blocked_at)
         VALUES ($1, $2, CASE WHEN $3 THEN now() END)
         ON CONFLICT (alias_id, address) DO UPDATE SET blocked_at = EXCLUDED.blocked_at",
    )
    .bind(id)
    .bind(address)
    .bind(req.blocked)
    .execute(&state.pool)
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

// ----- moderation (docs/plans/mail-aliases.md §7) -----

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TraceAlias {
    /// A reported alias, as in the mail it sent.
    pub address: String,
}

/// Whose a reported alias is. Never what it is for: its owner's note can't
/// be read here.
#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct TracedAlias {
    pub id: Uuid,
    pub address: String,
    pub account_id: Uuid,
    pub username: String,
    /// `active`, or the account's other state.
    pub account_state: String,
    pub enabled: bool,
    pub deleted: bool,
    pub stopped: bool,
    pub received: i64,
    pub sent: i64,
    #[serde(with = "time::serde::rfc3339")]
    #[schema(value_type = String, format = DateTime)]
    pub created_at: OffsetDateTime,
}

/// `POST /api/v1/admin/mail/aliases/trace` — the account a reported alias
/// belongs to, a deleted one's too while its account exists. A POST, so the
/// address stays out of request logs. Each is written to the admin log, or
/// not answered.
#[utoipa::path(
    post,
    path = "/api/v1/admin/mail/aliases/trace",
    tag = "admin",
    security(("BearerAuth" = [])),
    request_body = TraceAlias,
    responses((status = 200, body = TracedAlias), (status = 404, description = "No such alias, or its account is gone"))
)]
pub async fn trace(
    State(state): State<AppState>,
    admin: AdminAccount,
    Json(req): Json<TraceAlias>,
) -> AppResult<Json<TracedAlias>> {
    let found: Option<TracedAlias> =
        match crate::mail::typed_address(&req.address) {
            None => None,
            Some(address) => sqlx::query_as(
                "SELECT a.id, a.address, u.id AS account_id, COALESCE(u.username, '') AS username,
                        u.state AS account_state, l.enabled AND l.trashed_at IS NULL AS enabled,
                        l.deleted_at IS NOT NULL AS deleted, l.stopped_at IS NOT NULL AS stopped,
                        l.received, l.sent, l.created_at
                   FROM mail_addresses a
                   JOIN mail_aliases l ON l.address_id = a.id
                   JOIN accounts u ON u.id = l.account_id
                  WHERE a.state = 'alias' AND a.folded = kutup_address_folded($1)",
            )
            .bind(address)
            .fetch_optional(&state.pool)
            .await?,
        };
    audit_log::append(
        &state.pool,
        Actor::Admin(trusted_uuid(&admin.account_id)?),
        AdminAction::MailAliasTrace,
        found.as_ref().map(|alias| alias.account_id),
        &serde_json::json!({ "aliasId": found.as_ref().map(|alias| alias.id), "found": found.is_some() }),
    )
    .await?;
    // Its owner is told an administrator looked, as with any view of an
    // account.
    if let Some(alias) = &found {
        crate::security_events::record_folded(
            &state.pool,
            alias.account_id,
            crate::security_events::Kind::AdminAccess,
        )
        .await?;
    }
    found
        .map(Json)
        .ok_or_else(|| AppError::not_found("no such alias"))
}

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StopAliases {
    pub stopped: bool,
}

/// `PUT /api/v1/admin/mail/aliases/{id}` — stops one alias (it neither
/// receives nor sends, and its owner can't turn it on), or lets it go on.
#[utoipa::path(
    put,
    path = "/api/v1/admin/mail/aliases/{id}",
    tag = "admin",
    security(("BearerAuth" = [])),
    params(("id" = Uuid, Path)),
    request_body = StopAliases,
    responses((status = 204), (status = 404))
)]
pub async fn stop_one(
    State(state): State<AppState>,
    admin: AdminAccount,
    Path(id): Path<Uuid>,
    Json(req): Json<StopAliases>,
) -> AppResult<StatusCode> {
    let owner: Option<Uuid> = sqlx::query_scalar(
        "UPDATE mail_aliases SET stopped_at = CASE WHEN $2 THEN COALESCE(stopped_at, now()) END
          WHERE address_id = $1 RETURNING account_id",
    )
    .bind(id)
    .bind(req.stopped)
    .fetch_optional(&state.pool)
    .await?;
    let owner = owner.ok_or_else(|| AppError::not_found("no such alias"))?;
    crate::handlers::admin::audit(
        &state.pool,
        &admin.account_id,
        AdminAction::MailAliasStop,
        Some(owner),
        serde_json::json!({ "aliasId": id, "all": false, "stopped": req.stopped }),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

/// An account's aliases as an administrator sees them: how many, how much;
/// never which.
#[derive(Debug, Serialize, ToSchema, sqlx::FromRow)]
#[serde(rename_all = "camelCase")]
pub struct AccountAliases {
    pub aliases: i64,
    pub received: i64,
    pub sent: i64,
    /// All of them stopped, and no new ones.
    pub stopped: bool,
}

/// `GET /api/v1/admin/accounts/{id}/mail-aliases`
#[utoipa::path(
    get,
    path = "/api/v1/admin/accounts/{id}/mail-aliases",
    tag = "admin",
    security(("BearerAuth" = [])),
    params(("id" = Uuid, Path)),
    responses((status = 200, body = AccountAliases))
)]
pub async fn account_aliases(
    State(state): State<AppState>,
    admin: AdminAccount,
    Path(id): Path<Uuid>,
) -> AppResult<Json<AccountAliases>> {
    let counts = sqlx::query_as(
        "SELECT count(*) FILTER (WHERE deleted_at IS NULL) AS aliases,
                COALESCE(sum(received), 0)::bigint AS received,
                COALESCE(sum(sent), 0)::bigint AS sent,
                EXISTS (SELECT 1 FROM mail_alias_stops WHERE account_id = $1) AS stopped
           FROM mail_aliases WHERE account_id = $1",
    )
    .bind(id)
    .fetch_one(&state.pool)
    .await?;
    crate::handlers::admin::viewed(&state, &admin, id, "mailAliases").await?;
    Ok(Json(counts))
}

/// `PUT /api/v1/admin/accounts/{id}/mail-aliases` — stops all of an account's
/// aliases and its making new ones, or lets them go on.
#[utoipa::path(
    put,
    path = "/api/v1/admin/accounts/{id}/mail-aliases",
    tag = "admin",
    security(("BearerAuth" = [])),
    params(("id" = Uuid, Path)),
    request_body = StopAliases,
    responses((status = 204), (status = 404))
)]
pub async fn stop_all(
    State(state): State<AppState>,
    admin: AdminAccount,
    Path(id): Path<Uuid>,
    Json(req): Json<StopAliases>,
) -> AppResult<StatusCode> {
    let mut tx = state.pool.begin().await?;
    // Under the lock aliases are made under, so none slips in between.
    sqlx::query("SELECT pg_advisory_xact_lock(hashtextextended('mail_aliases:' || $1::text, 0))")
        .bind(id)
        .execute(&mut *tx)
        .await?;
    let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM accounts WHERE id = $1)")
        .bind(id)
        .fetch_one(&mut *tx)
        .await?;
    if !exists {
        return Err(AppError::not_found("not found"));
    }
    sqlx::query(if req.stopped {
        "INSERT INTO mail_alias_stops (account_id) VALUES ($1) ON CONFLICT DO NOTHING"
    } else {
        "DELETE FROM mail_alias_stops WHERE account_id = $1"
    })
    .bind(id)
    .execute(&mut *tx)
    .await?;
    sqlx::query(
        "UPDATE mail_aliases SET stopped_at = CASE WHEN $2 THEN COALESCE(stopped_at, now()) END
          WHERE account_id = $1",
    )
    .bind(id)
    .bind(req.stopped)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    crate::handlers::admin::audit(
        &state.pool,
        &admin.account_id,
        AdminAction::MailAliasStop,
        Some(id),
        serde_json::json!({ "aliasId": null, "all": true, "stopped": req.stopped }),
    )
    .await;
    Ok(StatusCode::NO_CONTENT)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mail::domains::records::fake::FakeResolver;

    #[tokio::test]
    async fn aliases_wait_for_their_domains_records() {
        const DOMAIN: &str = "relay.kutup.dev";
        let problems = |dns: FakeResolver| async move {
            dns_problems(&dns, DOMAIN, "mail.kutup.dev", None).await
        };
        let right = || {
            let mut dns = FakeResolver::default();
            dns.mx.insert(
                DOMAIN.into(),
                Lookup::Found(vec![(10, "mail.kutup.dev".into())]),
            );
            dns.txt.insert(
                DOMAIN.into(),
                Lookup::Found(vec!["other=1".into(), "v=spf1 ip4:192.0.2.1 -all".into()]),
            );
            dns.txt.insert(
                format!("_dmarc.{DOMAIN}"),
                Lookup::Found(vec!["v=DMARC1; p=none".into()]),
            );
            dns
        };
        assert!(problems(right()).await.is_empty());
        assert_eq!(
            problems(FakeResolver::default()).await,
            ["MX", "SPF", "DMARC"]
        );
        let mut elsewhere = right();
        elsewhere.mx.insert(
            DOMAIN.into(),
            Lookup::Found(vec![(10, "mx.example.org".into())]),
        );
        assert_eq!(problems(elsewhere).await, ["MX"]);
        let mut twice = right();
        twice.txt.insert(
            DOMAIN.into(),
            Lookup::Found(vec!["v=spf1 -all".into(), "v=spf1 mx -all".into()]),
        );
        assert_eq!(problems(twice).await, ["SPF"]);
    }

    const SECRET: &str = "a-test-secret-of-32-bytes-or-more";

    #[test]
    fn a_suffix_is_good_for_its_account_until_it_expires() {
        let (ada, bob) = (Uuid::new_v4(), Uuid::new_v4());
        let signed = sign_suffix(SECRET, ada, "k7f2q", 1_000);
        assert_eq!(
            open_suffix(SECRET, ada, &signed, 999).as_deref(),
            Some("k7f2q")
        );
        assert_eq!(open_suffix(SECRET, ada, &signed, 1_000), None, "expired");
        assert_eq!(
            open_suffix(SECRET, bob, &signed, 0),
            None,
            "offered to another"
        );
        assert_eq!(open_suffix("another-secret", ada, &signed, 0), None);
        for forged in [
            signed.replacen("k7f2q", "aaaaa", 1),
            signed.replacen("1000", "9000", 1),
            "k7f2q".into(),
            "k7f2q.1000.".into(),
            String::new(),
        ] {
            assert_eq!(open_suffix(SECRET, ada, &forged, 0), None, "{forged}");
        }
    }

    #[test]
    fn mail_from_an_alias_naming_its_owner_is_noticed() {
        let owners = vec!["ada@kutup.test".to_owned(), "old@kutup.test".to_owned()];
        let message = |field: &str| {
            format!("From: <shop.k7f2q@relay.test>\r\n{field}\r\nSubject: x\r\n\r\nada@kutup.test")
                .into_bytes()
        };
        for fine in [
            "To: bob@outside.test",
            "To: bob@outside.test,\r\n Ada <Ada@kutup.test>",
            "Cc: ada@kutup.test",
        ] {
            assert!(!names_owner(&message(fine), &owners), "{fine}");
        }
        for named in [
            "Reply-To: Ada@Kutup.test",
            "Autocrypt: addr=ada@kutup.test; keydata=\r\n AAAA",
            "Disposition-Notification-To:\r\n <old@kutup.test>",
            "To: bob@outside.test\r\nSender: ada@kutup.test",
        ] {
            assert!(names_owner(&message(named), &owners), "{named}");
        }
    }

    #[test]
    fn prefixes_are_checked() {
        assert_eq!(checked_prefix(" NetFlix ").as_deref(), Some("netflix"));
        assert_eq!(checked_prefix("a-b_c9").as_deref(), Some("a-b_c9"));
        for bad in ["", "-a", "a-", "a.b", "a b", "a+b", "ş", &"a".repeat(31)] {
            assert_eq!(checked_prefix(bad), None, "{bad}");
        }
        for _ in 0..50 {
            assert!(checked_prefix(&random_prefix()).is_some());
            let suffix = random_text(SUFFIX_ALPHABET, SUFFIX_LEN);
            let address = format!("{}.{suffix}@relay.kutup.test", random_prefix());
            assert!(kutup_crypto::mail_address::canonical(&address).is_ok());
        }
    }
}
