//! Live e2e for shares as invitations (docs/plans/drive-invitations.md): a
//! folder, a file or an album shared with someone here opens nothing until
//! they accept it; declining and leaving end it; only they can answer; and
//! while it waits, the person who sent it learns nothing of them.
//!
//! Gated on `KUTUP_LIVE_SERVER`:
//!   KUTUP_LIVE_SERVER=http://localhost:3000 \
//!     cargo test -p kutup-server --test share_invitations_live -- --nocapture

use reqwest::blocking::Client;
use reqwest::StatusCode;
use serde_json::{json, Value};

mod common;
use common::*;

struct Live<'a> {
    c: &'a Client,
    base: &'a str,
}

impl Live<'_> {
    fn get(&self, who: &User, path: &str) -> (StatusCode, Value) {
        let r = bearer(
            self.c.get(format!("{}/api/v1{path}", self.base)),
            &who.token,
        )
        .send()
        .unwrap();
        (r.status(), r.json().unwrap_or(Value::Null))
    }

    fn accept(&self, who: &User, share: &str) -> StatusCode {
        bearer(
            self.c.post(format!(
                "{}/api/v1/drive/shared-with-me/{share}/accept",
                self.base
            )),
            &who.token,
        )
        .send()
        .unwrap()
        .status()
    }

    fn give_up(&self, who: &User, share: &str) -> StatusCode {
        bearer(
            self.c
                .delete(format!("{}/api/v1/drive/shared-with-me/{share}", self.base)),
            &who.token,
        )
        .send()
        .unwrap()
        .status()
    }

    /// The one invitation of `kind` waiting for `who`.
    fn waiting(&self, who: &User, kind: &str) -> Value {
        let all = invitations(self.c, self.base, who);
        let of_kind = all[kind].as_array().unwrap();
        assert_eq!(of_kind.len(), 1, "one waiting: {all}");
        of_kind[0].clone()
    }

    fn lists(&self, who: &User, path: &str, id: &str) -> bool {
        let (status, rows) = self.get(who, path);
        assert_eq!(status, StatusCode::OK, "{path}");
        rows.as_array()
            .unwrap()
            .iter()
            .any(|row| row["id"] == id || row["file"]["id"] == id)
    }

    /// The people in the owner's list for `path`: account id and `waiting`.
    fn members(&self, owner: &User, path: &str) -> Vec<(String, bool)> {
        let (status, access) = self.get(owner, path);
        assert_eq!(status, StatusCode::OK, "{path}");
        access["members"]
            .as_array()
            .unwrap()
            .iter()
            .map(|m| {
                (
                    m["accountId"].as_str().unwrap().to_owned(),
                    m["waiting"].as_bool().unwrap(),
                )
            })
            .collect()
    }

    fn knows(&self, who: &User, other: &User) -> bool {
        let (_, answer) = self.get(who, "/drive/people");
        answer["people"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["accountId"] == other.id.as_str())
    }
}

