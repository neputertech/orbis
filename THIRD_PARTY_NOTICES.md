# Third-party components

Orbis itself is licensed under the GNU Affero General Public License v3.0 (see `LICENSE`). The components below keep their own licenses.

Orbis 0.5 additionally includes the open BSD-3-Clause Clearcote Chromium 151.0.7922.108 Windows build, tag v0.1.0-pre.25, archive SHA-256 `a3e3455c4c2da6187c9224563d99651a0cfd1a2bac5f70c2f9a19366c4c541cd`. See `assets/licenses/Clearcote-BSD.txt`, its bundled `LICENSES.chromium.txt`, and https://github.com/clearcotelabs/clearcote-browser/tree/v0.1.0-pre.25. It is an optional additional engine; existing profiles retain Chromium 153. No Clearcote hosted or licensed service is used. Engine binaries are unmodified. The Playwright storage serializer is vendored under Apache-2.0; see `assets/licenses/Playwright-Apache-2.0.txt`.

Orbis is an independent implementation and is not affiliated with Dolphin Anty or AdsPower. Vendor research material is kept outside the distributed application. No Dolphin/AdsPower source, brand assets, browser engines, account tokens, or user profiles are bundled.

Distributed dependencies retain their own licenses and notices. The lockfile records exact dependency versions. Notable components include Electron (MIT), Chromium/Chrome for Testing (its included Chromium and third-party notices), Playwright (Apache-2.0), React/React DOM (MIT), Lucide (ISC), proxy-chain (Apache-2.0), adm-zip (MIT), Zod (MIT), pe-library (MIT), and resedit (MIT). The packaged standard Chromium directory includes its vendor-provided notices. Electron's distributed license and Chromium notices are included by its packager.

Orbis 0.3 adds Veil Chromium 153.0.8010.52, pinned to the official v0.10.27 Windows x64 archive (SHA-256 `41eab9357d1b28d1337f7fb796e1103e531421af4187e9458b6051a87e60ca38`). Veil's source and native patches are MIT licensed: see `assets/licenses/Veil-MIT.txt` and https://github.com/iBugCode/veilbrowser/tree/v0.10.27. Upstream Chromium retains its BSD license (`assets/licenses/Chromium-BSD.txt`); individual third-party notices are available from `chrome://credits` and in the Chromium notices shipped with Orbis. Orbis adds the missing Windows assembly manifest and creates separate launchers with its own PE icon/version resources. Native engine code is unchanged. Additional independent surface modes, disabled interfaces and media/WebRTC aliases use Orbis realm adapters; they are not presented as native kernel modifications.

The native engine embeds Liberation Sans/Mono/Serif, Carlito, Caladea and Gelasio under the SIL Open Font License 1.1. The TTF name records identify these open fonts despite Windows-style alias filenames. Their copyright notices and license are included in `assets/licenses/Engine-fonts-OFL.txt`. No proprietary Microsoft font files are bundled.

The locally bundled Inter typeface is distributed under the SIL Open Font License 1.1; its license is included in `assets/licenses/Inter-OFL.txt`. The interface takes visual inspiration from the Raycast reference published by GetDesign. Orbis uses its own name, orbit logo and implementation and is not affiliated with Raycast.

Development-only tooling includes Vite, TypeScript, esbuild, electron-builder and REA. REA is used locally for analysis and is not shipped in the installer. Its evidence does not establish ownership of the software being examined.
