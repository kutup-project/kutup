//! "ayse@example.org shared something with you": the push a new share
//! invitation sends to the browsers that take Drive's notifications
//! (docs/plans/drive-invitations.md). The server can't read what was shared,
//! so the notice names only who shared it, encrypted to the browser.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use uuid::Uuid;

use crate::push_subscriptions::{self, Notice, PushApp};
use crate::site_settings::DRIVE_SHARE_NOTICE_INTERVAL_SECONDS;
use crate::AppState;

/// How long a push service keeps an undelivered notice: the invitation
/// itself waits in Drive for as long as it takes.
const TTL_SECONDS: u32 = 3 * 24 * 60 * 60;

/// Who was last told of whom, and when.
#[derive(Clone, Default)]
pub struct ShareNotices {
    told: Arc<Mutex<HashMap<(Uuid, Uuid), Instant>>>,
}

impl ShareNotices {
    /// Whether `recipient` may be told of `sharer` now: once per interval,
    /// however much is shared (or taken back and shared again) within it.
    fn due(&self, sharer: Uuid, recipient: Uuid, interval: Duration, now: Instant) -> bool {
        let mut told = self.told.lock().expect("share notices lock");
        told.retain(|_, at| now.duration_since(*at) < interval);
        if told.contains_key(&(sharer, recipient)) {
            return false;
        }
        told.insert((sharer, recipient), now);
        true
    }
}

/// Tells `recipient` in the background; the share stands whether or not the
/// notice goes out.
pub fn invited(state: &AppState, sharer: Uuid, recipient: Uuid, album: bool) {
    if state.web_push.is_none() {
        return;
    }
    let state = state.clone();
    tokio::spawn(async move {
        if let Err(error) = tell(&state, sharer, recipient, album).await {
            tracing::warn!(error = format!("{error:#}"), "drive: a share notice failed");
        }
    });
}

async fn tell(state: &AppState, sharer: Uuid, recipient: Uuid, album: bool) -> anyhow::Result<()> {
    let interval = DRIVE_SHARE_NOTICE_INTERVAL_SECONDS
        .load(&state.pool)
        .await
        .map_err(|error| anyhow::anyhow!("{error}"))?;
    if !state.share_notices.due(
        sharer,
        recipient,
        Duration::from_secs(u64::try_from(interval).unwrap_or(0)),
        Instant::now(),
    ) {
        return Ok(());
    }
    let name: String = sqlx::query_scalar("SELECT username FROM accounts WHERE id = $1")
        .bind(sharer)
        .fetch_one(&state.pool)
        .await?;
    let from = format!("{name}@{}", state.config.chat_server_name);
    let mut payload = serde_json::Map::new();
    payload.insert("kind".into(), "share".into());
    payload.insert("from".into(), from.into());
    payload.insert("album".into(), album.into());
    push_subscriptions::send(
        state,
        &push_subscriptions::client()?,
        PushApp::Drive,
        recipient,
        &Notice {
            subject: sharer.as_bytes(),
            ttl: TTL_SECONDS,
            payload,
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_person_is_told_of_a_sharer_once_an_interval() {
        let notices = ShareNotices::default();
        let (ada, bob, cem) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let minute = Duration::from_secs(60);
        let now = Instant::now();
        assert!(notices.due(ada, bob, minute, now));
        assert!(!notices.due(ada, bob, minute, now + Duration::from_secs(59)));
        // Someone else's share, or a share with someone else, is its own.
        assert!(notices.due(cem, bob, minute, now));
        assert!(notices.due(ada, cem, minute, now));
        assert!(notices.due(ada, bob, minute, now + minute));
        // No interval: every share.
        assert!(notices.due(ada, bob, Duration::ZERO, now + minute));
        assert!(notices.due(ada, bob, Duration::ZERO, now + minute));
    }
}
