//! Mail aliases (docs/plans/mail-aliases.md) against a live server with
//! `MAIL_ALIAS_DOMAIN`: made from an offered suffix with keys of their own;
//! looked up without telling whose they are; kept out of everything that
//! takes an account's own addresses; off, trash and deletion; and an address
//! never given out twice. Needs `KUTUP_LIVE_SERVER`.

use reqwest::blocking::{Client, Response};
use reqwest::StatusCode;
use serde_json::{json, Value};

use kutup_crypto::identity::{authority_key_id_from_public, incarnation_id_from_authority_public};
use kutup_crypto::mail_group::{verify_group_key_chain, GroupSigningKey};
use kutup_crypto::mail_key::{self, MailKeyEntryV1, MailKeyListV1, DEFAULT_FLAGS};

mod common;
use common::*;

fn get(c: &Client, base: &str, user: &User, path: &str) -> Response {
    bearer(c.get(format!("{base}/api/v1/{path}")), &user.token)
        .send()
        .unwrap()
}

fn code(r: Response) -> (StatusCode, String) {
    let status = r.status();
    let body: Value = r.json().unwrap_or(Value::Null);
    (status, body["code"].as_str().unwrap_or_default().to_owned())
}

fn options(c: &Client, base: &str, user: &User) -> Value {
    let r = get(c, base, user, "mail/aliases/options");
    assert_eq!(r.status(), StatusCode::OK, "is MAIL_ALIAS_DOMAIN set?");
    r.json().unwrap()
}

/// Gives `user`'s own address its key, as the Account app does.
fn key_own_address(c: &Client, base: &str, user: &User) {
    let addresses: Value = get(c, base, user, "mail/addresses").json().unwrap();
    let id = addresses[0]["id"].as_str().unwrap();
    let address = addresses[0]["address"].as_str().unwrap();
    let key = mail_key::generate_address_key(address, 1_790_000_000).unwrap();
    let envelope = mail_key::seal_address_key(
        &user.master_key,
        kutup_crypto::account_record::MasterKeyGeneration::FIRST,
        &user.binding,
        address,
        &key.secret_key,
    )
    .unwrap();
    let hex32 = |value: String| -> [u8; 32] { hex::decode(value).unwrap().try_into().unwrap() };
    let list = MailKeyListV1 {
        incarnation_id: hex32(user.identity.incarnation_id()),
        authority_key_id: hex32(user.identity.authority_key_id()),
        address: address.to_owned(),
        sequence: 1,
        previous_hash: None,
        issued_at: "2026-12-22T12:00:00Z".into(),
        keys: vec![MailKeyEntryV1::v4(
            key.fingerprint,
            key.sha256_fingerprint,
            true,
            DEFAULT_FLAGS,
        )],
    }
    .sign(user.identity.authority_signing_key())
    .unwrap();
    let r = bearer(
        c.post(format!("{base}/api/v1/mail/addresses/{id}/keys")),
        &user.token,
    )
    .json(&json!({
        "publicKey": b64(&key.public_key),
        "privateKeyEnvelope": b64(&envelope),
        "keyList": { "data": b64(&list.data), "signature": b64(&list.signature) },
    }))
    .send()
    .unwrap();
    assert_eq!(r.status(), StatusCode::OK);
}

