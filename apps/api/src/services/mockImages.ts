import sharp from 'sharp'
import type { WorksheetSpec } from '@worksheet/shared'

// Test images for offline mode, drawn in code so there are no binaries to keep.
//
// Most carry registration marks, so a printed sheet shows at a glance whether the
// layout code changed the picture:
//   - the centre circle is only round if nothing was stretched
//   - the corners have 1, 2, 3 and 4 dots (clockwise from top left), so a missing
//     corner was cut off and one in the wrong place was turned or mirrored
//   - ticks every 10% along the edges show how much was cut off

export interface MockImage {
  description: string
  /**
   * 'generated': stands in for the picture fal.ai would have drawn.
   * 'upload':    handled as if the educator had uploaded it as a reference photo.
   */
  source: 'generated' | 'upload'
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp'
  render: () => Promise<Buffer>
}

export const DEFAULT_MOCK = 'square'

export const MOCK_IMAGES: Record<string, MockImage> = {
  // ── Shape ────────────────────────────────────────────────────────────────
  'square':   generated('Square with registration marks', () => card(1024, 1024)),
  'wide':     generated('Three times as wide as it is tall', () => card(1800, 600)),
  'tall':     generated('Three times as tall as it is wide', () => card(600, 1800)),
  'tiny':     generated('Low resolution, 96 px', () => card(96, 96)),

  // ── Subject ──────────────────────────────────────────────────────────────
  'cut-off':    generated('Subject already cut off at the right and bottom', () =>
    svgPng(1024, 1024, `<g transform="translate(80 80) scale(1.25)">${cardBody(1024, 1024)}</g>`)),
  'off-centre': generated('Small subject in one corner of a big empty picture', () =>
    svgPng(1400, 1000, `<g transform="translate(40 620) scale(0.33)">${cardBody(1024, 1024)}</g>`)),
  'pieces':     generated('Three separate pieces and some stray specks', () => svgPng(1024, 1024, PIECES)),
  'hole':       generated('Ring with a hole through it', () => svgPng(1024, 1024, HOLE)),
  'thin':       generated('Body with thin legs and antennae', () => svgPng(1024, 1024, THIN)),
  'soft-edge':  generated('Blurry edge and a faint shadow', () => svgPng(1024, 1024, SOFT_EDGE)),
  'pale':       generated('White subject that nearly vanishes on paper', () => svgPng(1024, 1024, PALE)),

  // ── Colouring pages ──────────────────────────────────────────────────────
  'cartoon':  generated('Flat colours with no outlines', () => svgPng(1024, 1024, CARTOON)),
  'outlined': generated('Cartoon with black outlines and dot eyes', () => svgPng(1024, 1024, OUTLINED)),
  'line-art': generated('Black and white drawing with solid wheels and specks', () => svgPng(1024, 1024, LINE_ART)),
  'comic':    generated('Comic hero with a nose joined to the mouth, an emblem and black shadows', comicHero),
  'shiny':    generated('Shaded ball with a bright highlight', () => svgPng(1024, 1024, SHINY)),
  'mug':      generated('Grainy photo of a mug, background removed', grainyMug),

  // ── Photos: no transparency, so the background would normally be removed ─
  'photo-landscape': upload('Landscape photo with a background', 'image/jpeg', () => photo(1600, 1200).jpeg().toBuffer()),
  'photo-portrait':  upload('Portrait photo with a background', 'image/jpeg', () => photo(1200, 1600).jpeg().toBuffer()),
  'photo-sideways':  upload('Portrait phone photo stored sideways (EXIF rotation)', 'image/jpeg', sidewaysPhoto),
  'photo-webp':      upload('Landscape photo saved as WEBP', 'image/webp', () => photo(1600, 1200).webp().toBuffer()),
}

/** The test image named by the interest, or the default one for any other interest. */
export function mockNameFor(interest: string): string {
  const name = interest.trim().toLowerCase().replace(/\s+/g, '-')
  return Object.hasOwn(MOCK_IMAGES, name) ? name : DEFAULT_MOCK
}

