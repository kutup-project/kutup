# Photos: saved places, a name and a radius (proposal)

Status: **approved 2026-12-15** (as proposed), **built** (#506, live 2026-12-15). The Photos parity list's row "Location tags
with a radius" ([`photos-parity.md`](photos-parity.md), People, places and
search).

## What Ente does

A *location tag* (`mobile/apps/photos/lib/models/location_tag/location_tag.dart`)
is a name, a centre point and a radius in kilometres, picked from
`1, 2, 10, 20, 40, 80, 200, 400, 1200` (default 40;
`lib/core/constants.dart`). A photo is in it when its coordinates fall in
the ellipse the radius makes around the centre, wider in longitude as the
latitude grows (`isFileInsideLocationTag`, `lib/services/location_service.dart`).
Tags are made from a photo's details ("Add location") or from a point
picked on a map, can be renamed, re-centred, re-sized and deleted, and are
stored encrypted as a user entity of type `location`
(`web/packages/new/photos/services/user-entity`). Each tag has its own
gallery, and search suggests a tag whose name matches the words typed
(`services/search/worker.ts`, `locationSuggestions`). Ente's web app shows
and searches the tags; they are made on mobile.

## Kutup

Kutup's Places is the map of your photos; it has no names, so search
cannot find a place (`photoSearch.ts`: "the device has coordinates, not
names"). Saved places give the map names you choose, as Ente's tags, and
search finds them.

They are yours, like the album marks
([`photos-album-marks.md`](photos-album-marks.md)), so they go in the same
record: the `photosLibrary` account record, sealed under the master key and
covered by the account head. No server change, no schema. A place says
where you took photos, which the server must not learn: it never sees the
names or the coordinates.

### Format

One optional list in `PhotosLibraryV1`, sorted by id, written only when
not empty:

```json
{ "savedPlaces": [
  { "id": "<uuid>", "name": "Home", "lat": 41.0151, "lon": 28.9795, "radiusKm": 2 }
] }
```

- `id`: a random uuid, so a rename or a move keeps it the same place. A
  write is redone on the newest copy of the record (the account head's
  `recordsWrite`), so two devices' edits do not lose each other; two
  records a race made merge by id.
- `name`: 1–100 characters after trimming; two places may share a name.
- `lat` −90..90, `lon` −180..180, finite; stored with 6 decimals (about
  10 cm), enough for a radius of a kilometre and no more precise than the
  photo it came from.
- `radiusKm`: one of Ente's values, `1, 2, 10, 20, 40, 80, 200, 400, 1200`.
- At most 1,000 places. `v` stays 1: older clients keep the field and write
  it back.

### Inside a place

A photo is in a place when its great-circle (haversine) distance from the
centre is at most the radius: a true circle on the ground, the same at the
equator, at 60°N and across the 180° line.

Not Ente's test. Ente's ellipse (`isFileInsideLocationTag`) multiplies the
**latitude** half-axis by `1 / cos(latitude)` and leaves longitude at
`radius / 111.16 km`, the wrong way round: longitude degrees are the ones
that shrink towards the poles. At 60°N an Ente tag of 10 km reaches about
20 km north and south and 5 km east and west, and at the 180° line it does
not wrap. The distance is simpler and right; at the equator both agree.

`insidePlace` is one pure function, unit-tested at the edge (just in, just
out) at the equator, at 60°N and across the 180° line.

### Where

- **Make one** from a photo with coordinates: the viewer's details panel
  gets "Save this place" (name, radius; the photo's point is the centre).
  From Places: "Save a place here" takes the map's centre.
- **Places** lists your saved places above the map, each with its count;
  one opens a page of its photos (the map zoomed to it, the grid under it),
  where it is renamed, re-sized or deleted. Moving the centre is "Save this
  place" again from another photo (Ente's "Edit centre point" picks on a
  map; Kutup's maps can do the same later).
- **Search**: a place whose name holds every word typed is suggested above
  the photos, as albums are now, and its photos are found.
- Archived and hidden photos follow their own rules: out of Places and its
  saved places as today; a saved place's page leaves out what the timeline
  leaves out.

### Tests

Rust (the field's checks and canonical form), unit (`insidePlace`, the
merge by id, search), and a browser spec: save a place from a photo taken
in Istanbul (the media tests' fixture has GPS), see it in Places with its
count, find it by name in search, rename it, delete it.