/// The body that makes `prefix` with the first suffix `offered`, as Mail
/// does; its key list signed by `signer`.
fn body(user: &User, offered: &Value, prefix: &str, signer: &GroupSigningKey) -> (String, Value) {
    let suffix = &offered["suffixes"][0];
    let address = format!("{prefix}{}", suffix["text"].as_str().unwrap());
    let key = mail_key::generate_address_key(&address, 1_790_000_000).unwrap();
    let envelope = mail_key::seal_address_key(
        &user.master_key,
        kutup_crypto::account_record::MasterKeyGeneration::FIRST,
        &user.binding,
        &address,
        &key.secret_key,
    )
    .unwrap();
    let hex32 = |value: String| -> [u8; 32] { hex::decode(value).unwrap().try_into().unwrap() };
    let list = MailKeyListV1 {
        incarnation_id: hex32(incarnation_id_from_authority_public(&signer.public_key)),
        authority_key_id: hex32(authority_key_id_from_public(&signer.public_key)),
        address: address.clone(),
        sequence: 1,
        previous_hash: None,
        issued_at: "2026-12-22T12:00:00Z".into(),
        keys: vec![MailKeyEntryV1::v4(
            key.fingerprint,
            key.sha256_fingerprint,
            true,
            DEFAULT_FLAGS,
        )],
    }
    .sign(&signer.signing_key())
    .unwrap();
    let body = json!({
        "prefix": prefix,
        "signedSuffix": suffix["signed"],
        "publicKey": b64(&key.public_key),
        "privateKeyEnvelope": b64(&envelope),
        "signerPublicKey": b64(&signer.public_key),
        "keyList": { "data": b64(&list.data), "signature": b64(&list.signature) },
    });
    (address, body)
}

fn make(c: &Client, base: &str, user: &User, body: &Value) -> Response {
    bearer(c.post(format!("{base}/api/v1/mail/aliases")), &user.token)
        .json(body)
        .send()
        .unwrap()
}

fn change(c: &Client, base: &str, user: &User, id: &str, change: Value) -> Response {
    bearer(
        c.patch(format!("{base}/api/v1/mail/aliases/{id}")),
        &user.token,
    )
    .json(&change)
    .send()
    .unwrap()
}

fn delete(c: &Client, base: &str, user: &User, id: &str) -> Response {
    bearer(
        c.delete(format!("{base}/api/v1/mail/aliases/{id}")),
        &user.token,
    )
    .send()
    .unwrap()
}

