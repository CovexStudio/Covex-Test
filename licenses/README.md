# Typefaces

Both typefaces are bundled locally. Keep their notices with redistributions. The [Covex source license](../LICENSE) covers the project code. The following notices apply to the fonts.

## Inter

The Latin subset in `frontend/public/fonts/inter-400-900-latin.woff2` identifies itself as Inter 4.001, revision `66647c0bb`. Its copyright record names the Inter Project Authors and the year 2016. The [upstream license at that revision](https://github.com/rsms/inter/blob/66647c0bbbe41a850d79d9c76fb13add3378940f/LICENSE.txt) matches the [bundled notice](Inter-OFL.txt) byte for byte. Its Git blob is `9b2ca37b3ffc77391d8b2ebef4a974ef32bf46ea`.

## JetBrains Mono

The Latin subset in `frontend/public/fonts/jetbrains-mono-400-700-latin.woff2` reports JetBrains Mono 2.211. The author, year 2020 and license URL match the [Google Fonts family notice](https://github.com/google/fonts/blob/main/ofl/jetbrainsmono/OFL.txt). The [bundled notice](JetBrainsMono-OFL.txt) matches [Git blob 821a3dac](https://api.github.com/repos/google/fonts/git/blobs/821a3dac22aff15a1f1c9689a1d79c45bb58ca39) byte for byte. The [family metadata](https://github.com/google/fonts/blob/main/ofl/jetbrainsmono/METADATA.pb) references the [upstream project](https://github.com/JetBrains/JetBrainsMono/blob/19371302b95d218af43299bce79ddbddd0bc364d/OFL.txt).

## Verification

Run `python3 -IB tools/extract.py` from the repository root to verify the two WOFF2 files and the two notices against their pinned SHA-256 digests. The importer refuses changes to either typeface until the corresponding notice has been reviewed.
