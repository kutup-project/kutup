//! The Photos library record (docs/plans/photos.md): an account's own marks
//! on photos — favourites, archived, hidden — as one account record
//! (`account_record`, purpose `PhotosLibrary`) under the master key, kept in
//! the account-records store's `photosLibrary` scope
//! (docs/plans/account-records.md).
//!
//! Its object is the record's random id (the scope's id form), and its
//! revision is in the authenticated header: the account head covers the
//! scope, so a server can't roll the record back or swap it for another.
//! The server learns that a record exists, roughly its size (it is padded to
//! 256-byte buckets) and how often it changes, never which photos are
//! marked.

use serde::{Deserialize, Serialize};

use crate::account_record::{self, AccountRecordPurpose, MasterKeyGeneration};
use crate::drive_object::parse_canonical_uuid;
use crate::error::{CryptoError, Result};
use crate::format::{self, Extra};

const PURPOSE: AccountRecordPurpose = AccountRecordPurpose::PhotosLibrary;
const NONCE_LEN: usize = account_record::NONCE_LEN;
/// The record id's bytes (`IdForm::Random`).
pub const RECORD_ID_LEN: usize = 32;
/// Enough for 100,000 marked photos.
pub const MAX_PHOTOS_LIBRARY_PLAINTEXT_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_MARKED_PHOTOS: usize = 100_000;
/// Pinned, archived and hidden albums together.
pub const MAX_MARKED_ALBUMS: usize = 10_000;
/// Saved places (docs/plans/photos-saved-places.md).
pub const MAX_SAVED_PLACES: usize = 1_000;
/// A saved place's name, in characters, after trimming.
pub const MAX_PLACE_NAME_CHARS: usize = 100;
/// A saved place's radii, in kilometres: Ente's location tags' values.
pub const PLACE_RADII_KM: [u32; 9] = [1, 2, 10, 20, 40, 80, 200, 400, 1200];

fn check_plaintext(plaintext: &[u8]) -> Result<()> {
    if plaintext.is_empty() || plaintext.len() > MAX_PHOTOS_LIBRARY_PLAINTEXT_BYTES {
        return Err(CryptoError::InvalidInput(
            "Photos library plaintext length is invalid".into(),
        ));
    }
    Ok(())
}

/// Seals `plaintext` as revision `revision` of the record `record_id`.
pub fn seal(
    plaintext: &[u8],
    master_key: &[u8; 32],
    generation: MasterKeyGeneration,
    binding: &str,
    record_id: &[u8; RECORD_ID_LEN],
    revision: u64,
) -> Result<Vec<u8>> {
    check_plaintext(plaintext)?;
    account_record::seal_revision(
        plaintext, master_key, PURPOSE, generation, binding, record_id, revision,
    )
}

/// Deterministic-nonce entry point for canonical vectors only.
pub fn seal_with_nonce(
    plaintext: &[u8],
    master_key: &[u8; 32],
    generation: MasterKeyGeneration,
    binding: &str,
    record_id: &[u8; RECORD_ID_LEN],
    revision: u64,
    nonce: &[u8; NONCE_LEN],
) -> Result<Vec<u8>> {
    check_plaintext(plaintext)?;
    account_record::seal_suite(
        account_record::AccountRecordSuiteId::V1,
        plaintext,
        master_key,
        PURPOSE,
        generation,
        binding,
        record_id,
        Some(revision),
        nonce,
    )
}

/// Opens the record `record_id` of the account bound by `binding`: its
/// plaintext and the revision it was sealed at (the caller checks it is the
/// one the verified index lists).
pub fn open(
    envelope: &[u8],
    master_key: &[u8; 32],
    binding: &str,
    record_id: &[u8; RECORD_ID_LEN],
) -> Result<(Vec<u8>, u64)> {
    account_record::open_revision(envelope, master_key, PURPOSE, binding, record_id)
}

/// The newest library version this reader knows.
pub const PHOTOS_LIBRARY_VERSION: u16 = 1;

