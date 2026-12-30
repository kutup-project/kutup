//! `/api/v1/drive/push-subscription`: the browsers that say when someone
//! shares something (docs/plans/drive-invitations.md).

use axum::extract::State;
use axum::http::StatusCode;
use axum::Json;

use crate::error::AppResult;
use crate::handlers::trusted_uuid;
use crate::middleware::AuthAccount;
use crate::push_subscriptions::{self, BrowserPushSubscription, PushApp};
use crate::AppState;

/// `PUT /api/v1/drive/push-subscription` — this signed-in browser is told of
/// new share invitations (one subscription per session; signing out ends
/// it). The push services are Chat's allowlist.
#[utoipa::path(
    put,
    path = "/api/v1/drive/push-subscription",
    tag = "drive",
    operation_id = "putDrivePushSubscription",
    security(("BearerAuth" = [])),
    request_body = BrowserPushSubscription,
    responses((status = 204), (status = 400), (status = 404, description = "Web Push is off on this server"))
)]
pub async fn put(
    State(state): State<AppState>,
    user: AuthAccount,
    Json(input): Json<BrowserPushSubscription>,
) -> AppResult<StatusCode> {
    let account = trusted_uuid(&user.account_id)?;
    push_subscriptions::save(
        &state,
        PushApp::Drive,
        account,
        user.session.session_id,
        &input,
    )
    .await?;
    Ok(StatusCode::NO_CONTENT)
}

/// `DELETE /api/v1/drive/push-subscription` — this browser takes no more.
#[utoipa::path(
    delete,
    path = "/api/v1/drive/push-subscription",
    tag = "drive",
    operation_id = "deleteDrivePushSubscription",
    security(("BearerAuth" = [])),
    responses((status = 204))
)]
pub async fn delete(State(state): State<AppState>, user: AuthAccount) -> AppResult<StatusCode> {
    push_subscriptions::remove(&state, PushApp::Drive, user.session.session_id).await?;
    Ok(StatusCode::NO_CONTENT)
}
