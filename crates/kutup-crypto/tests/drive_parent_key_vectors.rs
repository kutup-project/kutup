//! `vectors/drive-parent-key-v1.json`: a folder's key under its parent
//! folder's key (docs/plans/drive-shared-subfolders.md). The browser opens
//! the same file (frontend/packages/crypto/src/folderTree.test.ts).

use base64::Engine as _;
use kutup_crypto::drive_envelope::{open_b64, DriveEnvelopeContextV1};

const VECTOR: &str = include_str!("vectors/drive-parent-key-v1.json");

#[test]
fn the_fixed_parent_key_envelope_opens() {
    let v: serde_json::Value = serde_json::from_str(VECTOR).unwrap();
    let text = |name: &str| v[name].as_str().unwrap();
    let epoch = |name: &str| u32::try_from(v[name].as_u64().unwrap()).unwrap();
    let bytes = |name: &str| {
        base64::engine::general_purpose::STANDARD
            .decode(text(name))
            .unwrap()
    };
    let context = DriveEnvelopeContextV1::parent_collection_key(
        text("folderId"),
        text("parentFolderId"),
        epoch("folderEpoch"),
        epoch("parentEpoch"),
    )
    .unwrap();
    let parent_key = bytes("parentKey");
    assert_eq!(
        open_b64(text("envelope"), &parent_key, context).unwrap(),
        bytes("folderKey")
    );
    assert!(open_b64(text("envelope"), &bytes("folderKey"), context).is_err());
}