/// How the album list is sorted (docs/plans/photos-tags-album-details.md,
/// slice 4): the account's preference, on each of its devices.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AlbumSort {
    /// The album changed last (photos put in, renamed) first: the default.
    #[default]
    Updated,
    /// By name.
    Name,
    /// The album made last first.
    Newest,
    /// The album made first first.
    Oldest,
}

/// A place you named (docs/plans/photos-saved-places.md): photos taken
/// within `radius_km` of its centre are in it. `lat` and `lon` are degrees
/// with at most six decimals; the id stays the same through renames and
/// moves.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SavedPlace {
    pub id: String,
    pub name: String,
    pub lat: f64,
    pub lon: f64,
    #[serde(rename = "radiusKm")]
    pub radius_km: u32,
    #[serde(flatten, default, skip_serializing_if = "Extra::is_empty")]
    pub extra: Extra,
}

/// Degrees to six decimals (about 10 cm): the stored precision.
fn six_decimals(degrees: f64) -> f64 {
    (degrees * 1e6).round() / 1e6
}

impl SavedPlace {
    fn canonicalize(&mut self) {
        self.name = self.name.trim().to_string();
        self.lat = six_decimals(self.lat);
        self.lon = six_decimals(self.lon);
    }

    fn validate(&self) -> Result<()> {
        let invalid = |why: &str| {
            Err(CryptoError::InvalidInput(format!(
                "Photos library place: {why}"
            )))
        };
        parse_canonical_uuid(&self.id, "Photos library place")?;
        let chars = self.name.chars().count();
        if chars == 0 || chars > MAX_PLACE_NAME_CHARS || self.name.trim() != self.name {
            return invalid("the name must be 1 to 100 characters, trimmed");
        }
        if self.name.chars().any(char::is_control) {
            return invalid("the name holds a control character");
        }
        let in_range = |value: f64, limit: f64| {
            value.is_finite() && (-limit..=limit).contains(&value) && six_decimals(value) == value
        };
        if !in_range(self.lat, 90.0) || !in_range(self.lon, 180.0) {
            return invalid("the centre is not a point on Earth to six decimals");
        }
        if !PLACE_RADII_KM.contains(&self.radius_km) {
            return invalid("the radius is not one of the offered radii");
        }
        format::check_extra("Photos library place", &self.extra)
    }
}

/// What the record holds: `v` first (docs/plans/format-evolution.md), then
/// file ids, each set sorted and without repeats, then album ids
/// (docs/plans/photos-album-marks.md) the same way when any is marked, then
/// saved places sorted by id when there are any, then the album list's sort
/// when one was chosen, then any fields a newer writer added, kept and
/// written back.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PhotosLibraryV1 {
    pub v: u16,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<u16>,
    pub favourites: Vec<String>,
    pub archived: Vec<String>,
    pub hidden: Vec<String>,
    /// Albums (Drive collection ids) first in the album list.
    #[serde(
        rename = "pinnedAlbums",
        default,
        skip_serializing_if = "Vec::is_empty"
    )]
    pub pinned_albums: Vec<String>,
    /// Albums out of the album list, their photos out of the timeline.
    #[serde(
        rename = "archivedAlbums",
        default,
        skip_serializing_if = "Vec::is_empty"
    )]
    pub archived_albums: Vec<String>,
    /// Albums, and their photos, shown only in Hidden.
    #[serde(
        rename = "hiddenAlbums",
        default,
        skip_serializing_if = "Vec::is_empty"
    )]
    pub hidden_albums: Vec<String>,
    /// Places you named, by id (docs/plans/photos-saved-places.md).
    #[serde(rename = "savedPlaces", default, skip_serializing_if = "Vec::is_empty")]
    pub saved_places: Vec<SavedPlace>,
    #[serde(rename = "albumSort", default, skip_serializing_if = "Option::is_none")]
    pub album_sort: Option<AlbumSort>,
    #[serde(flatten, default, skip_serializing_if = "Extra::is_empty")]
    pub extra: Extra,
}

