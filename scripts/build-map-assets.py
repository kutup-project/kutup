#!/usr/bin/env python3
"""Copy the fonts and icons a PMTiles map draws with (docs/plans/maps.md).

Source: Protomaps' basemaps-assets (https://github.com/protomaps/basemaps-assets)
at COMMIT: the Noto Sans stacks @protomaps/basemaps' layers name (SIL
Open Font License) and the light and dark v4 sprites (derived from the
MIT-licensed tangrams/icons). Written to frontend/packages/map/assets/basemap/,
which @kutup/config's mapAssets serves at /map-assets/ in every app with a map.

    python3 scripts/build-map-assets.py [path/to/basemaps-assets.tar.gz]

Without an argument the archive at COMMIT is downloaded. A new COMMIT: check
that @protomaps/basemaps still names the same fonts and sprite flavours.
"""
import io
import pathlib
import shutil
import sys
import tarfile
import urllib.request

COMMIT = "028c18f713baecad011301ff7a69acc39bcc2ae7"
URL = f"https://codeload.github.com/protomaps/basemaps-assets/tar.gz/{COMMIT}"
FONTS = ("Noto Sans Regular", "Noto Sans Medium", "Noto Sans Italic", "Noto Sans Devanagari Regular v1")
SPRITES = ("light", "dark")
OUT = pathlib.Path(__file__).resolve().parent.parent / "frontend/packages/map/assets/basemap"


def wanted(path: str) -> str | None:
    """Where an archive member goes under OUT, or None to leave it out."""
    parts = path.split("/", 1)
    if len(parts) != 2:
        return None
    rest = parts[1]
    if rest == "fonts/OFL.txt":
        return "fonts/OFL.txt"
    for font in FONTS:
        if rest.startswith(f"fonts/{font}/") and rest.endswith(".pbf"):
            return rest
    for sprite in SPRITES:
        for suffix in (".json", ".png", "@2x.json", "@2x.png"):
            if rest == f"sprites/v4/{sprite}{suffix}":
                return f"sprites/{sprite}{suffix}"
    return None


def main() -> None:
    data = pathlib.Path(sys.argv[1]).read_bytes() if len(sys.argv) > 1 else urllib.request.urlopen(URL).read()
    if OUT.exists():
        shutil.rmtree(OUT)
    count = 0
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as archive:
        for member in archive.getmembers():
            target = wanted(member.name) if member.isfile() else None
            if target is None:
                continue
            dest = OUT / target
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(archive.extractfile(member).read())
            count += 1
    (OUT / "LICENSE.md").write_text(
        "# basemap\n\n"
        "Built by `scripts/build-map-assets.py` from Protomaps' basemaps-assets\n"
        f"(https://github.com/protomaps/basemaps-assets, commit {COMMIT}).\n\n"
        "- `fonts/`: Noto Sans, SIL Open Font License 1.1 (`fonts/OFL.txt`).\n"
        "- `sprites/`: derived from tangrams/icons, MIT License\n"
        "  (https://github.com/tangrams/icons/blob/master/LICENSE.md).\n"
    )
    print(f"{count} files in {OUT}")


if __name__ == "__main__":
    main()
