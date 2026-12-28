//! Live e2e for a link that opens the folders below its folder
//! (docs/plans/drive-shared-subfolders.md): the owner's copies of the folder
//! keys, the link's folder list, a file two levels down opened from the
//! link's key alone, and what cuts a folder off: the setting, a move out,
//! the trash.
//!
//! Gated on `KUTUP_LIVE_SERVER`:
//!   KUTUP_LIVE_SERVER=http://localhost:3000 \
//!     cargo test -p kutup-server --test link_subfolders_live -- --nocapture

use kutup_crypto::collection_epoch::CollectionEpochStatementV1;
use kutup_crypto::drive_envelope::{self, DriveEnvelopeContextV1, DriveEnvelopePurpose};
use reqwest::blocking::Client;
use reqwest::StatusCode;
use serde_json::{json, Value};

mod common;
use common::*;

fn parent_key(folder: &Folder, parent: &Folder) -> Value {
    json!({
        "id": folder.id,
        "parentId": parent.id,
        "keyEpoch": 1,
        "parentKeyEpoch": 1,
        "envelope": drive_envelope::seal_b64(&folder.key, &parent.key,
            DriveEnvelopeContextV1::parent_collection_key(&folder.id, &parent.id, 1, 1).unwrap()).unwrap(),
    })
}

fn put_keys(c: &Client, base: &str, token: &str, keys: Vec<Value>) -> (StatusCode, Value) {
    let r = bearer(
        c.put(format!("{base}/api/v1/drive/collections/parent-keys")),
        token,
    )
    .json(&json!({ "keys": keys }))
    .send()
    .unwrap();
    let status = r.status();
    (status, r.json().unwrap_or(Value::Null))
}

fn status(c: &Client, url: &str) -> StatusCode {
    c.get(url).send().unwrap().status()
}