/** Stand-in for a fal.ai picture, as a PNG with an alpha channel. */
export async function mockGeneratedPng(interest: string): Promise<Buffer> {
  return sharp(await MOCK_IMAGES[mockNameFor(interest)].render()).ensureAlpha().png().toBuffer()
}

/**
 * When the interest names an 'upload' test image, returns the spec with that image
 * attached as the reference photo. A photo the user really uploaded always wins.
 */
export async function attachMockUpload(spec: WorksheetSpec): Promise<WorksheetSpec> {
  const mock = MOCK_IMAGES[mockNameFor(spec.interest)]
  if (spec.referenceImageDataUrl || mock.source !== 'upload') return spec
  return { ...spec, referenceImageDataUrl: toDataUrl(await mock.render(), mock.mimeType) }
}

export function listMockImages(): Array<{ name: string; description: string }> {
  return Object.entries(MOCK_IMAGES).map(([name, { description }]) => ({ name, description }))
}

export function toDataUrl(buffer: Buffer, mimeType: string): string {
  return `data:${mimeType};base64,${buffer.toString('base64')}`
}

// ─── Table helpers ────────────────────────────────────────────────────────────

function generated(description: string, render: () => Promise<Buffer>): MockImage {
  return { description, source: 'generated', mimeType: 'image/png', render }
}

function upload(description: string, mimeType: MockImage['mimeType'], render: () => Promise<Buffer>): MockImage {
  return { description, source: 'upload', mimeType, render }
}

// ─── Drawing ──────────────────────────────────────────────────────────────────

const INK = '#222222'

