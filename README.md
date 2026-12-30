# worksheet-app

Printable learning worksheets personalised to a child's interests.

Type what a child is into (dinosaurs, fire trucks, King Tut), pick an activity, and the app returns
a print-ready PDF built around it. It is for teachers and other educational professionals,
especially those working with neurodivergent children. Their special interests can be very niche,
and a worksheet built around that interest is one a student will actually want to do.

Today it makes mazes, word searches, cutting-practice sheets and colouring pages. The child's first name (optional)
goes in the title, and a photo of the thing they're into (their own toy truck, say) can replace the
generated picture. The app doesn't store or log the name or the photo; a photo used for a cutting
sheet or colouring page is sent to fal.ai to remove its background.

AI image generation (fal.ai) supplies the artwork. The puzzles, the cutting outline and the PDF
layout are generated in code.

**Live:** https://worksheet-app.pages.dev. The API is on Render's free tier, so the first request
after a quiet spell can take 30–60 s while it wakes up.

Planned work is listed in [ROADMAP.md](ROADMAP.md).

## Stack

| Layer | Tech |
|---|---|
| Frontend | Vite + React + TypeScript + Tailwind |
| API | Hono on Node (Render in production) |
| PDF | PDFKit + svg-to-pdfkit |
| Icons | fal.ai (Ideogram text-to-image + Birefnet background removal) with in-memory cache |
| Shared types | Zod schemas in `packages/shared` |
| Monorepo | pnpm workspaces |

## Setup

```bash
# Prerequisites: Node 20+, pnpm 9+
npm install -g pnpm

# Install all dependencies
pnpm install

# Copy env file and fill in your fal.ai key (optional for dev — placeholder icons work without it)
cp apps/api/.env.example apps/api/.env

# Start both frontend and API in parallel
pnpm dev
```

Frontend runs at http://localhost:5173  
API runs at http://localhost:3001

## Environment variables

`apps/api/.env`:
```
FAL_API_KEY=your_key_here        # get one free at fal.ai
FRONTEND_URL=http://localhost:5173
NODE_ENV=development
OFFLINE_MODE=false               # true = use test images, never call fal.ai
```

`apps/frontend/.env`:
```
VITE_API_URL=http://localhost:3001
```

## Offline mode

For working on layout without spending fal.ai credits. Set `OFFLINE_MODE=true` in `apps/api/.env`
and restart the API. Sheets are then built from test images, and nothing is sent to fal.ai even if
a key is set. It is ignored when `NODE_ENV=production`.

`pnpm dev` shows an "Offline mode" box above the form with a list of the test images. Picking one
puts its name in the interest field; any other interest uses `square`.

| Test image | What it checks |
|---|---|
| `square`, `wide`, `tall` | Stretching and cropping, at different shapes |
| `tiny` | Low-resolution pictures |
| `cut-off` | A subject that is already cut off at the picture's edge |
| `off-centre` | A small subject in a large empty picture |
| `pieces`, `hole`, `thin`, `soft-edge` | Cutting outlines around awkward shapes |
| `pale` | A white subject on white paper |
| `cartoon`, `outlined`, `comic`, `line-art`, `shiny`, `mug` | Colouring pages: flat colours, outlines and eyes, comic art with a whole face, solid black areas, shading, a photo with its background removed |
| `photo-landscape`, `photo-portrait` | Uploads that still have their background |
| `photo-sideways` | Phone photos stored sideways with an EXIF rotation tag |
| `photo-webp` | WEBP uploads |

Reading the marks: the centre circle is round unless the picture was stretched. The corners have 1,
2, 3 and 4 dots clockwise from the top left, so a missing corner was cut off and a misplaced one was
turned or mirrored.

Offline mode doesn't remove backgrounds: an uploaded photo keeps its own, so its cutting line is a
rectangle. An upload that is already transparent works as usual.

To make every sheet for every test image at once:

```bash
cd apps/api
pnpm mock-sheets            # all of them
pnpm mock-sheets tall pale  # just these
```

PDFs go to `apps/api/src/scripts/test-output/mock-sheets/`. The images are drawn in
`apps/api/src/services/mockImages.ts`; add one there and it shows up everywhere.

## Project structure

```
worksheet-app/
├── apps/
│   ├── frontend/          # Vite + React UI
│   │   └── src/
│   │       └── WorksheetForm.tsx
│   └── api/               # Hono API
│       └── src/
│           ├── index.ts           # Route handlers (thin controllers)
│           ├── models/            # TEED weights and licence
│           ├── services/
│           │   ├── maze.ts              # Maze generator + SVG renderer
│           │   ├── icons.ts             # Cache-first icon service (maze worksheets)
│           │   ├── cuttingIcon.ts       # Ideogram text-to-image for cutting worksheets
│           │   ├── backgroundRemoval.ts # fal-ai/birefnet/v2 + subject normalisation
│           │   ├── mockImages.ts        # Test images for offline mode
│           │   ├── colouringPicture.ts  # Ideogram black and white drawing for colouring pages
│           │   ├── lineArt.ts           # Turns any picture into colouring-page lines
│           │   ├── photoLines.ts        # Lines for photos, for lineArt.ts
│           │   ├── teed.ts              # TEED edge-detection model, run in plain TypeScript
│           │   ├── masks.ts             # Pixel-mask helpers for the outline and line-art code
│           │   ├── outline.ts           # Cutting outline: distance-transform contour tracer
│           │   └── pdf.ts               # PDFKit worksheet builder
│           └── scripts/
│               ├── test-images/          # Input PNGs for the debug scripts (PNGs gitignored)
│               ├── test-output/          # Artifacts written here (gitignored)
│               ├── generateMockSheets.ts # Make a PDF from every offline test image
│               ├── generateTestImage.ts  # Fetch a real AI image into test-images/
│               └── testOutline.ts        # Step-by-step debugger for the original sharp + potrace outline
└── packages/
    └── shared/
        └── src/
            └── types.ts   # WorksheetSpec + all shared types (Zod)
```