#[test]
fn a_link_opens_the_folders_below_only_when_it_includes_them() {
    let Ok(base) = std::env::var("KUTUP_LIVE_SERVER") else {
        eprintln!("KUTUP_LIVE_SERVER not set; skipping");
        return;
    };
    let c = client();
    let owner = register(&c, &base);
    let stranger = register(&c, &base);
    let top = create_folder(&c, &base, &owner);
    let child = create_folder_in(&c, &base, &owner, Some(&top.id));
    let grandchild = create_folder_in(&c, &base, &owner, Some(&child.id));
    let beside = create_folder(&c, &base, &owner);
    let file = seal_file(&grandchild, &uuid(), b"two levels down");
    assert_eq!(
        upload(&c, &base, &owner.token, &grandchild, &file).status(),
        StatusCode::CREATED
    );

    // The copies: the owner's only, for a folder that is where it says.
    let keys = vec![parent_key(&child, &top), parent_key(&grandchild, &child)];
    let (_, body) = put_keys(&c, &base, &stranger.token, keys.clone());
    assert_eq!(body["stored"], 0, "someone else's folders");
    let (_, body) = put_keys(&c, &base, &owner.token, vec![parent_key(&child, &beside)]);
    assert_eq!(body["stored"], 0, "not its parent");
    let mut wrong = parent_key(&child, &top);
    wrong["envelope"] = parent_key(&grandchild, &child)["envelope"].clone();
    assert_eq!(
        put_keys(&c, &base, &owner.token, vec![wrong]).0,
        StatusCode::BAD_REQUEST,
        "another folder's envelope"
    );

    let mut secret = [0u8; 32];
    kutup_crypto::primitives::random(&mut secret);
    let link_id = uuid();
    let link = |target: &str, share_type: &str, id: &str| {
        bearer(
            c.post(format!("{base}/api/v1/drive/public-links")),
            &owner.token,
        )
        .json(&json!({
            "id": id,
            "shareType": share_type,
            "targetId": target,
            "includeSubfolders": true,
            "collectionKeyEnvelope": drive_envelope::seal_b64(&top.key, &secret,
                ctx(DriveEnvelopePurpose::PublicLinkCollectionKey, target, &owner.id)).unwrap(),
            "ownerLinkKeyEnvelope": owner_link_key(&secret, &owner, id),
        }))
        .send()
        .unwrap()
    };
    assert_eq!(
        link(&file.id, "file", &uuid()).status(),
        StatusCode::BAD_REQUEST,
        "a file has no subfolders"
    );
    let created = link(&top.id, "collection", &link_id);
    assert_eq!(created.status(), StatusCode::CREATED);
    let created: Value = created.json().unwrap();
    let url = format!(
        "{base}/api/v1/drive/public-links/{}",
        created["token"].as_str().unwrap()
    );
    let json_of = |path: &str| -> Value {
        c.get(format!("{url}{path}"))
            .send()
            .unwrap()
            .json()
            .unwrap()
    };
    assert_eq!(json_of("")["includeSubfolders"], true);
    // Nothing is listed until the owner's client has written the copies.
    assert_eq!(json_of("/folders"), json!([]));
    let (code, body) = put_keys(&c, &base, &owner.token, keys);
    assert_eq!((code, &body["stored"]), (StatusCode::OK, &json!(2)));

    // From the link's key alone, down to the file.
    let folders = json_of("/folders");
    assert_eq!(folders.as_array().unwrap().len(), 2);
    let mut key = top.key;
    let mut at = top.id.clone();
    for expected in [&child, &grandchild] {
        let row = folders
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["id"] == expected.id.as_str())
            .unwrap();
        assert_eq!(row["parentId"], at.as_str());
        let opened = drive_envelope::open_b64(
            row["parentKeyEnvelope"].as_str().unwrap(),
            &key,
            DriveEnvelopeContextV1::parent_collection_key(&expected.id, &at, 1, 1).unwrap(),
        )
        .unwrap();
        key = opened.as_slice().try_into().unwrap();
        at = expected.id.clone();
        assert_eq!(key, expected.key);
    }
    let in_grandchild = format!("/files?folder={}", grandchild.id);
    let files = json_of(&in_grandchild);
    assert_eq!(files[0]["id"], file.id.as_str());
    assert_eq!(
        json_of(&format!("/epochs?folder={}", grandchild.id))
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let download = format!("{url}/files/{}/download", file.id);
    assert_eq!(status(&c, &download), StatusCode::OK);

    // A folder beside it is not the link's.
    let asks_beside = format!("{url}/files?folder={}", beside.id);
    assert_eq!(status(&c, &asks_beside), StatusCode::NOT_FOUND);

    // Off: the one folder again.
    let set = |on: bool, token: &str| {
        bearer(c.put(format!("{url}/subfolders")), token)
            .json(&json!({ "includeSubfolders": on }))
            .send()
            .unwrap()
            .status()
    };
    assert_eq!(set(false, &stranger.token), StatusCode::NOT_FOUND);
    assert_eq!(set(false, &owner.token), StatusCode::NO_CONTENT);
    assert_eq!(json_of("/folders"), json!([]));
    assert_eq!(
        status(&c, &format!("{url}{in_grandchild}")),
        StatusCode::NOT_FOUND
    );
    assert_eq!(status(&c, &download), StatusCode::FORBIDDEN);
    // Its viewers held the keys below: those folders wait for new ones, and
    // take nothing under the old.
    let due = |id: &str| -> bool {
        let rows: Value = bearer(
            c.get(format!("{base}/api/v1/drive/collections")),
            &owner.token,
        )
        .send()
        .unwrap()
        .json()
        .unwrap();
        let rows = rows.as_array().unwrap().clone();
        rows.iter().find(|f| f["id"] == id).unwrap()["rekeyDue"] == true
    };
    assert!(due(&child.id) && due(&grandchild.id));
    assert!(!due(&top.id) && !due(&beside.id));
    let late = seal_file(&grandchild, &uuid(), b"too early");
    assert_eq!(
        upload(&c, &base, &owner.token, &grandchild, &late).status(),
        StatusCode::CONFLICT
    );
    assert_eq!(
        post_version(&c, &base, &owner.token, &file, b"nor a version").status(),
        StatusCode::CONFLICT
    );
    assert_eq!(set(true, &owner.token), StatusCode::NO_CONTENT);
    assert_eq!(status(&c, &download), StatusCode::OK);

    // An operator's block covers what the link did: no new link further down,
    // and its owner doesn't shrink it.
    if let Ok(admin) = std::env::var("KUTUP_LIVE_ADMIN") {
        let (name, password) = admin.split_once(':').expect("name:password");
        let admin = admin_token(&c, &base, password, name);
        let block = format!("{base}/api/v1/admin/public-links/{link_id}/block");
        let blocked = bearer(c.post(&block), &admin)
            .json(&json!({ "reason": "abuse", "reference": "test" }))
            .send()
            .unwrap();
        assert_eq!(blocked.status(), StatusCode::NO_CONTENT);
        for (target, kind) in [(&child.id, "collection"), (&grandchild.id, "collection")] {
            let refused = link(target, kind, &uuid());
            assert_eq!(refused.status(), StatusCode::CONFLICT);
            assert_eq!(refused.json::<Value>().unwrap()["code"], "targetBlocked");
        }
        assert_eq!(set(false, &owner.token), StatusCode::NOT_FOUND);
        assert_eq!(status(&c, &download), StatusCode::GONE);
        let lifted = bearer(c.delete(&block), &admin).send().unwrap();
        assert_eq!(lifted.status(), StatusCode::NO_CONTENT);
        assert_eq!(status(&c, &download), StatusCode::OK);
    }

    // Moved out: gone from the link, and its old copy with it, so moving it
    // back lists nothing until the owner writes a new one.
    let move_child = |parent: &Folder| {
        bearer(
            c.post(format!("{base}/api/v1/drive/collections/{}/move", child.id)),
            &owner.token,
        )
        .json(&json!({
            "parentCollectionId": parent.id,
            "nameHash": test_name_hash(&uuid()),
        }))
        .send()
        .unwrap()
        .status()
    };
    assert_eq!(move_child(&beside), StatusCode::NO_CONTENT);
    assert_eq!(json_of("/folders"), json!([]));
    assert_eq!(status(&c, &download), StatusCode::FORBIDDEN);
    assert_eq!(move_child(&top), StatusCode::NO_CONTENT);
    let listed = json_of("/folders");
    assert!(!listed
        .as_array()
        .unwrap()
        .iter()
        .any(|f| f["id"] == child.id.as_str()));
    let (_, body) = put_keys(&c, &base, &owner.token, vec![parent_key(&child, &top)]);
    assert_eq!(body["stored"], 0, "not before its new key");
    // The new key, as the owner's client makes it.
    let mut key = [0u8; 32];
    kutup_crypto::primitives::random(&mut key);
    let before: Value = bearer(
        c.get(format!("{base}/api/v1/drive/collections/{}", child.id)),
        &owner.token,
    )
    .send()
    .unwrap()
    .json()
    .unwrap();
    let at = |purpose, revision| {
        DriveEnvelopeContextV1::new(purpose, 2, revision, &child.id, &owner.id).unwrap()
    };
    let rotated = bearer(
        c.post(format!(
            "{base}/api/v1/drive/collections/{}/rotate",
            child.id
        )),
        &owner.token,
    )
    .json(&json!({
        "fromEpoch": 1,
        "epochStatement": CollectionEpochStatementV1::create(&child.id, &owner.id, 2,
            Some(before["epochStatementHash"].as_str().unwrap()), &key,
            owner.identity.authority_signing_key()).unwrap().encode_b64(),
        "ownerKeyEnvelope": owner_collection_key(&key, &owner, &child.id, 2),
        "previousKeyEnvelope": drive_envelope::seal_b64(&child.key, &key,
            at(DriveEnvelopePurpose::PreviousCollectionKey, 1)).unwrap(),
        "nameEnvelope": drive_envelope::seal_b64(b"Integrity", &key,
            at(DriveEnvelopePurpose::CollectionName, 2)).unwrap(),
    }))
    .send()
    .unwrap();
    assert_eq!(
        rotated.status(),
        StatusCode::OK,
        "{}",
        rotated.text().unwrap()
    );
    assert!(!due(&child.id));
    let fresh = json!({
        "id": child.id, "parentId": top.id, "keyEpoch": 2, "parentKeyEpoch": 1,
        "envelope": drive_envelope::seal_b64(&key, &top.key,
            DriveEnvelopeContextV1::parent_collection_key(&child.id, &top.id, 2, 1).unwrap()).unwrap(),
    });
    let (_, body) = put_keys(&c, &base, &owner.token, vec![fresh]);
    assert_eq!(body["stored"], 1);
    assert_eq!(json_of("/folders").as_array().unwrap().len(), 2);

    // In the trash: it and what is below it.
    let trashed = bearer(
        c.delete(format!("{base}/api/v1/drive/collections/{}", child.id)),
        &owner.token,
    )
    .send()
    .unwrap();
    assert!(trashed.status().is_success());
    assert_eq!(json_of("/folders"), json!([]));
    assert_ne!(status(&c, &download), StatusCode::OK);
    purge_accounts(&c, &base, &[&owner, &stranger]);
}
