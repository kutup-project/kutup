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
fn key_own_address(c: &Client, base: &str, user: &User) -> Keys {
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
    Keys {
        address: address.to_owned(),
        public: key.public_key,
        secret: key.secret_key.to_vec(),
    }
}

struct Keys {
    address: String,
    public: Vec<u8>,
    secret: Vec<u8>,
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

    // Outside programs find its key at its own domain, and only there.
    let (local, domain) = address.split_once('@').unwrap();
    let wkd = |host: &str, path: String| {
        let hash = wkd_hash(local);
        let r = c
            .get(format!(
                "{base}/.well-known/openpgpkey/{path}hu/{hash}?l={local}"
            ))
            .header("host", host)
            .send()
            .unwrap();
        (r.status(), r.bytes().unwrap().to_vec())
    };
    let published = b64_decode(found["keys"][0]["publicKey"].as_str().unwrap());
    assert_eq!(
        wkd(domain, String::new()),
        (StatusCode::OK, published.clone())
    );
    assert_eq!(
        wkd("openpgpkey.example", format!("{domain}/")),
        (StatusCode::OK, published)
    );
    let own_domain = ada.account.split_once('@').unwrap().1;
    assert_eq!(wkd(own_domain, String::new()).0, StatusCode::NOT_FOUND);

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

/// Bob's message to `to`, end to end, as Mail sends it: the send's answer.
fn write(
    c: &Client,
    base: &str,
    bob: (&User, &Keys),
    to: (&str, &[u8]),
    subject: &str,
) -> Response {
    let (user, keys) = bob;
    let domain = keys.address.split_once('@').unwrap().1;
    let message_id = format!("{}@{domain}", uuid::Uuid::new_v4());
    let mime = format!(
        "From: <{}>\r\nTo: <{}>\r\nSubject: {subject}\r\nMessage-ID: <{message_id}>\r\n\
         MIME-Version: 1.0\r\nContent-Type: text/plain\r\n\r\nMerhaba.\r\n",
        keys.address, to.0
    );
    let split =
        mail_key::encrypt_split(&[&keys.public, to.1], &keys.secret, mime.as_bytes()).unwrap();
    let meta = json!({
        "subject": subject,
        "to": [{ "address": to.0 }],
        "messageId": message_id,
        "keyPackets": { "self": b64(&split.key_packets[0]), to.0: b64(&split.key_packets[1]) },
    });
    let part = |bytes: Vec<u8>, name: &str| {
        reqwest::blocking::multipart::Part::bytes(bytes).file_name(name.to_owned())
    };
    let form = reqwest::blocking::multipart::Form::new()
        .part("meta", part(serde_json::to_vec(&meta).unwrap(), "meta"))
        .part("data", part(split.data_packet.clone(), "data"));
    bearer(c.post(format!("{base}/api/v1/mail/send")), &user.token)
        .multipart(form)
        .send()
        .unwrap()
}

fn inbox(c: &Client, base: &str, user: &User) -> Vec<Value> {
    let page: Value = get(c, base, user, "mail/messages?folder=inbox")
        .json()
        .unwrap();
    page["messages"].as_array().unwrap().clone()
}

/// What `find` finds in the inbox within 20 seconds.
fn arrives(c: &Client, base: &str, user: &User, find: impl Fn(&Value) -> bool) -> Value {
    for _ in 0..100 {
        if let Some(found) = inbox(c, base, user).into_iter().find(|m| find(m)) {
            return found;
        }
        std::thread::sleep(std::time::Duration::from_millis(200));
    }
    panic!("nothing arrived: {:?}", inbox(c, base, user));
}

#[test]
fn an_alias_receives_blocks_a_contact_and_never_answers_by_itself() {
    let Ok(base) = std::env::var("KUTUP_LIVE_SERVER") else {
        eprintln!("KUTUP_LIVE_SERVER not set; skipping");
        return;
    };
    let base = base.trim_end_matches('/').to_string();
    let c = client();
    let (ada, bob) = (register(&c, &base), register(&c, &base));
    let adas = key_own_address(&c, &base, &ada);
    let bobs = key_own_address(&c, &base, &bob);
    let from_bob = (&bob, &bobs);
    let (address, new) = body(
        &ada,
        &options(&c, &base, &ada),
        "shop",
        &GroupSigningKey::generate(),
    );
    let key = b64_decode(new["publicKey"].as_str().unwrap());
    let alias: Value = make(&c, &base, &ada, &new).json().unwrap();
    let id = alias["id"].as_str().unwrap().to_string();
    let to_alias = (address.as_str(), key.as_slice());
    let counts = || -> (i64, i64) {
        let all: Vec<Value> = get(&c, &base, &ada, "mail/aliases").json().unwrap();
        (
            all[0]["received"].as_i64().unwrap(),
            all[0]["blocked"].as_i64().unwrap(),
        )
    };

    // Ada is away: her auto-reply goes from her real address.
    let r = bearer(c.put(format!("{base}/api/v1/mail/auto-reply")), &ada.token)
        .json(
            &json!({ "enabled": true, "repeat": "permanent", "zone": "Europe/Istanbul",
                       "messageHtml": "<p>Away.</p>", "messageText": "Away." }),
        )
        .send()
        .unwrap();
    assert!(r.status().is_success(), "{}", r.text().unwrap());

    // Bob writes to the alias: end to end, into Ada's inbox, opened with the
    // alias's key; Bob is its contact.
    let r = write(&c, &base, from_bob, to_alias, "to the alias");
    assert_eq!(r.status(), StatusCode::OK, "{}", r.text().unwrap());
    let got = arrives(&c, &base, &ada, |m| m["subject"] == "to the alias");
    assert_eq!(got["protection"], "endToEnd");
    assert_eq!(got["to"][0]["address"], address.as_str());
    assert_eq!(counts(), (1, 0));
    let contacts = format!("mail/aliases/{id}/contacts");
    let known: Vec<Value> = get(&c, &base, &ada, &contacts).json().unwrap();
    assert_eq!(known.len(), 1);
    assert_eq!(
        (&known[0]["address"], &known[0]["received"]),
        (&json!(bobs.address), &json!(1))
    );
    assert_eq!(
        get(&c, &base, &bob, &contacts).status(),
        StatusCode::NOT_FOUND
    );

    // Then to her real address, which is answered: the one answer Bob gets.
    // The alias stayed silent, though it was written to first.
    assert_eq!(
        write(&c, &base, from_bob, (&adas.address, &adas.public), "to Ada").status(),
        StatusCode::OK
    );
    let answer = arrives(&c, &base, &bob, |_| true);
    assert_eq!(answer["from"]["address"], adas.address.as_str());
    assert!(
        answer["subject"].as_str().unwrap().contains("to Ada"),
        "{answer}"
    );
    assert_eq!(inbox(&c, &base, &bob).len(), 1);

    // Blocked on the alias: Bob is told nothing, nothing is stored, and it
    // is counted. His mail to her real address still comes.
    let block = |blocked: bool| {
        let r = bearer(c.put(format!("{base}/api/v1/{contacts}")), &ada.token)
            .json(&json!({ "address": bobs.address.to_uppercase(), "blocked": blocked }))
            .send()
            .unwrap();
        assert_eq!(r.status(), StatusCode::NO_CONTENT);
    };
    block(true);
    let r = write(&c, &base, from_bob, to_alias, "blocked");
    assert_eq!(r.status(), StatusCode::OK);
    assert_eq!(
        r.json::<Value>().unwrap()["recipients"][0]["status"],
        "delivered"
    );
    write(
        &c,
        &base,
        from_bob,
        (&adas.address, &adas.public),
        "to Ada again",
    );
    arrives(&c, &base, &ada, |m| m["subject"] == "to Ada again");
    assert!(inbox(&c, &base, &ada)
        .iter()
        .all(|m| m["subject"] != "blocked"));
    assert_eq!(counts(), (1, 1));
    block(false);
    write(&c, &base, from_bob, to_alias, "welcome back");
    arrives(&c, &base, &ada, |m| m["subject"] == "welcome back");
    assert_eq!(counts(), (2, 1));

    // Off: refused as an address that is not there.
    assert_eq!(
        change(&c, &base, &ada, &id, json!({ "enabled": false })).status(),
        StatusCode::OK
    );
    let refused = code(write(&c, &base, from_bob, to_alias, "off"));
    assert_eq!(
        refused,
        (StatusCode::UNPROCESSABLE_ENTITY, "unknownRecipient".into())
    );
    let never = format!("never.{address}");
    assert_eq!(
        code(write(&c, &base, from_bob, (&never, &key), "never")),
        refused
    );
    purge_accounts(&c, &base, &[&ada, &bob]);
}

#[test]
fn mail_from_an_alias_names_nobody_else() {
    let Ok(base) = std::env::var("KUTUP_LIVE_SERVER") else {
        eprintln!("KUTUP_LIVE_SERVER not set; skipping");
        return;
    };
    let base = base.trim_end_matches('/').to_string();
    let c = client();
    let (ada, bob) = (register(&c, &base), register(&c, &base));
    let adas = key_own_address(&c, &base, &ada);
    let bobs = key_own_address(&c, &base, &bob);
    let (address, new) = body(
        &ada,
        &options(&c, &base, &ada),
        "shop",
        &GroupSigningKey::generate(),
    );
    let alias: Value = make(&c, &base, &ada, &new).json().unwrap();
    let id = alias["id"].as_str().unwrap().to_string();
    let public = b64_decode(new["publicKey"].as_str().unwrap());
    // Its secret as Ada's browser opens it, under the master key.
    let key = &alias["keys"][0];
    let fingerprint: [u8; 20] = hex::decode(key["fingerprint"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    let secret = mail_key::open_address_key(
        &b64_decode(key["privateKeyEnvelope"].as_str().unwrap()),
        &ada.master_key,
        &ada.binding,
        &address,
        &fingerprint,
    )
    .unwrap();

    let part = |bytes: Vec<u8>, name: &str| {
        reqwest::blocking::multipart::Part::bytes(bytes).file_name(name.to_owned())
    };
    // From the alias to Bob, or (`outside`) to someone with no key, whose
    // copy the server reads; `field` one more header.
    let send = |domain: &str, outside: bool, field: &str| -> Response {
        let to = if outside {
            "eve@outside.test"
        } else {
            bobs.address.as_str()
        };
        let message_id = format!("{}@{domain}", uuid::Uuid::new_v4());
        let mime = format!(
            "From: <{address}>\r\nTo: <{to}>\r\n{field}Subject: from the alias\r\n\
             Message-ID: <{message_id}>\r\nMIME-Version: 1.0\r\n\
             Content-Type: text/plain\r\n\r\nMerhaba.\r\n"
        );
        let mut keys: Vec<&[u8]> = vec![&public];
        if !outside {
            keys.push(&bobs.public);
        }
        let split = mail_key::encrypt_split(&keys, &secret, mime.as_bytes()).unwrap();
        let mut packets = json!({ "self": b64(&split.key_packets[0]) });
        if !outside {
            packets[to] = json!(b64(&split.key_packets[1]));
        }
        let meta = json!({
            "subject": "from the alias",
            "to": [{ "address": to }],
            "messageId": message_id,
            "fromAddress": id,
            "keyPackets": packets,
        });
        let mut form = reqwest::blocking::multipart::Form::new()
            .part("meta", part(serde_json::to_vec(&meta).unwrap(), "meta"))
            .part("data", part(split.data_packet.clone(), "data"));
        if outside {
            form = form.part("mime", part(mime.into_bytes(), "mime"));
        }
        bearer(c.post(format!("{base}/api/v1/mail/send")), &ada.token)
            .multipart(form)
            .send()
            .unwrap()
    };
    let own_domain = adas.address.split_once('@').unwrap().1;
    let alias_domain = address.split_once('@').unwrap().1;

    // Refused: a Message-ID on the server's own domain, and a copy the
    // server can read whose headers name Ada. A clean one gets past that, to
    // this server's rule on outside mail.
    assert_eq!(
        send(own_domain, false, "").status(),
        StatusCode::BAD_REQUEST
    );
    let named = format!("Reply-To: <{}>\r\n", adas.address.to_uppercase());
    assert_eq!(
        code(send(alias_domain, true, &named)),
        (StatusCode::UNPROCESSABLE_ENTITY, "aliasNamesOwner".into())
    );
    assert_eq!(code(send(alias_domain, true, "")).1, "outsideSendingOff");

    let r = send(alias_domain, false, "");
    assert_eq!(r.status(), StatusCode::OK, "{}", r.text().unwrap());
    let own: Value = r.json().unwrap();
    assert_eq!(own["message"]["aliasAddress"], address.as_str());
    let got = arrives(&c, &base, &bob, |m| m["subject"] == "from the alias");
    let message = get(
        &c,
        &base,
        &bob,
        &format!("mail/messages/{}/content", got["id"].as_str().unwrap()),
    )
    .bytes()
    .unwrap();
    let opened = mail_key::decrypt(&bobs.secret, &message, Some(&public)).unwrap();
    assert!(
        opened.signed && opened.verified,
        "signed by the alias's key"
    );
    // Neither what Bob is told about it, nor what he opens, has Ada in it.
    let seen = got.to_string() + &String::from_utf8_lossy(&opened.data);
    for hers in [
        &ada.username,
        &ada.id,
        &ada.binding,
        &adas.address,
        &ada.account,
    ] {
        assert!(!seen.contains(hers.as_str()), "it names its owner: {hers}");
    }
    assert_eq!(got["from"]["address"], address.as_str());
    assert!(
        got["aliasAddress"].is_null(),
        "whose alias it is, is Ada's to see"
    );
    let listed: Vec<Value> = get(&c, &base, &ada, "mail/aliases").json().unwrap();
    assert_eq!(listed[0]["sent"], 1);
    let known: Vec<Value> = get(&c, &base, &ada, &format!("mail/aliases/{id}/contacts"))
        .json()
        .unwrap();
    assert_eq!(
        (&known[0]["address"], &known[0]["sent"]),
        (&json!(bobs.address), &json!(1))
    );

    // Off, it sends nothing; it was never anyone else's to send from.
    change(&c, &base, &ada, &id, json!({ "enabled": false }));
    assert_eq!(
        code(send(alias_domain, false, "")),
        (StatusCode::FORBIDDEN, "addressDisabled".into())
    );
    purge_accounts(&c, &base, &[&ada, &bob]);
}

#[test]
fn an_administrator_traces_a_reported_alias_and_stops_it() {
    let (Ok(base), Ok(admin)) = (
        std::env::var("KUTUP_LIVE_SERVER"),
        std::env::var("KUTUP_LIVE_ADMIN"),
    ) else {
        eprintln!("KUTUP_LIVE_SERVER or KUTUP_LIVE_ADMIN not set; skipping");
        return;
    };
    let base = base.trim_end_matches('/').to_string();
    let c = client();
    let (name, password) = admin.split_once(':').unwrap();
    let token = admin_token(&c, &base, password, name);
    let (ada, bob) = (register(&c, &base), register(&c, &base));
    let made = |prefix: &str| -> (String, Response) {
        let (address, new) = body(
            &ada,
            &options(&c, &base, &ada),
            prefix,
            &GroupSigningKey::generate(),
        );
        let r = make(&c, &base, &ada, &new);
        (address, r)
    };
    let (address, r) = made("shop");
    let id = r.json::<Value>().unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let trace = |token: &str, address: &str| {
        bearer(
            c.post(format!("{base}/api/v1/admin/mail/aliases/trace")),
            token,
        )
        .json(&json!({ "address": address }))
        .send()
        .unwrap()
    };
    let stop = |path: String, stopped: bool| {
        bearer(c.put(format!("{base}/api/v1/admin/{path}")), &token)
            .json(&json!({ "stopped": stopped }))
            .send()
            .unwrap()
            .status()
    };
    let known = || get(&c, &base, &bob, &format!("mail/keys?email={address}")).status();

    // Administrators only; any spelling of the alias; each one logged
    // against the account it names.
    assert_eq!(trace(&bob.token, &address).status(), StatusCode::FORBIDDEN);
    let found: Value = trace(&token, &address.to_uppercase()).json().unwrap();
    assert_eq!(
        (&found["accountId"], &found["username"]),
        (&json!(ada.id), &json!(ada.username))
    );
    assert_eq!(
        trace(&token, &format!("never.{address}")).status(),
        StatusCode::NOT_FOUND
    );
    let log = bearer(
        c.get(format!(
            "{base}/api/v1/admin/activity?actionPrefix=mailAlias."
        )),
        &token,
    )
    .send()
    .unwrap()
    .text()
    .unwrap();
    assert!(
        log.contains("mailAlias.trace") && log.contains(&id),
        "{log}"
    );
    assert!(!log.contains(&address), "the log names no alias");

    // Stopped: no address at all, and its owner can't turn it on.
    assert_eq!(
        stop(format!("mail/aliases/{id}"), true),
        StatusCode::NO_CONTENT
    );
    assert_eq!(known(), StatusCode::NOT_FOUND);
    assert_eq!(
        code(change(&c, &base, &ada, &id, json!({ "enabled": true }))),
        (StatusCode::FORBIDDEN, "aliasStopped".into())
    );
    assert_eq!(
        stop(format!("mail/aliases/{id}"), false),
        StatusCode::NO_CONTENT
    );
    assert_eq!(known(), StatusCode::OK);

    // The account's: all of them, and no new ones until let go on.
    let all = format!("accounts/{}/mail-aliases", ada.id);
    assert_eq!(stop(all.clone(), true), StatusCode::NO_CONTENT);
    assert_eq!(known(), StatusCode::NOT_FOUND);
    assert_eq!(
        code(made("more").1),
        (StatusCode::FORBIDDEN, "aliasStopped".into())
    );
    let counts: Value = bearer(c.get(format!("{base}/api/v1/admin/{all}")), &token)
        .send()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(
        (&counts["aliases"], &counts["stopped"]),
        (&json!(1), &json!(true))
    );
    assert_eq!(stop(all, false), StatusCode::NO_CONTENT);
    assert_eq!(made("more").1.status(), StatusCode::CREATED);

    // Deleted for good, it can still be traced.
    change(&c, &base, &ada, &id, json!({ "trashed": true }));
    delete(&c, &base, &ada, &id);
    let found: Value = trace(&token, &address).json().unwrap();
    assert_eq!(
        (&found["accountId"], &found["deleted"]),
        (&json!(ada.id), &json!(true))
    );
    purge_accounts(&c, &base, &[&ada, &bob]);
}

/// One message over SMTP from outside: the reply to RCPT, and to the data
/// when it was taken.
fn smtp(server: &str, to: &str, message: &str) -> (u16, u16) {
    use std::io::{BufRead, BufReader, Write};
    let stream = std::net::TcpStream::connect(server).unwrap();
    stream
        .set_read_timeout(Some(std::time::Duration::from_secs(60)))
        .unwrap();
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut writer = stream;
    let mut say = |line: &str| -> u16 {
        writer.write_all(line.as_bytes()).unwrap();
        loop {
            let mut reply = String::new();
            reader.read_line(&mut reply).unwrap();
            if reply.as_bytes()[3] == b' ' {
                return reply[..3].parse().unwrap();
            }
        }
    };
    assert_eq!(say(""), 220);
    assert_eq!(say("EHLO shop.sender.test\r\n"), 250);
    assert_eq!(say("MAIL FROM:<news@sender.test>\r\n"), 250);
    let taken = say(&format!("RCPT TO:<{to}>\r\n"));
    let stored = if taken == 250 {
        assert_eq!(say("DATA\r\n"), 354);
        say(&format!("{message}\r\n.\r\n"))
    } else {
        0
    };
    say("QUIT\r\n");
    (taken, stored)
}

/// In the mail gate only (`KUTUP_LIVE_SMTP`): Stalwart takes the alias
/// domain's mail, and sends from it. The gate inspects what left.
#[test]
fn through_a_real_mail_server() {
    let (Ok(base), Ok(server)) = (
        std::env::var("KUTUP_LIVE_SERVER"),
        std::env::var("KUTUP_LIVE_SMTP"),
    ) else {
        eprintln!("KUTUP_LIVE_SERVER / KUTUP_LIVE_SMTP not set; skipping");
        return;
    };
    let c = client();
    let ada = register(&c, &base);
    let adas = key_own_address(&c, &base, &ada);
    let (address, new) = body(
        &ada,
        &options(&c, &base, &ada),
        "shop",
        &GroupSigningKey::generate(),
    );
    let alias: Value = make(&c, &base, &ada, &new).json().unwrap();
    let id = alias["id"].as_str().unwrap().to_string();
    let public = b64_decode(new["publicKey"].as_str().unwrap());

    // From outside, in any case and with a tag; never made and off are
    // refused alike, before any data.
    let tag = uuid::Uuid::new_v4().simple().to_string();
    let mail = |subject: &str| {
        format!(
            "From: Shop <news@sender.test>\r\nTo: {address}\r\nSubject: {subject}\r\n\
             Message-ID: <{subject}@sender.test>\r\n\r\nMerhaba."
        )
    };
    let (local, domain) = address.split_once('@').unwrap();
    let to = format!("{}+x@{domain}", local.to_uppercase());
    assert_eq!(smtp(&server, &to, &mail(&format!("in-{tag}"))), (250, 250));
    assert_eq!(
        smtp(&server, &format!("never.{address}"), &mail("never")),
        (550, 0)
    );
    change(&c, &base, &ada, &id, json!({ "enabled": false }));
    assert_eq!(smtp(&server, &address, &mail("off")), (550, 0));
    change(&c, &base, &ada, &id, json!({ "enabled": true }));
    let mut got = Value::Null;
    for _ in 0..5 {
        if let Some(found) = inbox(&c, &base, &ada)
            .into_iter()
            .find(|m| m["subject"] == format!("in-{tag}").as_str())
        {
            got = found;
            break;
        }
        std::thread::sleep(std::time::Duration::from_secs(5));
    }
    assert_eq!(
        got["aliasAddress"],
        address.as_str(),
        "it arrived, through the alias"
    );
    assert_eq!(got["protection"], "zeroAccess");

    // And out, to someone who has no key.
    let key = &alias["keys"][0];
    let fingerprint: [u8; 20] = hex::decode(key["fingerprint"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    let secret = mail_key::open_address_key(
        &b64_decode(key["privateKeyEnvelope"].as_str().unwrap()),
        &ada.master_key,
        &ada.binding,
        &address,
        &fingerprint,
    )
    .unwrap();
    let message_id = format!("{tag}@{domain}");
    let mime = format!(
        "From: <{address}>\r\nTo: <eve@outside.test>\r\nSubject: out\r\n\
         Message-ID: <{message_id}>\r\nMIME-Version: 1.0\r\n\
         Content-Type: text/plain\r\n\r\nMerhaba.\r\n"
    );
    let split = mail_key::encrypt_split(&[&public], &secret, mime.as_bytes()).unwrap();
    let meta = json!({
        "subject": "out", "to": [{ "address": "eve@outside.test" }], "messageId": message_id,
        "fromAddress": id, "keyPackets": { "self": b64(&split.key_packets[0]) },
    });
    let part = |bytes: Vec<u8>, name: &str| {
        reqwest::blocking::multipart::Part::bytes(bytes).file_name(name.to_owned())
    };
    let form = reqwest::blocking::multipart::Form::new()
        .part("meta", part(serde_json::to_vec(&meta).unwrap(), "meta"))
        .part("data", part(split.data_packet.clone(), "data"))
        .part("mime", part(mime.into_bytes(), "mime"));
    let r = bearer(c.post(format!("{base}/api/v1/mail/send")), &ada.token)
        .multipart(form)
        .send()
        .unwrap();
    assert!(r.status().is_success(), "{}", r.text().unwrap());
    println!("ALIAS-OUTSIDE-ID {message_id}");
    println!("ALIAS-ADDRESS {address}");
    println!(
        "ALIAS-OWNER {} {} {} {}",
        ada.username, ada.id, ada.binding, adas.address
    );
}

/// The Web Key Directory hash of a local part (SHA-1 in z-base-32).
fn wkd_hash(local: &str) -> String {
    use sha1::Digest as _;
    let bits: String = sha1::Sha1::digest(local.to_lowercase().as_bytes())
        .iter()
        .map(|byte| format!("{byte:08b}"))
        .collect();
    bits.as_bytes()
        .chunks(5)
        .map(|five| {
            let index = usize::from_str_radix(std::str::from_utf8(five).unwrap(), 2).unwrap();
            b"ybndrfg8ejkmcpqxot1uwisza345h769"[index] as char
        })
        .collect()
}