/// A browser's subscription to share notices is its session's: held once,
/// apart from Calendar's, and gone when the session signs out. Skipped where
/// Web Push is off; needs `KUTUP_LIVE_DATABASE_URL` to count.
#[test]
fn a_browser_takes_share_notices_until_it_signs_out() {
    let (Ok(base), Ok(database_url)) = (
        std::env::var("KUTUP_LIVE_SERVER"),
        std::env::var("KUTUP_LIVE_DATABASE_URL"),
    ) else {
        return;
    };
    let base = base.trim_end_matches('/').to_string();
    let c = client();
    let user = register(&c, &base);
    let p256dh = {
        use p256::elliptic_curve::sec1::ToEncodedPoint;
        let browser = p256::SecretKey::random(&mut kutup_crypto::primitives::Rng);
        base64::Engine::encode(
            &base64::engine::general_purpose::URL_SAFE_NO_PAD,
            browser.public_key().to_encoded_point(false).as_bytes(),
        )
    };
    let path = format!("{base}/api/v1/drive/push-subscription");
    let subscribe = |endpoint: &str| {
        bearer(c.put(&path), &user.token)
            .json(&json!({ "endpoint": endpoint, "p256dh": p256dh, "auth": "AAAAAAAAAAAAAAAAAAAAAA" }))
            .send()
            .unwrap()
            .status()
    };
    let fcm = format!("https://fcm.googleapis.com/fcm/send/{}", uuid());
    let first = subscribe(&fcm);
    if first == StatusCode::NOT_FOUND {
        eprintln!("Web Push is off on this server; skipping");
        purge_accounts(&c, &base, &[&user]);
        return;
    }
    assert_eq!(first, StatusCode::NO_CONTENT);
    assert_eq!(subscribe(&fcm), StatusCode::NO_CONTENT, "renewed");
    assert_eq!(
        subscribe("https://push.example.com/x"),
        StatusCode::BAD_REQUEST
    );
    let runtime = tokio::runtime::Runtime::new().unwrap();
    let pool = runtime
        .block_on(sqlx::PgPool::connect(&database_url))
        .unwrap();
    let held = |table: &str| -> i64 {
        runtime
            .block_on(
                sqlx::query_scalar(&format!(
                    "SELECT count(*) FROM {table} WHERE account_id = $1::uuid"
                ))
                .bind(&user.id)
                .fetch_one(&pool),
            )
            .unwrap()
    };
    assert_eq!(held("drive_push_subscriptions"), 1);
    assert_eq!(held("calendar_push_subscriptions"), 0);
    let end = bearer(c.delete(&path), &user.token).send().unwrap();
    assert_eq!(end.status(), StatusCode::NO_CONTENT);
    assert_eq!(held("drive_push_subscriptions"), 0);

    assert_eq!(subscribe(&fcm), StatusCode::NO_CONTENT);
    let out = bearer(c.post(format!("{base}/api/v1/auth/logout")), &user.token)
        .send()
        .unwrap();
    assert!(out.status().is_success(), "{}", out.status());
    assert_eq!(held("drive_push_subscriptions"), 0, "signed out");
}