impl Default for PhotosLibraryV1 {
    fn default() -> Self {
        Self {
            v: PHOTOS_LIBRARY_VERSION,
            min: None,
            favourites: Vec::new(),
            archived: Vec::new(),
            hidden: Vec::new(),
            pinned_albums: Vec::new(),
            archived_albums: Vec::new(),
            hidden_albums: Vec::new(),
            saved_places: Vec::new(),
            album_sort: None,
            extra: Extra::new(),
        }
    }
}

impl PhotosLibraryV1 {
    pub fn validate(&self) -> Result<()> {
        format::check_version("Photos library", self.v, self.min, PHOTOS_LIBRARY_VERSION)?;
        format::check_extra("Photos library", &self.extra)?;
        let total = self.favourites.len() + self.archived.len() + self.hidden.len();
        if total > MAX_MARKED_PHOTOS {
            return Err(CryptoError::InvalidInput(
                "Photos library marks too many photos".into(),
            ));
        }
        let albums =
            self.pinned_albums.len() + self.archived_albums.len() + self.hidden_albums.len();
        if albums > MAX_MARKED_ALBUMS {
            return Err(CryptoError::InvalidInput(
                "Photos library marks too many albums".into(),
            ));
        }
        if self.saved_places.len() > MAX_SAVED_PLACES {
            return Err(CryptoError::InvalidInput(
                "Photos library has too many places".into(),
            ));
        }
        for (i, place) in self.saved_places.iter().enumerate() {
            place.validate()?;
            if i > 0 && self.saved_places[i - 1].id >= place.id {
                return Err(CryptoError::InvalidInput(
                    "Photos library places must be sorted by id without repeats".into(),
                ));
            }
        }
        for (set, what) in [
            (&self.favourites, "Photos library file"),
            (&self.archived, "Photos library file"),
            (&self.hidden, "Photos library file"),
            (&self.pinned_albums, "Photos library album"),
            (&self.archived_albums, "Photos library album"),
            (&self.hidden_albums, "Photos library album"),
        ] {
            for (i, id) in set.iter().enumerate() {
                parse_canonical_uuid(id, what)?;
                if i > 0 && set[i - 1] >= *id {
                    return Err(CryptoError::InvalidInput(
                        "Photos library sets must be sorted without repeats".into(),
                    ));
                }
            }
        }
        Ok(())
    }

    /// Sorted, deduplicated, checked: the canonical form of any input.
    pub fn canonicalize(mut self) -> Result<Self> {
        for set in [
            &mut self.favourites,
            &mut self.archived,
            &mut self.hidden,
            &mut self.pinned_albums,
            &mut self.archived_albums,
            &mut self.hidden_albums,
        ] {
            set.sort();
            set.dedup();
        }
        for place in &mut self.saved_places {
            place.canonicalize();
        }
        // One place per id: the last given wins (an edit replaces it).
        let mut places = std::collections::BTreeMap::new();
        for place in std::mem::take(&mut self.saved_places) {
            places.insert(place.id.clone(), place);
        }
        self.saved_places = places.into_values().collect();
        self.validate()?;
        Ok(self)
    }
}

pub fn encode_library(library: &PhotosLibraryV1) -> Result<Vec<u8>> {
    library.validate()?;
    serde_json::to_vec(library).map_err(|_| CryptoError::InvalidInput("encode library".into()))
}