#[test]
fn an_alias_is_made_looked_up_and_ended_without_naming_its_owner() {
    let Ok(base) = std::env::var("KUTUP_LIVE_SERVER") else {
        eprintln!("KUTUP_LIVE_SERVER not set; skipping");
        return;
    };
    let base = base.trim_end_matches('/').to_string();
    let c = client();
    let (ada, bob) = (register(&c, &base), register(&c, &base));
    let own = |user: &User| -> Value { get(&c, &base, user, "mail/addresses").json().unwrap() };
    key_own_address(&c, &base, &ada);
    let before = own(&ada);

    // Refused: a suffix offered to someone else or made up, a bad prefix,
    // and the account's own authority key as the signer.
    let offered = options(&c, &base, &ada);
    let signer = GroupSigningKey::generate();
    let (_, theirs) = body(&ada, &options(&c, &base, &bob), "shop", &signer);
    let refused = |name: &str| (StatusCode::BAD_REQUEST, name.to_string());
    assert_eq!(code(make(&c, &base, &ada, &theirs)), refused("aliasSuffix"));
    let (_, mut bad) = body(&ada, &offered, "shop", &signer);
    bad["prefix"] = json!("sh.op");
    assert_eq!(code(make(&c, &base, &ada, &bad)), refused("aliasPrefix"));
    let (address, mut good) = body(&ada, &offered, "shop", &signer);
    good["signerPublicKey"] = json!(b64(&ada
        .identity
        .authority_signing_key()
        .verifying_key()
        .to_array::<32>()));
    assert_eq!(
        make(&c, &base, &ada, &good).status(),
        StatusCode::BAD_REQUEST
    );
    good["signerPublicKey"] = json!(b64(&signer.public_key));

    let r = make(&c, &base, &ada, &good);
    assert_eq!(r.status(), StatusCode::CREATED, "{}", r.text().unwrap());
    let alias: Value = r.json().unwrap();
    let id = alias["id"].as_str().unwrap().to_string();
    assert_eq!(alias["address"], address.as_str());

    // Bob looks it up: keys that verify under the alias's own signer, and
    // nothing of Ada anywhere in the answer.
    let keys = format!("mail/keys?email={address}");
    let r = get(&c, &base, &bob, &keys);
    assert_eq!(r.status(), StatusCode::OK);
    let text = r.text().unwrap();
    for hers in [
        ada.id.clone(),
        ada.username.clone(),
        ada.binding.clone(),
        ada.identity.incarnation_id(),
        ada.identity.authority_key_id(),
        b64(&ada
            .identity
            .authority_signing_key()
            .verifying_key()
            .to_array::<32>()),
    ] {
        assert!(!text.contains(&hers), "the lookup names its owner: {hers}");
    }
    let found: Value = serde_json::from_str(&text).unwrap();
    assert!(found.get("accountId").is_none() && found.get("accountAuthorityPublicKey").is_none());
    let (data, signature) = (
        b64_decode(found["keyLists"][0]["data"].as_str().unwrap()),
        b64_decode(found["keyLists"][0]["signature"].as_str().unwrap()),
    );
    let chain = verify_group_key_chain(
        found["groupId"].as_str().unwrap(),
        &signer.public_key,
        &[(&data, &signature)],
        &[],
    )
    .unwrap();
    assert_eq!(chain.newest.address, address);
    // No other way from an address to its account answers for an alias: each
    // finds Ada by her real address, and the alias as one never made.
    let nowhere = format!("never.{address}");
    for path in [
        "mail/accounts?address=",
        "accounts/by-address/",
        "accounts/by-address/{}/renames",
    ] {
        let ask = |address: &str| {
            let path = match path.contains("{}") {
                true => path.replace("{}", address),
                false => format!("{path}{address}"),
            };
            let r = get(&c, &base, &bob, &path);
            (r.status(), r.text().unwrap())
        };
        assert_eq!(
            ask(&ada.account).0,
            StatusCode::OK,
            "{path} finds an account"
        );
        assert_eq!(ask(&address), ask(&nowhere), "{path}");
    }

    // Ada's own addresses, and so her default one, are as they were.
    assert_eq!(own(&ada), before);
    assert_eq!(options(&c, &base, &ada)["used"], 1);

    // Only hers to change; off or in the trash, it is no address at all.
    assert_eq!(
        change(&c, &base, &bob, &id, json!({ "enabled": false })).status(),
        StatusCode::NOT_FOUND
    );
    let nobody = get(&c, &base, &bob, &format!("mail/keys?email=never.{address}"));
    let nobody = (nobody.status(), nobody.text().unwrap());
    for (off, on) in [
        (json!({ "enabled": false }), json!({ "enabled": true })),
        (json!({ "trashed": true }), json!({ "trashed": false })),
    ] {
        assert_eq!(
            code(delete(&c, &base, &ada, &id)),
            (StatusCode::CONFLICT, "aliasNotTrashed".into())
        );
        assert_eq!(change(&c, &base, &ada, &id, off).status(), StatusCode::OK);
        let r = get(&c, &base, &bob, &keys);
        assert_eq!((r.status(), r.text().unwrap()), nobody, "as one never made");
        assert_eq!(change(&c, &base, &ada, &id, on).status(), StatusCode::OK);
        assert_eq!(get(&c, &base, &bob, &keys).status(), StatusCode::OK);
    }

    // Deleted for good: gone from the list, and the address never again,
    // even to its owner, or in another spelling.
    assert_eq!(
        change(&c, &base, &ada, &id, json!({ "trashed": true })).status(),
        StatusCode::OK
    );
    assert_eq!(
        delete(&c, &base, &ada, &id).status(),
        StatusCode::NO_CONTENT
    );
    assert_eq!(
        change(&c, &base, &ada, &id, json!({ "trashed": false })).status(),
        StatusCode::NOT_FOUND
    );
    let left: Vec<Value> = get(&c, &base, &ada, "mail/aliases").json().unwrap();
    assert!(left.is_empty());
    for prefix in ["shop", "sh-op"] {
        let (_, again) = body(&ada, &offered, prefix, &signer);
        assert_eq!(
            code(make(&c, &base, &ada, &again)),
            (StatusCode::CONFLICT, "aliasTaken".into())
        );
    }
    purge_accounts(&c, &base, &[&ada, &bob]);
}