#[test]
fn folder_invitation() {
    let Ok(base) = std::env::var("KUTUP_LIVE_SERVER") else {
        return;
    };
    let base = base.trim_end_matches('/').to_string();
    let c = client();
    let live = Live { c: &c, base: &base };
    let (alice, bob, carol) = (
        register(&c, &base),
        register(&c, &base),
        register(&c, &base),
    );
    let folder = create_folder(&c, &base, &alice);
    let below = create_folder_in(&c, &base, &alice, Some(&folder.id));
    let file = seal_file(&folder, &uuid(), b"in the folder");
    let deep = seal_file(&below, &uuid(), b"below it");
    assert!(upload(&c, &base, &alice.token, &folder, &file)
        .status()
        .is_success());
    assert!(upload(&c, &base, &alice.token, &below, &deep)
        .status()
        .is_success());
    let access = format!("/drive/collections/{}/access", folder.id);
    let one = format!("/drive/collections/{}", folder.id);
    let rights = json!({ "canUpload": true, "includeSubfolders": true });
    assert!(invite(&c, &base, &alice, &folder, &bob, rights.clone()).is_success());

    // Waiting: named and described, and nothing opens, below it either.
    let invited = live.waiting(&bob, "folders");
    assert_eq!(invited["id"], folder.id.as_str());
    assert_eq!(invited["canUpload"], true);
    assert_eq!(invited["ownerAccount"], alice.account.as_str());
    assert!(invited["namedShareEnvelope"].is_string());
    let share = invited["shareId"].as_str().unwrap().to_owned();
    let closed = |why: &str| {
        assert!(
            !live.lists(&bob, "/drive/collections?below=true", &folder.id),
            "{why}"
        );
        assert!(
            !live.lists(&bob, "/drive/collections?below=true", &below.id),
            "{why}"
        );
        assert!(
            !live.lists(&bob, "/drive/files?below=true", &file.id),
            "{why}"
        );
        assert_eq!(live.get(&bob, &one).0, StatusCode::NOT_FOUND, "{why}");
        for id in [&file.id, &deep.id] {
            let (status, _) = download(&c, &base, &bob.token, id);
            assert!(status.is_client_error(), "{why}: {status}");
        }
        let more = seal_file(&folder, &uuid(), b"not yet");
        let put = upload(&c, &base, &bob.token, &folder, &more).status();
        assert!(put.is_client_error(), "{why}: {put}");
    };
    closed("waiting");
    assert_eq!(live.members(&alice, &access), vec![(bob.id.clone(), true)]);
    // The person who shares may give their profile key; the invited person's
    // app is not asked for theirs.
    assert!(live.knows(&alice, &bob));
    assert!(!live.knows(&bob, &alice));

    // A new role leaves it waiting, and nobody else answers for him.
    assert!(invite(&c, &base, &alice, &folder, &bob, rights.clone()).is_success());
    closed("role changed");
    for other in [&carol, &alice] {
        assert_eq!(live.accept(other, &share), StatusCode::NOT_FOUND);
        assert_eq!(live.give_up(other, &share), StatusCode::NOT_FOUND);
    }

    assert_eq!(live.accept(&bob, &share), StatusCode::NO_CONTENT);
    assert_eq!(live.accept(&bob, &share), StatusCode::NO_CONTENT, "twice");
    assert_eq!(invitations(&c, &base, &bob)["folders"], json!([]));
    assert!(live.lists(&bob, "/drive/collections?below=true", &folder.id));
    assert!(live.lists(&bob, "/drive/collections?below=true", &below.id));
    for id in [&file.id, &deep.id] {
        assert_eq!(download(&c, &base, &bob.token, id).0, StatusCode::OK);
    }
    assert_eq!(live.members(&alice, &access), vec![(bob.id.clone(), false)]);
    assert!(live.knows(&bob, &alice));
    // Changing the role later asks him nothing again.
    assert!(invite(&c, &base, &alice, &folder, &bob, rights.clone()).is_success());
    assert_eq!(invitations(&c, &base, &bob)["folders"], json!([]));

    // Leaving ends it, and the share is no longer his to accept.
    assert_eq!(live.give_up(&bob, &share), StatusCode::NO_CONTENT);
    closed("left");
    assert_eq!(live.accept(&bob, &share), StatusCode::NOT_FOUND);
    assert!(live.members(&alice, &access).is_empty());

    // Declining is the same end.
    assert!(invite(&c, &base, &alice, &folder, &bob, rights).is_success());
    let again = live.waiting(&bob, "folders")["shareId"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(live.give_up(&bob, &again), StatusCode::NO_CONTENT);
    closed("declined");
    assert_eq!(invitations(&c, &base, &bob)["folders"], json!([]));
    assert!(live.members(&alice, &access).is_empty());
}

#[test]
fn file_invitation() {
    let Ok(base) = std::env::var("KUTUP_LIVE_SERVER") else {
        return;
    };
    let base = base.trim_end_matches('/').to_string();
    let c = client();
    let live = Live { c: &c, base: &base };
    let (alice, bob) = (register(&c, &base), register(&c, &base));
    let folder = create_folder(&c, &base, &alice);
    let file = seal_file(&folder, &uuid(), b"just this one");
    assert!(upload(&c, &base, &alice.token, &folder, &file)
        .status()
        .is_success());
    let status = bearer(
        c.post(format!("{base}/api/v1/drive/files/{}/share", file.id)),
        &alice.token,
    )
    .json(&json!({ "recipientAccountId": bob.id,
                   "shareEnvelope": file_share(&alice, &file.id, &file.key, 1, &bob),
                   "canEdit": true }))
    .send()
    .unwrap()
    .status();
    assert_eq!(status, StatusCode::NO_CONTENT);
    let access = format!("/drive/files/{}/access", file.id);

    let invited = live.waiting(&bob, "files");
    assert_eq!(invited["file"]["id"], file.id.as_str());
    assert_eq!(invited["canEdit"], true);
    let share = invited["shareId"].as_str().unwrap().to_owned();
    let closed = |why: &str| {
        assert!(
            !live.lists(&bob, "/drive/shared-with-me", &file.id),
            "{why}"
        );
        let (read, _) = download(&c, &base, &bob.token, &file.id);
        assert!(read.is_client_error(), "{why}: {read}");
        let write = post_version(&c, &base, &bob.token, &file, b"changed").status();
        assert!(write.is_client_error(), "{why}: {write}");
    };
    closed("waiting");
    assert_eq!(live.members(&alice, &access), vec![(bob.id.clone(), true)]);
    assert!(!live.knows(&bob, &alice));

    assert_eq!(live.accept(&bob, &share), StatusCode::NO_CONTENT);
    assert!(live.lists(&bob, "/drive/shared-with-me", &file.id));
    assert_eq!(download(&c, &base, &bob.token, &file.id).0, StatusCode::OK);
    let write = post_version(&c, &base, &bob.token, &file, b"changed").status();
    assert!(write.is_success(), "an editor writes: {write}");
    assert_eq!(live.members(&alice, &access), vec![(bob.id.clone(), false)]);

    assert_eq!(live.give_up(&bob, &share), StatusCode::NO_CONTENT);
    closed("left");
    assert!(live.members(&alice, &access).is_empty());
}
