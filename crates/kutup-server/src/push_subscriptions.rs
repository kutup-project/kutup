//! The browsers that take an app's encrypted Web Push: Calendar's reminders
//! (docs/plans/calendar.md, E2 §4) and Drive's share notices
//! (docs/plans/drive-invitations.md). One subscription per signed-in
//! session; signing out ends it. Chat keeps its own, per device
//! (`web_push`).

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine as _;
use serde::Deserialize;
use utoipa::ToSchema;
use uuid::Uuid;

use crate::error::{AppError, AppResult};
use crate::site_settings::NumericSetting;
use crate::AppState;

#[derive(Debug, Deserialize, ToSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BrowserPushSubscription {
    /// The browser's `PushSubscription`: its endpoint, and its keys
    /// (`p256dh`, `auth`, base64url) for RFC 8291.
    pub endpoint: String,
    pub p256dh: String,
    pub auth: String,
}

/// The app a browser takes pushes for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PushApp {
    Calendar,
    Drive,
}

impl PushApp {
    pub const ALL: [PushApp; 2] = [PushApp::Calendar, PushApp::Drive];

    /// Its table: a name of ours, never input.
    pub fn table(self) -> &'static str {
        match self {
            PushApp::Calendar => "calendar_push_subscriptions",
            PushApp::Drive => "drive_push_subscriptions",
        }
    }

    fn most(self) -> NumericSetting {
        match self {
            PushApp::Calendar => crate::site_settings::CALENDAR_PUSH_SUBSCRIPTIONS_PER_ACCOUNT,
            PushApp::Drive => crate::site_settings::DRIVE_PUSH_SUBSCRIPTIONS_PER_ACCOUNT,
        }
    }
}

/// This session's browser takes `app`'s pushes. The push services are Chat's
/// allowlist.
pub async fn save(
    state: &AppState,
    app: PushApp,
    account: Uuid,
    session: Uuid,
    input: &BrowserPushSubscription,
) -> AppResult<()> {
    let push = state
        .web_push
        .as_ref()
        .ok_or_else(|| AppError::not_found("Web Push is off on this server"))?;
    if !push.allowed_endpoint(&input.endpoint) {
        return Err(AppError::bad_request(
            "this push service is not one the server sends to",
        ));
    }
    let p256dh = URL_SAFE_NO_PAD
        .decode(input.p256dh.trim_end_matches('='))
        .ok()
        .filter(|key| key.len() == 65 && p256::PublicKey::from_sec1_bytes(key).is_ok())
        .ok_or_else(|| AppError::bad_request("p256dh is a P-256 public key"))?;
    let auth = URL_SAFE_NO_PAD
        .decode(input.auth.trim_end_matches('='))
        .ok()
        .filter(|auth| auth.len() == 16)
        .ok_or_else(|| AppError::bad_request("auth is 16 bytes"))?;
    let table = app.table();
    let mut tx = state.pool.begin().await?;
    // One subscription change per account at a time: two new browsers at
    // once can't both take the same longest-held one's place and go over.
    sqlx::query("SELECT id FROM accounts WHERE id = $1 FOR UPDATE")
        .bind(account)
        .execute(&mut *tx)
        .await?;
    // The browser's subscription is this account's under one session: this
    // one takes it over from an earlier one (signed out, expired or still
    // signed in). Another account in the same browser has its own.
    sqlx::query(&format!(
        "DELETE FROM {table} WHERE account_id = $1 AND endpoint = $2 AND session_id <> $3"
    ))
    .bind(account)
    .bind(&input.endpoint)
    .bind(session)
    .execute(&mut *tx)
    .await?;
    // At most the setting's browsers: those of sessions that ended go first,
    // then the longest-held makes room for this one. An account over a
    // lowered limit keeps what it has: one goes for each that comes, never
    // more.
    let most = app.most().load_for(&mut *tx, account).await?;
    sqlx::query(&format!(
        "DELETE FROM {table} p USING auth_sessions a
          WHERE p.account_id = $1 AND a.id = p.session_id
            AND (a.revoked_at IS NOT NULL OR a.expires_at <= now())"
    ))
    .bind(account)
    .execute(&mut *tx)
    .await?;
    sqlx::query(&format!(
        "DELETE FROM {table} WHERE session_id IN (
           SELECT session_id FROM {table}
            WHERE account_id = $1 AND session_id <> $2
            ORDER BY created_at LIMIT 1)
           AND (SELECT count(*) FROM {table}
                 WHERE account_id = $1 AND session_id <> $2) >= $3
           AND NOT EXISTS (SELECT 1 FROM {table} WHERE session_id = $2)"
    ))
    .bind(account)
    .bind(session)
    .bind(most)
    .execute(&mut *tx)
    .await?;
    sqlx::query(&format!(
        "INSERT INTO {table} (session_id, account_id, endpoint, p256dh, auth)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (session_id) DO UPDATE
            SET endpoint = EXCLUDED.endpoint, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth"
    ))
    .bind(session)
    .bind(account)
    .bind(&input.endpoint)
    .bind(&p256dh)
    .bind(&auth)
    .execute(&mut *tx)
    .await?;
    tx.commit().await?;
    Ok(())
}

