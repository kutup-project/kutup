//! Live e2e for a share that covers the folders below the shared one
//! (docs/plans/drive-shared-subfolders.md, slice 2): what each right allows
//! there, the listing its recipient opens the tree from, a quota over the
//! whole tree, two shares over one folder, and what ends it: the setting, a
//! move out, a removal, the trash.
//!
//! Gated on `KUTUP_LIVE_SERVER`:
//!   KUTUP_LIVE_SERVER=http://localhost:3000 \
//!     cargo test -p kutup-server --test share_subfolders_live -- --nocapture

use kutup_crypto::collection_epoch::CollectionEpochStatementV1;
use kutup_crypto::drive_envelope::{self, DriveEnvelopeContextV1, DriveEnvelopePurpose};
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
    fn get(&self, token: &str, path: &str) -> (StatusCode, Value) {
        let r = bearer(
            self.c.get(format!("{}/api/v1/drive{path}", self.base)),
            token,
        )
        .send()
        .unwrap();
        (r.status(), r.json().unwrap_or(Value::Null))
    }

    /// The folder's row in the listing that has those below shared ones.
    fn row(&self, token: &str, id: &str) -> Option<Value> {
        let (_, rows) = self.get(token, "/collections?below=true");
        rows.as_array()
            .unwrap()
            .iter()
            .find(|f| f["id"] == id)
            .cloned()
    }

    fn files_status(&self, token: &str, folder: &Folder) -> StatusCode {
        self.get(token, &format!("/collections/{}/files", folder.id))
            .0
    }

    fn put(&self, token: &str, folder: &Folder, plain: &[u8]) -> (StatusCode, Sealed) {
        let file = seal_file(folder, &uuid(), plain);
        (
            upload(self.c, self.base, token, folder, &file).status(),
            file,
        )
    }

    fn move_under(&self, owner: &User, folder: &Folder, parent: &Folder) -> StatusCode {
        bearer(
            self.c.post(format!(
                "{}/api/v1/drive/collections/{}/move",
                self.base, folder.id
            )),
            &owner.token,
        )
        .json(&json!({ "parentCollectionId": parent.id, "nameHash": test_name_hash(&uuid()) }))
        .send()
        .unwrap()
        .status()
    }

    /// A new key for `folder` (at its first), shared with nobody but `removed`,
    /// who lose it.
    fn rotate(&self, owner: &User, folder: &Folder, removed: &[&User]) -> StatusCode {
        let mut key = [0u8; 32];
        kutup_crypto::primitives::random(&mut key);
        let (_, before) = self.get(&owner.token, &format!("/collections/{}", folder.id));
        let at = |purpose, revision| {
            DriveEnvelopeContextV1::new(purpose, 2, revision, &folder.id, &owner.id).unwrap()
        };
        bearer(
            self.c.post(format!(
                "{}/api/v1/drive/collections/{}/rotate",
                self.base, folder.id
            )),
            &owner.token,
        )
        .json(&json!({
            "fromEpoch": 1,
            "epochStatement": CollectionEpochStatementV1::create(&folder.id, &owner.id, 2,
                Some(before["epochStatementHash"].as_str().unwrap()), &key,
                owner.identity.authority_signing_key()).unwrap().encode_b64(),
            "ownerKeyEnvelope": owner_collection_key(&key, owner, &folder.id, 2),
            "previousKeyEnvelope": drive_envelope::seal_b64(&folder.key, &key,
                at(DriveEnvelopePurpose::PreviousCollectionKey, 1)).unwrap(),
            "nameEnvelope": drive_envelope::seal_b64(b"Integrity", &key,
                at(DriveEnvelopePurpose::CollectionName, 2)).unwrap(),
            "removed": {
                "members": removed.iter().map(|u| u.id.clone()).collect::<Vec<_>>(),
                "publicLinks": [],
                "federatedShares": [],
            },
        }))
        .send()
        .unwrap()
        .status()
    }
}