function svgDoc(w: number, h: number, body: string): Buffer {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`)
}

function svgPng(w: number, h: number, body: string): Promise<Buffer> {
  return sharp(svgDoc(w, h, body)).ensureAlpha().png().toBuffer()
}

function card(w: number, h: number): Promise<Buffer> {
  return svgPng(w, h, cardBody(w, h))
}

/** A rounded card with registration marks, on a transparent background. */
function cardBody(w: number, h: number): string {
  const u     = Math.min(w, h) / 100
  const inset = 5 * u
  return `
    <rect x="${inset}" y="${inset}" width="${w - inset * 2}" height="${h - inset * 2}" rx="${10 * u}"
      fill="#dbeafe" stroke="${INK}" stroke-width="${1.2 * u}"/>
    ${registrationMarks(w, h, inset)}`
}

function registrationMarks(w: number, h: number, inset: number): string {
  const u   = Math.min(w, h) / 100
  const cx  = w / 2
  const cy  = h / 2
  const out = 11 * u   // corner mark distance from the card edge

  const ticks: string[] = []
  for (let i = 1; i < 10; i++) {
    const len = (i === 5 ? 6 : 3.5) * u
    const x   = inset + ((w - inset * 2) * i) / 10
    const y   = inset + ((h - inset * 2) * i) / 10
    ticks.push(
      `M${x} ${inset}v${len}`, `M${x} ${h - inset}v${-len}`,
      `M${inset} ${y}h${len}`, `M${w - inset} ${y}h${-len}`,
    )
  }

  const corners: Array<[number, number, string]> = [
    [inset + out, inset + out, '#dc2626'],
    [w - inset - out, inset + out, '#2563eb'],
    [w - inset - out, h - inset - out, '#16a34a'],
    [inset + out, h - inset - out, '#ea580c'],
  ]

  return `
    <path d="${ticks.join('')}" stroke="${INK}" stroke-width="${0.7 * u}" fill="none"/>
    <circle cx="${cx}" cy="${cy}" r="${26 * u}" fill="#fef08a" stroke="${INK}" stroke-width="${1.2 * u}"/>
    <path d="M${cx - 32 * u} ${cy}h${64 * u}M${cx} ${cy - 32 * u}v${64 * u}" stroke="${INK}" stroke-width="${0.7 * u}"/>
    ${corners.map(([x, y, colour], i) => cornerMark(x, y, u, colour, i + 1)).join('')}`
}

/** A ringed target holding 1 to 4 dots, so each corner can be told apart in black and white. */
function cornerMark(x: number, y: number, u: number, colour: string, dots: number): string {
  const d = 2.2 * u
  const spots: Array<[number, number]> = [
    [[0, 0]],
    [[-d, 0], [d, 0]],
    [[0, -d], [-d, d], [d, d]],
    [[-d, -d], [d, -d], [-d, d], [d, d]],
  ][dots - 1] as Array<[number, number]>

  return `
    <circle cx="${x}" cy="${y}" r="${6 * u}" fill="#ffffff" stroke="${colour}" stroke-width="${1.2 * u}"/>
    ${spots.map(([dx, dy]) => `<circle cx="${x + dx}" cy="${y + dy}" r="${1.3 * u}" fill="${colour}"/>`).join('')}`
}

/** An opaque picture: the card in front of a busy background that reaches every edge. */
function photo(w: number, h: number): sharp.Sharp {
  const step = Math.min(w, h) / 12
  const blobs: string[] = []
  for (let row = 0; row * step <= h; row++) {
    for (let col = 0; col * step <= w; col++) {
      const shade = 90 + ((row * 37 + col * 61) % 110)
      blobs.push(`<circle cx="${col * step}" cy="${row * step}" r="${step * 0.6}" fill="rgb(${shade - 30},${shade},${shade - 50})"/>`)
    }
  }
  return sharp(svgDoc(w, h, `
    <rect width="${w}" height="${h}" fill="#6b7f4f"/>
    ${blobs.join('')}
    <g transform="translate(${w * 0.1} ${h * 0.1}) scale(0.8)">${cardBody(w, h)}</g>`))
    .flatten({ background: '#ffffff' })
}

/** The way phones save portrait photos: landscape pixels plus a "turn me" tag. */
async function sidewaysPhoto(): Promise<Buffer> {
  const upright = await photo(1200, 1600).png().toBuffer()
  return sharp(upright).rotate(270).withMetadata({ orientation: 6 }).jpeg().toBuffer()
}

/** Shaded and grainy like a camera picture, so colouring pages take it for a photo. */
async function grainyMug(): Promise<Buffer> {
  const { data, info } = await sharp(svgDoc(1024, 1024, MUG)).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  let seed = 1
  for (let i = 0; i < data.length; i += 4) {
    seed = (seed * 48271) % 2147483647   // the same grain every time
    const grain = (seed % 19) - 9
    for (let c = 0; c < 3; c++) data[i + c] = Math.max(0, Math.min(255, data[i + c] + grain))
  }
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer()
}

const PIECES = `
  <g fill="#fecaca" stroke="${INK}" stroke-width="12">
    <circle cx="270" cy="290" r="170"/>
    <rect x="600" y="120" width="300" height="300" rx="40"/>
    <path d="M512 600L820 930H204Z"/>
  </g>
  <g fill="${INK}"><circle cx="520" cy="80" r="3"/><circle cx="960" cy="560" r="3"/><circle cx="60" cy="700" r="3"/></g>`

const HOLE = `
  <path fill="#bbf7d0" stroke="${INK}" stroke-width="12" fill-rule="evenodd"
    d="M512 92a420 420 0 1 0 0.1 0ZM512 292a220 220 0 1 1 -0.1 0Z"/>`

const THIN = `
  <g stroke="${INK}" stroke-width="8" fill="none">
    <path d="M430 330L330 90M594 330L694 90M330 480L90 380M330 560H70M330 640L90 780M694 480L934 380M694 560H954M694 640L934 780"/>
  </g>
  <ellipse cx="512" cy="560" rx="200" ry="260" fill="#ddd6fe" stroke="${INK}" stroke-width="12"/>`

const SOFT_EDGE = `
  <defs>
    <filter id="fur" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="14"/></filter>
    <filter id="shadow" x="-40%" y="-80%" width="180%" height="260%"><feGaussianBlur stdDeviation="30"/></filter>
  </defs>
  <ellipse cx="540" cy="860" rx="330" ry="60" fill="#000000" opacity="0.35" filter="url(#shadow)"/>
  <circle cx="512" cy="480" r="320" fill="#d6a870" filter="url(#fur)"/>
  <circle cx="410" cy="430" r="34" fill="${INK}"/><circle cx="614" cy="430" r="34" fill="${INK}"/>`

const PALE = `
  <circle cx="512" cy="600" r="300" fill="#ffffff"/>
  <circle cx="512" cy="270" r="190" fill="#fdfdfd"/>
  <circle cx="450" cy="240" r="16" fill="#e5e5e5"/><circle cx="574" cy="240" r="16" fill="#e5e5e5"/>`

/** Body, cab, window, two tyres and two hubs: seven shapes. */
const CARTOON = `
  <rect x="80" y="330" width="560" height="380" rx="30" fill="#e23b3b"/>
  <path d="M640 430H800L940 570V710H640Z" fill="#f6b73c"/>
  <path d="M700 480H785L860 560H700Z" fill="#9fd8f5"/>
  <circle cx="270" cy="720" r="120" fill="#2b2f36"/><circle cx="270" cy="720" r="55" fill="#c9d1d9"/>
  <circle cx="760" cy="720" r="120" fill="#2b2f36"/><circle cx="760" cy="720" r="55" fill="#c9d1d9"/>`

/** Both halves of the face are the same colour, so only the drawn lines separate anything. */
const OUTLINED = `
  <g stroke="#111111" stroke-width="16" stroke-linecap="round">
    <circle cx="512" cy="530" r="380" fill="#ffd84d"/>
    <path d="M512 156V430" fill="none"/>
    <path d="M330 690Q512 830 694 690" fill="none"/>
  </g>
  <circle cx="370" cy="500" r="26" fill="#111111"/><circle cx="654" cy="500" r="26" fill="#111111"/>`

const LINE_ART = `
  <rect width="1024" height="1024" fill="#ffffff"/>
  <g stroke="#000000" stroke-width="12" fill="none">
    <rect x="120" y="340" width="500" height="340"/>
    <path d="M620 440H780L900 560V680H620"/>
  </g>
  <circle cx="280" cy="700" r="110" fill="#000000"/><circle cx="280" cy="700" r="40" fill="#ffffff"/>
  <circle cx="760" cy="700" r="110" fill="#000000"/><circle cx="760" cy="700" r="40" fill="#ffffff"/>
  <g fill="#000000"><circle cx="200" cy="420" r="3"/><circle cx="450" cy="450" r="2"/><circle cx="700" cy="520" r="3"/></g>`

const SHINY = `
  <defs>
    <radialGradient id="ball" cx="0.35" cy="0.3" r="0.8">
      <stop offset="0" stop-color="#ffffff"/><stop offset="0.2" stop-color="#ff8f7a"/>
      <stop offset="0.6" stop-color="#d92b1c"/><stop offset="1" stop-color="#5e0d06"/>
    </radialGradient>
  </defs>
  <circle cx="512" cy="512" r="430" fill="url(#ball)"/>`

// The rim is at the top, the handle on the right, and a round badge in the middle of the front
const MUG = `
  <defs>
    <linearGradient id="side"><stop offset="0" stop-color="#7fb0d8"/><stop offset="0.35" stop-color="#5b93c4"/><stop offset="1" stop-color="#2b5a86"/></linearGradient>
    <linearGradient id="inside"><stop offset="0" stop-color="#e8e2d4"/><stop offset="1" stop-color="#cfc6b2"/></linearGradient>
  </defs>
  <path d="M690 380C960 340 960 760 690 720" fill="none" stroke="#3b6c99" stroke-width="70"/>
  <path d="M120 230V800C120 900 700 900 700 800V230Z" fill="url(#side)"/>
  <ellipse cx="410" cy="230" rx="290" ry="100" fill="url(#inside)"/>
  <circle cx="400" cy="600" r="110" fill="#f2c14e"/>`

// Drawn at 1200 x 900, flying up to the right
const PEN = 'stroke="#111" stroke-width="9" stroke-linejoin="round" stroke-linecap="round"'
const COMIC = `<g transform="rotate(-14 600 450)">
<path d="M330 520C230 520 150 590 60 560C110 640 260 640 370 580Z" fill="#8b5a34" ${PEN}/>
<g ${PEN}><path d="M330 395L215 370L245 410L170 420L245 445L205 485L330 465Z" fill="#ff8c1a"/><path d="M325 412L262 405L280 428L330 445Z" fill="#ffe066"/></g>
<rect x="320" y="372" width="230" height="110" rx="45" fill="#9aa5b1" ${PEN}/><path d="M390 372V482M455 372V482" ${PEN} fill="none"/>
<path d="M420 560C360 600 300 640 262 700L330 745C380 690 440 650 500 625Z" fill="#1f8a8a" ${PEN}/><path d="M262 700L205 735C190 775 250 800 290 785L330 745Z" fill="#e4572e" ${PEN}/>
<path d="M340 470C420 420 640 420 760 470C800 520 780 590 720 620C600 660 420 640 350 580C325 550 325 500 340 470Z" fill="#27a5a5" ${PEN}/>
<path d="M360 590C450 645 610 655 722 618C745 606 765 585 772 565C660 612 480 612 352 560Z" fill="#111"/>
<path d="M560 470C640 455 710 465 750 485C765 520 755 555 720 575C660 590 600 585 560 565C540 535 540 500 560 470Z" fill="#f6e7c1" ${PEN}/>
<path d="M600 522C630 495 670 495 695 522C670 549 630 549 600 522ZM600 522L575 500V544Z" fill="#e4572e" stroke="#111" stroke-width="6" stroke-linejoin="round"/>
<path d="M770 440C720 400 640 385 560 345C520 330 470 340 430 320C450 370 520 385 560 400C620 430 690 470 750 500Z" fill="#f2c230" ${PEN}/>
<path d="M700 590C790 600 880 590 960 560L945 505C880 525 800 530 735 520Z" fill="#27a5a5" ${PEN}/><path d="M945 498C990 480 1050 485 1062 520C1070 560 1010 590 958 570Z" fill="#f2c230" ${PEN}/><path d="M1000 500L1035 512M1002 530L1040 536" ${PEN} fill="none"/>
<circle cx="765" cy="300" r="34" fill="#8b5a34" ${PEN}/><circle cx="925" cy="305" r="34" fill="#8b5a34" ${PEN}/>
<path d="M715 400C710 310 770 265 845 265C925 265 985 320 978 405C972 480 910 515 845 515C780 515 722 475 715 400Z" fill="#a56a3e" ${PEN}/>
<path d="M775 440C790 405 830 400 850 415C870 400 915 405 928 440C930 485 890 505 850 505C810 505 772 485 775 440Z" fill="#f6e7c1" ${PEN}/>
<path d="M722 345C780 325 910 325 972 345V385C910 372 780 372 722 385Z" fill="#5b3a8c" ${PEN}/>
<circle cx="800" cy="360" r="46" fill="#cfefff" ${PEN}/><circle cx="902" cy="360" r="46" fill="#cfefff" ${PEN}/><circle cx="812" cy="364" r="15" fill="#111"/><circle cx="892" cy="364" r="15" fill="#111"/>
<ellipse cx="850" cy="424" rx="24" ry="16" fill="#111"/><path d="M850 440V458M815 462Q850 490 888 462" ${PEN} fill="none"/>
</g>`

/** Saved as a JPEG first, because comic art from the web comes with that noise in its flat colours. */
async function comicHero(): Promise<Buffer> {
  const drawing = svgDoc(1200, 900, COMIC)
  const colours = await sharp(drawing).flatten({ background: '#8a8577' }).jpeg({ quality: 88 }).toBuffer()
  const alpha   = await sharp(drawing).ensureAlpha().extractChannel('alpha').toBuffer()
  return sharp(colours).joinChannel(alpha).png().toBuffer()
}