/// The library as stored: *newer than me* when its minimum reader is above
/// this one, refused when corrupt, unknown fields kept.
pub fn decode_library(bytes: &[u8]) -> Result<PhotosLibraryV1> {
    format::check_json_version("Photos library", bytes, PHOTOS_LIBRARY_VERSION)?;
    let library: PhotosLibraryV1 = serde_json::from_slice(bytes)
        .map_err(|_| CryptoError::InvalidInput("Photos library is not valid".into()))?;
    library.validate()?;
    Ok(library)
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "22222222-2222-4222-8222-222222222222";
    const B: &str = "33333333-3333-4333-8333-333333333333";

    fn library() -> PhotosLibraryV1 {
        PhotosLibraryV1 {
            favourites: vec![B.into(), A.into(), A.into()],
            archived: vec![],
            hidden: vec![B.into()],
            ..Default::default()
        }
        .canonicalize()
        .unwrap()
    }

    const BINDING: &str = "0b6b5e0c-4c1e-4b8e-9c2d-6a1f3e5d7c9b";
    const FIRST: MasterKeyGeneration = MasterKeyGeneration::FIRST;
    const ID: [u8; RECORD_ID_LEN] = [0x5a; RECORD_ID_LEN];

    #[test]
    fn seals_and_opens_revisions_of_one_record() {
        let key = [9u8; 32];
        let first = seal(
            &encode_library(&library()).unwrap(),
            &key,
            FIRST,
            BINDING,
            &ID,
            1,
        )
        .unwrap();
        let (opened, revision) = open(&first, &key, BINDING, &ID).unwrap();
        assert_eq!(revision, 1);
        assert_eq!(decode_library(&opened).unwrap(), library());
        let header = account_record::validate_for(&first, PURPOSE, BINDING, &ID).unwrap();
        assert_eq!(header.revision, Some(1));
        assert_eq!(header.previous, None);
        let second = seal(
            b"{\"v\":1,\"favourites\":[],\"archived\":[],\"hidden\":[]}",
            &key,
            FIRST,
            BINDING,
            &ID,
            2,
        )
        .unwrap();
        assert_eq!(open(&second, &key, BINDING, &ID).unwrap().1, 2);
        // Opened only as the record it is, by its account, under its key.
        assert!(open(&first, &key, BINDING, &[0x5b; RECORD_ID_LEN]).is_err());
        assert!(open(&first, &[8u8; 32], BINDING, &ID).is_err());
        assert!(open(&first, &key, "7d3f1a2b-9c4e-4f6a-8b1d-2e5c7a9f0b3d", &ID).is_err());
        let mut tampered = first.clone();
        let last = tampered.len() - 1;
        tampered[last] ^= 1;
        assert!(open(&tampered, &key, BINDING, &ID).is_err());
        assert!(seal(b"", &key, FIRST, BINDING, &ID, 1).is_err());
    }

    #[test]
    fn the_record_is_canonical() {
        assert_eq!(
            std::str::from_utf8(&encode_library(&library()).unwrap()).unwrap(),
            format!(r#"{{"v":1,"favourites":["{A}","{B}"],"archived":[],"hidden":["{B}"]}}"#)
        );
        for bad in [
            format!(r#"{{"v":1,"favourites":["{B}","{A}"],"archived":[],"hidden":[]}}"#),
            format!(r#"{{"v":1,"favourites":["{A}","{A}"],"archived":[],"hidden":[]}}"#),
            r#"{"v":1,"favourites":["x"],"archived":[],"hidden":[]}"#.to_string(),
            r#"{"v":1,"favourites":[],"archived":[]}"#.to_string(),
            r#"{"favourites":[],"archived":[],"hidden":[]}"#.to_string(),
            "garbage".to_string(),
        ] {
            assert!(
                !decode_library(bad.as_bytes()).unwrap_err().is_newer(),
                "{bad}"
            );
        }
        // A newer writer's albums survive this reader's rewrite.
        let newer = decode_library(
            br#"{"v":1,"favourites":[],"archived":[],"hidden":[],"albums":[{"n":1}]}"#,
        )
        .unwrap();
        assert_eq!(
            encode_library(&newer.canonicalize().unwrap()).unwrap(),
            br#"{"v":1,"favourites":[],"archived":[],"hidden":[],"albums":[{"n":1}]}"#
        );
        // The album list's sort, after the marks; an unknown one is refused.
        let sorted = decode_library(
            br#"{"v":1,"favourites":[],"archived":[],"hidden":[],"albumSort":"name"}"#,
        )
        .unwrap();
        assert_eq!(sorted.album_sort, Some(AlbumSort::Name));
        assert_eq!(
            encode_library(&sorted).unwrap(),
            br#"{"v":1,"favourites":[],"archived":[],"hidden":[],"albumSort":"name"}"#
        );
        assert!(decode_library(
            br#"{"v":1,"favourites":[],"archived":[],"hidden":[],"albumSort":"size"}"#
        )
        .is_err());
        // Album marks: sorted, deduplicated, written only when there are any,
        // before the sort; an album id must be a uuid.
        let marked = PhotosLibraryV1 {
            pinned_albums: vec![B.into(), A.into()],
            hidden_albums: vec![A.into(), A.into()],
            album_sort: Some(AlbumSort::Name),
            ..Default::default()
        }
        .canonicalize()
        .unwrap();
        let encoded = encode_library(&marked).unwrap();
        assert_eq!(
            std::str::from_utf8(&encoded).unwrap(),
            format!(
                r#"{{"v":1,"favourites":[],"archived":[],"hidden":[],"pinnedAlbums":["{A}","{B}"],"hiddenAlbums":["{A}"],"albumSort":"name"}}"#
            )
        );
        assert_eq!(decode_library(&encoded).unwrap(), marked);
        assert!(decode_library(
            br#"{"v":1,"favourites":[],"archived":[],"hidden":[],"archivedAlbums":["x"]}"#
        )
        .is_err());
        assert!(decode_library(
            format!(r#"{{"v":1,"favourites":[],"archived":[],"hidden":[],"pinnedAlbums":["{B}","{A}"]}}"#)
                .as_bytes()
        )
        .is_err());
        // Saved places: by id, trimmed, six decimals, after the album marks.
        let place = |id: &str, name: &str, lat: f64, lon: f64, radius_km: u32| SavedPlace {
            id: id.into(),
            name: name.into(),
            lat,
            lon,
            radius_km,
            extra: Extra::new(),
        };
        let placed = PhotosLibraryV1 {
            hidden_albums: vec![A.into()],
            saved_places: vec![
                place(B, " Home ", 41.015_137_77, 28.979_530_1, 2),
                place(A, "Old name", 1.0, 2.0, 40),
                place(A, "Coast", -33.856_784, 151.215_297, 40),
            ],
            ..Default::default()
        }
        .canonicalize()
        .unwrap();
        let encoded = encode_library(&placed).unwrap();
        assert_eq!(
            std::str::from_utf8(&encoded).unwrap(),
            format!(
                r#"{{"v":1,"favourites":[],"archived":[],"hidden":[],"hiddenAlbums":["{A}"],"savedPlaces":[{{"id":"{A}","name":"Coast","lat":-33.856784,"lon":151.215297,"radiusKm":40}},{{"id":"{B}","name":"Home","lat":41.015138,"lon":28.97953,"radiusKm":2}}]}}"#
            )
        );
        assert_eq!(decode_library(&encoded).unwrap(), placed);
        for bad in [
            place(A, "", 0.0, 0.0, 2),
            place(A, &"x".repeat(101), 0.0, 0.0, 2),
            place(A, "tab\there", 0.0, 0.0, 2),
            place(A, "Pole", 90.5, 0.0, 2),
            place(A, "Line", 0.0, -180.1, 2),
            place(A, "Nan", f64::NAN, 0.0, 2),
            place(A, "Radius", 0.0, 0.0, 3),
            place("not-a-uuid", "Id", 0.0, 0.0, 2),
        ] {
            let library = PhotosLibraryV1 {
                saved_places: vec![bad.clone()],
                ..Default::default()
            };
            assert!(library.canonicalize().is_err(), "{bad:?}");
        }
        // A place a newer writer extended keeps its new field.
        let newer = format!(
            r#"{{"v":1,"favourites":[],"archived":[],"hidden":[],"savedPlaces":[{{"id":"{A}","name":"Home","lat":1.5,"lon":2.5,"radiusKm":10,"colour":"red"}}]}}"#
        );
        let kept = decode_library(newer.as_bytes()).unwrap();
        assert_eq!(
            encode_library(&kept.canonicalize().unwrap()).unwrap(),
            newer.as_bytes()
        );
        for newer in [
            &br#"{"v":2,"favourites":[],"archived":[],"hidden":[]}"#[..],
            br#"{"v":3,"min":2,"marks":{}}"#,
        ] {
            assert!(decode_library(newer).unwrap_err().is_newer());
        }
        assert!(
            decode_library(br#"{"v":2,"min":1,"favourites":[],"archived":[],"hidden":[]}"#).is_ok()
        );
    }
}