#[test]
fn a_share_covers_the_folders_below_only_when_it_includes_them() {
    let Ok(base) = std::env::var("KUTUP_LIVE_SERVER") else {
        eprintln!("KUTUP_LIVE_SERVER not set; skipping");
        return;
    };
    let c = client();
    let live = Live { c: &c, base: &base };
    let owner = register(&c, &base);
    let bob = register(&c, &base);
    let carol = register(&c, &base);
    let top = create_folder(&c, &base, &owner);
    let child = create_folder_in(&c, &base, &owner, Some(&top.id));
    let grandchild = create_folder_in(&c, &base, &owner, Some(&child.id));
    let beside = create_folder(&c, &base, &owner);
    let (stored, file) = live.put(&owner.token, &grandchild, b"two levels down");
    assert_eq!(stored, StatusCode::CREATED);

    // As shares were: the one folder.
    share(&c, &base, &owner, &top, &bob, false);
    assert_eq!(live.files_status(&bob.token, &top), StatusCode::OK);
    assert_eq!(live.files_status(&bob.token, &child), StatusCode::FORBIDDEN);
    assert_ne!(download(&c, &base, &bob.token, &file.id).0, StatusCode::OK);

    // Including them, only for a client that asks. One is listed closed until
    // the owner's copy of its key is there: a client must not take it for gone.
    let include = |more: Value| share_with(&c, &base, &owner, &top, &bob, more);
    assert_eq!(
        include(json!({ "includeSubfolders": true })),
        StatusCode::CREATED
    );
    let closed = live.row(&bob.token, &child.id).expect("listed, closed");
    assert!(closed.get("parentKeyEnvelope").is_none_or(Value::is_null));
    assert!(closed.get("namedShareEnvelope").is_none_or(Value::is_null));
    let (_, body) = put_keys(
        &c,
        &base,
        &owner.token,
        vec![parent_key(&child, &top), parent_key(&grandchild, &child)],
    );
    assert_eq!(body["stored"], 2);
    let (_, plain) = live.get(&bob.token, "/collections");
    assert!(!plain
        .as_array()
        .unwrap()
        .iter()
        .any(|f| f["id"] == child.id.as_str()));
    let row = live.row(&bob.token, &grandchild.id).unwrap();
    assert_eq!(row["parentCollectionId"], child.id.as_str());
    assert_eq!(
        (&row["canUpload"], &row["canDelete"], &row["isShared"]),
        (&json!(false), &json!(false), &json!(true))
    );
    assert!(row.get("namedShareEnvelope").is_none_or(Value::is_null));
    let opened = drive_envelope::open_b64(
        row["parentKeyEnvelope"].as_str().unwrap(),
        &child.key,
        DriveEnvelopeContextV1::parent_collection_key(&grandchild.id, &child.id, 1, 1).unwrap(),
    )
    .unwrap();
    assert_eq!(&opened[..], &grandchild.key[..]);
    assert!(live.row(&bob.token, &beside.id).is_none());
    assert!(live.row(&carol.token, &child.id).is_none());
    let (one, _) = live.get(&bob.token, &format!("/collections/{}", child.id));
    assert_eq!(one, StatusCode::OK);

    // Reading only, all the way down.
    let has = |token: &str, path: &str| {
        let (_, rows) = live.get(token, path);
        rows.as_array()
            .unwrap()
            .iter()
            .any(|f| f["id"] == file.id.as_str())
    };
    assert!(has(&bob.token, "/files?below=true"));
    assert!(!has(&bob.token, "/files"));
    assert_eq!(download(&c, &base, &bob.token, &file.id).0, StatusCode::OK);
    assert_ne!(
        download(&c, &base, &carol.token, &file.id).0,
        StatusCode::OK
    );
    assert_eq!(
        live.files_status(&bob.token, &beside),
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        live.put(&bob.token, &grandchild, b"no").0,
        StatusCode::FORBIDDEN
    );
    assert_eq!(
        post_version(&c, &base, &bob.token, &file, b"no").status(),
        StatusCode::FORBIDDEN
    );

    // New rights without a word on subfolders keep them included.
    assert_eq!(include(json!({ "canUpload": true })), StatusCode::CREATED);
    let (added, mine) = live.put(&bob.token, &grandchild, b"from Bob");
    assert_eq!(added, StatusCode::CREATED);
    assert!(post_version(&c, &base, &bob.token, &file, b"edited")
        .status()
        .is_success());
    let delete = |id: &str| {
        bearer(
            c.delete(format!("{base}/api/v1/drive/files/{id}")),
            &bob.token,
        )
        .send()
        .unwrap()
        .status()
    };
    assert_eq!(delete(&mine.id), StatusCode::FORBIDDEN);
    assert_eq!(
        include(json!({ "canUpload": true, "canDelete": true })),
        StatusCode::CREATED
    );
    assert_eq!(delete(&file.id), StatusCode::FORBIDDEN, "not his");
    assert!(delete(&mine.id).is_success());

    // The quota is over the whole tree.
    let (_, first) = live.put(&bob.token, &child, &[7u8; 4000]);
    let quota = first.blob.len() as i64 * 2 + 20_000;
    assert_eq!(
        include(json!({ "canUpload": true, "uploadQuotaBytes": quota })),
        StatusCode::CREATED
    );
    assert_eq!(
        live.put(&bob.token, &grandchild, &[7u8; 100]).0,
        StatusCode::CREATED
    );
    assert_eq!(
        live.put(&bob.token, &top, &vec![7u8; quota as usize]).0,
        StatusCode::PAYLOAD_TOO_LARGE
    );
    let used = live.row(&bob.token, &top.id).unwrap()["uploadUsedBytes"]
        .as_i64()
        .unwrap();
    assert!(used >= first.blob.len() as i64, "counts below: {used}");

    // Two shares over one folder: the wider right, only where it reaches.
    assert_eq!(include(json!({})), StatusCode::CREATED);
    share(&c, &base, &owner, &child, &bob, true);
    assert_eq!(live.row(&bob.token, &child.id).unwrap()["canUpload"], true);
    assert_eq!(
        live.row(&bob.token, &grandchild.id).unwrap()["canUpload"],
        false
    );
    assert_eq!(
        live.put(&bob.token, &child, b"wider").0,
        StatusCode::CREATED
    );
    assert_eq!(
        live.put(&bob.token, &grandchild, b"not here").0,
        StatusCode::FORBIDDEN
    );

    // The owner sees who reaches a folder from above; nobody else asks.
    let (_, access) = live.get(
        &owner.token,
        &format!("/collections/{}/access", grandchild.id),
    );
    assert_eq!(access["members"], json!([]));
    assert_eq!(access["above"].as_array().unwrap().len(), 1, "{access}");
    assert_eq!(access["above"][0]["folderId"], top.id.as_str());
    assert_eq!(
        access["above"][0]["members"][0]["accountId"],
        bob.id.as_str()
    );
    let (_, access) = live.get(&owner.token, &format!("/collections/{}/access", top.id));
    assert_eq!(access["members"][0]["includeSubfolders"], true);
    assert_eq!(access["above"], json!([]));

    // Off: what is below closes and waits for new keys; his own share of the
    // child stays.
    let due = |folder: &Folder| live.row(&owner.token, &folder.id).unwrap()["rekeyDue"] == true;
    assert!(!due(&child));
    assert_eq!(
        include(json!({ "includeSubfolders": false })),
        StatusCode::CREATED
    );
    assert!(due(&child) && due(&grandchild) && !due(&top));
    assert_eq!(
        live.files_status(&bob.token, &grandchild),
        StatusCode::FORBIDDEN
    );
    assert_eq!(live.files_status(&bob.token, &child), StatusCode::OK);
    assert_eq!(
        live.put(&owner.token, &grandchild, b"too early").0,
        StatusCode::CONFLICT
    );

    purge_accounts(&c, &base, &[&owner, &bob, &carol]);
}

