//! JSON answers a client can ask again for cheaply
//! (docs/plans/drive-live-updates.md): each carries an `ETag`, the hash of
//! its body, and a request naming that tag in `If-None-Match` is answered
//! `304` without a body while nothing in it changed.
//!
//! The tag comes from the answer itself, so no kind of change has to be
//! remembered anywhere for it to show, and one account's tag says nothing
//! about another's list: the hash is of what this caller may read.

use axum::http::{header, HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use kutup_crypto::primitives::{hash, Suite};
use serde::Serialize;

use crate::error::{AppError, AppResult};

/// `value` as JSON with its `ETag`, or `304` if `headers` name that tag.
pub(crate) fn json<T: Serialize>(headers: &HeaderMap, value: &T) -> AppResult<Response> {
    let body = serde_json::to_vec(value)
        .map_err(|error| AppError::internal(format!("an answer could not be written: {error}")))?;
    let tag = format!("\"{}\"", URL_SAFE_NO_PAD.encode(hash(Suite::V1, &body)));
    let unchanged = names(headers, &tag);
    let tag = HeaderValue::from_str(&tag)
        .map_err(|error| AppError::internal(format!("an ETag could not be written: {error}")))?;
    if unchanged {
        return Ok((StatusCode::NOT_MODIFIED, [(header::ETAG, tag)]).into_response());
    }
    Ok((
        [
            (header::ETAG, tag),
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            ),
        ],
        body,
    )
        .into_response())
}

/// Whether `If-None-Match` names `tag`. A proxy that compresses may weaken
/// the tag (`W/"…"`); for this comparison both count (RFC 9110 §13.1.2).
fn names(headers: &HeaderMap, tag: &str) -> bool {
    headers
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .any(|named| named == "*" || named.strip_prefix("W/").unwrap_or(named) == tag)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn asking(tag: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(header::IF_NONE_MATCH, tag.parse().unwrap());
        headers
    }

    fn tag_of(response: &Response) -> String {
        response.headers()[header::ETAG]
            .to_str()
            .unwrap()
            .to_owned()
    }

    #[test]
    fn the_same_list_is_answered_without_a_body() {
        let first = json(&HeaderMap::new(), &["a", "b"]).unwrap();
        assert_eq!(first.status(), StatusCode::OK);
        assert_eq!(first.headers()[header::CONTENT_TYPE], "application/json");
        let tag = tag_of(&first);
        for named in [tag.clone(), format!("W/{tag}"), format!("\"other\", {tag}")] {
            let again = json(&asking(&named), &["a", "b"]).unwrap();
            assert_eq!(again.status(), StatusCode::NOT_MODIFIED, "{named}");
            assert_eq!(tag_of(&again), tag);
        }
    }

    #[test]
    fn a_changed_list_is_answered_whole() {
        let tag = tag_of(&json(&HeaderMap::new(), &["a", "b"]).unwrap());
        let changed = json(&asking(&tag), &["a", "c"]).unwrap();
        assert_eq!(changed.status(), StatusCode::OK);
        assert_ne!(tag_of(&changed), tag);
    }
}
