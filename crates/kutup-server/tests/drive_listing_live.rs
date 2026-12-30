//! Live e2e for `GET /api/v1/drive/files`: every file in the folders an
//! account owns or has been given, in one request, and nothing else.
//!
//! Gated on `KUTUP_LIVE_SERVER`:
//!   KUTUP_LIVE_SERVER=http://localhost:3000 \
//!     cargo test -p kutup-server --test drive_listing_live -- --nocapture

use reqwest::blocking::Client;
use serde_json::Value;

mod common;
use common::*;

fn all_files(c: &Client, base: &str, user: &User) -> Vec<String> {
    let rows: Vec<Value> = bearer(c.get(format!("{base}/api/v1/drive/files")), &user.token)
        .send()
        .unwrap()
        .json()
        .unwrap();
    rows.iter()
        .map(|r| r["id"].as_str().unwrap().to_string())
        .collect()
}

#[test]
fn one_listing_of_every_readable_folder() {
    let Ok(base) = std::env::var("KUTUP_LIVE_SERVER") else {
        eprintln!("KUTUP_LIVE_SERVER unset; skipping");
        return;
    };
    let c = crate::common::client();
    let owner = register(&c, &base);
    let friend = register(&c, &base);
    let stranger = register(&c, &base);

    let a = create_folder(&c, &base, &owner);
    let b = create_folder_in(&c, &base, &owner, Some(&a.id));
    let in_a = seal_file(&a, &uuid(), b"a");
    let in_b = seal_file(&b, &uuid(), b"b");
    let trashed = seal_file(&a, &uuid(), b"gone");
    for (folder, file) in [(&a, &in_a), (&b, &in_b), (&a, &trashed)] {
        assert!(upload(&c, &base, &owner.token, folder, file)
            .status()
            .is_success());
    }
    let r = bearer(
        c.delete(format!("{base}/api/v1/drive/files/{}", trashed.id)),
        &owner.token,
    )
    .send()
    .unwrap();
    assert!(r.status().is_success());

    // A folder of the friend's, shared with the owner.
    let theirs = create_folder(&c, &base, &friend);
    let shared_file = seal_file(&theirs, &uuid(), b"shared");
    assert!(upload(&c, &base, &friend.token, &theirs, &shared_file)
        .status()
        .is_success());
    share(&c, &base, &friend, &theirs, &owner, false);

    let mut seen = all_files(&c, &base, &owner);
    seen.sort();
    let mut expected = vec![in_a.id.clone(), in_b.id.clone(), shared_file.id.clone()];
    expected.sort();
    assert_eq!(seen, expected);

    // Each row is what the folder's own listing gives.
    let rows: Vec<Value> = bearer(c.get(format!("{base}/api/v1/drive/files")), &owner.token)
        .send()
        .unwrap()
        .json()
        .unwrap();
    let row = rows.iter().find(|r| r["id"] == in_b.id).unwrap();
    assert_eq!(row["collectionId"], b.id);
    assert_eq!(row["fileKeyEnvelope"], in_b.file_key_envelope);

    // The friend sees only their own; a stranger nothing.
    assert_eq!(all_files(&c, &base, &friend), vec![shared_file.id.clone()]);
    assert!(all_files(&c, &base, &stranger).is_empty());
    let r = c.get(format!("{base}/api/v1/drive/files")).send().unwrap();
    assert_eq!(r.status(), reqwest::StatusCode::UNAUTHORIZED);
}

/// One list, asked again with the tag it came with: its status and tag.
fn ask_again(c: &Client, url: &str, token: &str, tag: Option<&str>) -> (u16, String) {
    let mut request = bearer(c.get(url), token);
    if let Some(tag) = tag {
        request = request.header("If-None-Match", tag);
    }
    let answer = request.send().unwrap();
    let status = answer.status().as_u16();
    let tag = answer.headers()["etag"].to_str().unwrap().to_string();
    let body = answer.bytes().unwrap();
    assert_eq!(status == 304, body.is_empty(), "only a 304 has no body");
    (status, tag)
}

/// What an open folder polls (docs/plans/drive-live-updates.md): unchanged
/// lists cost no body, and what somebody else does shows in both lists.
#[test]
fn an_unchanged_list_is_answered_304_and_a_changed_one_whole() {
    let Ok(base) = std::env::var("KUTUP_LIVE_SERVER") else {
        eprintln!("KUTUP_LIVE_SERVER unset; skipping");
        return;
    };
    let c = crate::common::client();
    let owner = register(&c, &base);
    let friend = register(&c, &base);
    let folder = create_folder(&c, &base, &owner);
    share(&c, &base, &owner, &folder, &friend, true);
    let files = format!("{base}/api/v1/drive/collections/{}/files", folder.id);
    let folders = format!("{base}/api/v1/drive/collections?below=true");

    let (status, files_tag) = ask_again(&c, &files, &friend.token, None);
    assert_eq!(status, 200);
    let (_, folders_tag) = ask_again(&c, &folders, &friend.token, None);
    assert_eq!(
        ask_again(&c, &files, &friend.token, Some(&files_tag)),
        (304, files_tag.clone())
    );
    assert_eq!(
        ask_again(&c, &folders, &friend.token, Some(&folders_tag)),
        (304, folders_tag.clone())
    );

    // The owner puts a file in: the friend's lists changed.
    let file = seal_file(&folder, &uuid(), b"new");
    assert!(upload(&c, &base, &owner.token, &folder, &file)
        .status()
        .is_success());
    let (status, with_file) = ask_again(&c, &files, &friend.token, Some(&files_tag));
    assert_eq!(status, 200);
    let (status, _) = ask_again(&c, &folders, &friend.token, Some(&folders_tag));
    assert_eq!(status, 200, "the folder's own date moved");

    // And takes it out again.
    assert!(bearer(
        c.delete(format!("{base}/api/v1/drive/files/{}", file.id)),
        &owner.token
    )
    .send()
    .unwrap()
    .status()
    .is_success());
    let (status, emptied) = ask_again(&c, &files, &friend.token, Some(&with_file));
    assert_eq!((status, emptied), (200, files_tag));
}
