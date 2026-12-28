# FourSix (Niyo Assignment)

A web page that takes any photo, auto-crops it to a 4:6 portrait, compresses it under 2 MB, and downloads it.

**Live demo:** https://niyo-assignment-iota.vercel.app (mirror: https://prathamperiwal.github.io/Niyo-Assignment/)

Everything runs in the browser. There is no backend, and photos are never uploaded.

## What was asked for

| Requirement | How it works |
|---|---|
| Upload any photo | File picker, drag and drop, or paste. Accepts HEIC/HEIF plus any format the browser can read (JPG, PNG, WebP, AVIF and others), up to 100 MB. |
| Auto-crop to 4:6 portrait | The largest 4:6 frame is placed automatically. Output dimensions are always an exact 2:3 ratio, which is the same as 4:6. |
| Compress under 2 MB | Uses the highest JPEG quality that fits under 2,000,000 bytes. Dimensions shrink only if quality would otherwise drop below 60. |
| Download | One click saves `<original-name>-4x6.jpg`. |

## What was added

- **HEIC support** in browsers that can't read it natively, with sideways photos turned upright.
- **Detail-aware framing:** the auto-crop favours the most detailed part of the photo over a plain centre crop.
- **Manual adjustment:** drag, zoom, pinch, scroll, rotate, or use the arrow and +/- keys.
- **Live feedback:** output size against the limit, dimensions, JPEG quality, and a map of what is being kept.
- **Print warning** when the crop is too small for a 4×6 inch print at 300 dpi.
- **Share or save to Photos** on phones that support it.
- **Privacy:** the output carries no EXIF data, so GPS location is removed.
- **Error handling** for unreadable, damaged and oversized files.
- **Responsive layout**, keyboard access, animated transitions, and reduced-motion support.

## How a 10 MB sideways HEIC is handled

1. **Detect:** read the file's first bytes, because the extension and MIME type are unreliable.
2. **Decode:** try the browser's own decoder first (Safari reads HEIC). Otherwise load `libheif` on demand and run it in a Web Worker so the page stays responsive.
3. **Rotate:** HEIC stores rotation in the file container, and the decoder applies it. EXIF orientation is not applied again, which would rotate the photo twice. If the metadata is wrong, there are rotate buttons.
4. **Protect memory:** a 10 MB HEIC can be 48 megapixels, or about 190 MB decoded. It is scaled to 16 megapixels or less, because iOS Safari rejects larger canvases.
5. **Crop and compress:** export at up to 2400×3600 (4×6 inches at 600 dpi), searching for the best JPEG quality under the limit.

## Test results

Run end to end in Microsoft Edge on Windows, checking the downloaded files.

| Input | Output |
|---|---|
| Sideways HEIC, 48 MP, 11.9 MB (generated) | Upright, 2400×3600, 945 KB |
| Sideways JPG, 1.5 MB (generated) | Upright, 1600×2400, 1.55 MB |
| Noisy PNG, 24 MP, 54 MB (generated) | 2040×3060, 1.998 MB |
| Real portrait photo, 960×1280, 147 KB | 852×1278, 241 KB |
| Text file renamed to `.jpg` | Clear error message, no crash |

## Known limits

- The 48 MP HEIC took about 15 seconds to process on the test machine.
- The HEIC decoder (about 3 MB) comes from a CDN the first time it is needed, so that step needs a connection. It is version-pinned and integrity-checked.
- Framing looks for detail, not faces.
- An already small photo can come out larger than it went in, because it is re-encoded at high quality. It still stays under 2 MB.
- Not yet tested on iOS Safari or with a HEIC taken on a real iPhone.

## Run it locally

There is nothing to install or build. Open `index.html` in a browser, or serve the folder:

```bash
python -m http.server 8000
```

## Files

- `index.html`: page structure
- `style.css`: theme, layout and animations
- `app.js`: decoding, framing, cropping, compression and download

Built with plain HTML, CSS and JavaScript, with AI assistance. The one library is [heic-to](https://github.com/hoppergee/heic-to), a `libheif` wrapper used for HEIC decoding.