/// This session's browser takes no more of `app`'s pushes.
pub async fn remove(state: &AppState, app: PushApp, session: Uuid) -> AppResult<()> {
    sqlx::query(&format!(
        "DELETE FROM {} WHERE session_id = $1",
        app.table()
    ))
    .bind(session)
    .execute(&state.pool)
    .await?;
    Ok(())
}

/// What one push says, and how long the push service keeps it.
pub struct Notice<'a> {
    /// A newer push for the same subject replaces one not yet delivered.
    pub subject: &'a [u8],
    pub ttl: u32,
    /// The payload; each browser's `account` is added, for its service
    /// worker to tell its signed-in accounts apart.
    pub payload: serde_json::Map<String, serde_json::Value>,
}

/// Sends `notice` to each of the account's signed-in browsers, encrypted to
/// it (RFC 8291). A subscription the push service no longer knows is dropped.
pub async fn send(
    state: &AppState,
    client: &reqwest::Client,
    app: PushApp,
    account: Uuid,
    notice: &Notice<'_>,
) -> anyhow::Result<()> {
    let Some(sender) = &state.web_push else {
        return Ok(());
    };
    let table = app.table();
    let subscriptions: Vec<(Uuid, String, Vec<u8>, Vec<u8>)> = sqlx::query_as(&format!(
        "SELECT p.session_id, p.endpoint, p.p256dh, p.auth
           FROM {table} p
           JOIN auth_sessions a ON a.id = p.session_id
          WHERE p.account_id = $1 AND a.revoked_at IS NULL AND a.expires_at > now()"
    ))
    .bind(account)
    .fetch_all(&state.pool)
    .await?;
    for (session, endpoint, p256dh, auth) in subscriptions {
        // Keyed by the browser's own secret: the push service can't link
        // two people's pushes for one subject, nor one account's browsers.
        // A Topic is at most 32 base64url characters.
        let topic = tag(&auth, b"topic", notice.subject, 32);
        let mut payload = notice.payload.clone();
        payload.insert(
            "account".into(),
            tag(&auth, b"account", account.as_bytes(), 22).into(),
        );
        let payload = serde_json::Value::Object(payload).to_string();
        let body = crate::web_push_payload::encrypt(&p256dh, &auth, payload.as_bytes())?;
        match sender
            .send_encrypted(client, &endpoint, body, &topic, notice.ttl)
            .await
        {
            Ok(status)
                if status == reqwest::StatusCode::NOT_FOUND
                    || status == reqwest::StatusCode::GONE =>
            {
                remove(state, app, session)
                    .await
                    .map_err(|error| anyhow::anyhow!("{error}"))?;
            }
            Ok(_) => {}
            Err(error) => tracing::debug!(error = %error, "{table}: a push failed"),
        }
    }
    Ok(())
}

/// The client pushes go out with: no redirects (the push service allowlist
/// holds for the URL sent to, never another), short timeouts.
pub fn client() -> anyhow::Result<reqwest::Client> {
    Ok(crate::tls::client_builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(std::time::Duration::from_secs(5))
        .timeout(std::time::Duration::from_secs(10))
        .build()?)
}

/// base64url(MAC(auth, label ‖ 0 ‖ value)), cut to `length` characters.
pub fn tag(auth: &[u8], label: &[u8], value: &[u8], length: usize) -> String {
    let mut tag = URL_SAFE_NO_PAD.encode(kutup_crypto::primitives::mac(
        kutup_crypto::primitives::Suite::V1,
        auth,
        &[label, &[0], value],
    ));
    tag.truncate(length);
    tag
}