#[test]
fn a_move_out_a_removal_and_the_trash_end_it() {
    let Ok(base) = std::env::var("KUTUP_LIVE_SERVER") else {
        eprintln!("KUTUP_LIVE_SERVER not set; skipping");
        return;
    };
    let c = client();
    let live = Live { c: &c, base: &base };
    let owner = register(&c, &base);
    let bob = register(&c, &base);
    let top = create_folder(&c, &base, &owner);
    let moved = create_folder_in(&c, &base, &owner, Some(&top.id));
    let below = create_folder_in(&c, &base, &owner, Some(&moved.id));
    let kept = create_folder_in(&c, &base, &owner, Some(&top.id));
    let binned = create_folder_in(&c, &base, &owner, Some(&top.id));
    let beside = create_folder(&c, &base, &owner);
    assert_eq!(
        share_with(
            &c,
            &base,
            &owner,
            &top,
            &bob,
            json!({ "canUpload": true, "includeSubfolders": true })
        ),
        StatusCode::CREATED
    );
    let due = |folder: &Folder| live.row(&owner.token, &folder.id).unwrap()["rekeyDue"] == true;
    let open = |folder: &Folder| live.files_status(&bob.token, folder);

    // Within the shared folder nothing changes; out of it, it closes.
    assert_eq!(
        live.move_under(&owner, &below, &kept),
        StatusCode::NO_CONTENT
    );
    assert!(!due(&below));
    assert_eq!(open(&below), StatusCode::OK);
    assert_eq!(
        live.move_under(&owner, &below, &moved),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        live.move_under(&owner, &moved, &beside),
        StatusCode::NO_CONTENT
    );
    assert!(due(&moved) && due(&below) && !due(&beside) && !due(&kept));
    assert_eq!(open(&moved), StatusCode::FORBIDDEN);
    assert_eq!(open(&below), StatusCode::FORBIDDEN);
    assert_eq!(
        live.put(&bob.token, &below, b"gone").0,
        StatusCode::FORBIDDEN
    );

    let trashed = bearer(
        c.delete(format!("{base}/api/v1/drive/collections/{}", binned.id)),
        &owner.token,
    )
    .send()
    .unwrap();
    assert!(trashed.status().is_success());
    assert_eq!(open(&binned), StatusCode::FORBIDDEN);

    // Removed from the shared folder: from all of it at once.
    assert_eq!(open(&kept), StatusCode::OK);
    assert_eq!(live.rotate(&owner, &top, &[&bob]), StatusCode::OK);
    assert_eq!(open(&top), StatusCode::FORBIDDEN);
    assert_eq!(open(&kept), StatusCode::FORBIDDEN);
    assert!(due(&kept) && !due(&top));
    assert_eq!(
        live.put(&owner.token, &kept, b"too early").0,
        StatusCode::CONFLICT
    );
    assert_eq!(live.rotate(&owner, &kept, &[]), StatusCode::OK);
    assert!(!due(&kept));

    purge_accounts(&c, &base, &[&owner, &bob]);
}
