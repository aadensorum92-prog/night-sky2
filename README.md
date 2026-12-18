# Night Sky

A full-screen, zoomable night sky for your phone. Point the phone at the sky to see the stars, planets, Moon, constellations, galaxies and nebulae in that direction, or drag and pinch to explore.

It is a static web app with no build step: serve this folder over HTTPS (for example with GitHub Pages) and open `index.html`.

- **iPhone:** open the page in Safari, tap Share → **Add to Home Screen**, then launch it from the home screen for full screen.
- **Android:** in Chrome, open the menu → **Install app**.

Pointing mode needs the motion sensors, so it only works when the page is served over HTTPS. Location and the camera view also need HTTPS and your permission.

## Files

- `index.html`, `js/`: the app (WebGL2 renderer, astronomy, overlay, controls).
- `data/`, `img/`: star catalogue, constellations, deep-sky objects, Milky Way and Moon images.
- `sw.js`, `manifest.webmanifest`, `icons/`: offline support and home-screen install.
- `tools/`: the Python scripts that built `data/` and `img/milkyway.jpg` from the sources below.

## Credits

- Stars: [HYG database](https://github.com/astronexus/HYG-Database) v4.1, CC BY-SA 4.0.
- Constellations, boundaries, deep-sky objects and Milky Way outline: [d3-celestial](https://github.com/ofrohn/d3-celestial), BSD-3-Clause.
- Moon map: NASA.
- Magnetic declination: NOAA/BGS World Magnetic Model 2025 (public domain); the calculation is adapted from the MIT-licensed `magvar` package.
- Font: Jost, from Google Fonts (SIL Open Font License).