## Adding a new activity type

1. Add the generator in `apps/api/src/services/` (e.g. `tracing.ts`)
2. Handle it in `apps/api/src/index.ts` — a case in the `switch` if it uses the standard `buildPdf` layout, or its own branch plus a builder in `services/pdf.ts` (like cutting and word search)
3. Add the value to the `ActivityType` enum in `packages/shared/src/types.ts`
4. Add it to the activity dropdown list in `apps/frontend/src/WorksheetForm.tsx` — the list is hardcoded there, with an `enabled` flag that hides unfinished activities in production

## Debug scripts

### Generate a test image (`generateTestImage.ts`)

Fetches a real AI-generated PNG using the exact same Ideogram endpoint, prompt, and parameters as the cutting worksheet pipeline, and saves the unmodified result to `test-images/`. Use this to build up a set of realistic inputs for `testOutline.ts` without having to manually source transparent PNGs.

```bash
cd apps/api
npx tsx src/scripts/generateTestImage.ts dinosaur
npx tsx src/scripts/generateTestImage.ts "fire truck"
```

Requires `FAL_API_KEY` to be set in `apps/api/.env`. The image is saved as `test-images/{interest}.png` (multi-word interests are slugified: `fire truck` → `fire-truck.png`).

**How it works:** calls `fal-ai/ideogram/v3/generate-transparent` with `style_type: GENERAL`, `magic_prompt: OFF`, and `rendering_speed: QUALITY` — the same settings as `services/cuttingIcon.ts`. The image URL returned by Ideogram is fetched and written to disk with no post-processing, so what you see in `test-images/` is exactly what the outline pipeline receives.

### Original outline approach (`testOutline.ts`)

Runs the first version of the cutting outline (sharp `threshold` → sharp `dilate` → potrace) step by step against every PNG in `test-images/`, at all three difficulty levels. Every intermediate mask is written to `test-output/`, plus a `{image}-{difficulty}-6-composite.png` that overlays the traced cut line in red on the original image.

This is not the production pipeline: `services/outline.ts` replaced this approach with a distance-transform contour tracer. The script is kept for reference, which is why `potrace` remains a dev dependency.

Note: on a white-on-black mask, sharp's `dilate()` shrinks the shape and `erode()` grows it — compare `{image}-2-threshold.png` with `{image}-{difficulty}-3-dilated.png`.

```bash
# Drop transparent PNGs into the input folder
apps/api/src/scripts/test-images/

# Run from apps/api
cd apps/api
npx tsx src/scripts/testOutline.ts
```

## Colouring page — how the lines are made

It runs on our own server, with no GPL tracing library. `services/lineArt.ts` looks at the picture and
picks one of three ways:

**Cartoons and flat artwork** are split into closed shapes, with no AI:

1. Find the subject, from transparency or a plain white surround.
2. Find lines already drawn in the picture, such as a cartoon's black outlines.
3. Flatten the rest into a few colours and split it into shapes.
4. Merge shapes that are too small or too narrow to colour, or that are only separated by soft shading.
5. Draw the shape borders and the outline. Small dark round marks, such as eyes and noses, stay solid.

**Photos** go through [TEED](https://github.com/xavysp/TEED), a very small edge-detection model
(59,000 numbers, MIT licence). `services/teed.ts` runs it in plain TypeScript and
`services/photoLines.ts` tidies the result: weak and short lines go, eyes and other small rings stay,
and lines are joined to the outline. The background has to be removed *first*. Otherwise the
background's lines come too, and the subject's own outline goes missing.

**Black and white drawings** keep their own lines, evened out, with solid black areas hollowed. That
is the normal case for a typed interest, where Ideogram draws the page.

Difficulty sets line thickness and how much detail survives (`COLOURING_LEVELS` and `PHOTO_LEVELS`, in
points on the page).

It works well on cartoons, vehicles, toys and other things with clear edges. Shaggy fur turns into
scratchy strokes, and on Easy a dark, furry face can lose an eye or its nose.

### Memory

The API has 512 MB. Colouring pages are drawn one at a time (`lib/oneAtATime.ts`), and in production
the server restarts itself once at startup with memory settings that need to be there from the start
(`lib/lowMemory.ts`, Node 22.15 or later). On older versions it logs which settings to add by hand.

## Cutting worksheet — user photo flow

When a user uploads a reference photo for a cutting worksheet, the API runs it through a background-removal pipeline before generating the cutting outline:

1. **Transparency check** — if the image already has significant transparent pixels (e.g. it was exported with a transparent background), the bg-removal step is skipped.
2. **Background removal** — `fal-ai/birefnet/v2` isolates the foreground subject and returns a transparent-background PNG.
3. **Normalisation** — the subject is cropped to its bounding box, padded proportionally, and resized if over 1800 px.
4. **Outline tracing** — the distance-transform contour tracer in `services/outline.ts` generates a dashed cutting path scaled to the chosen difficulty level.

If no photo is uploaded, the cutting icon is generated from the interest text via Ideogram (`services/cuttingIcon.ts`) and follows the same outline/PDF steps.

## Deploying

```bash
# Frontend → Cloudflare Pages (auto-deploys on push to main)
pnpm --filter @worksheet/frontend build
# Build output: apps/frontend/dist

# API → Render (auto-deploys on push to main)
# Build command: cd ../.. && pnpm install && pnpm --filter @worksheet/api build
# Start command: node dist/index.js
```

## License

[MIT](LICENSE). The TEED model in `apps/api/src/models/` is also MIT, © Xavier Soria Poma; see the licence there.
