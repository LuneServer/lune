---
version: 1
slug: "web-src-components-library-librarypage-tsx"
primary_target: "web/src/components/library/LibraryPage.tsx"
related_targets: ["web/src/components/library/LibraryPreview.tsx,web/src/components/MediaCard.tsx,web/src/components/SeriesCard.tsx"]
---

# Library pages

Scope: a library (Movies, TV Shows, Anime, other) in poster mode and list mode: LibraryPage, its preview card, the chip row, the Sort menu and the Filters sheet, plus the shared poster cards (MediaCard, SeriesCard) and rating marks. Mode: Experience. Audience: household members browsing for an idea, in libraries of roughly 300 to 1,500 titles.

Job: find something to watch without knowing what yet. Wrong if: a row of filter dropdowns, or it doesn't feel like Home.

Constraints: keep every existing function (genre, age rating, year/decade, score, watched state, favourites, anime All/Series/Films, poster and list views, sort, paging with the load-more sentinel, search results). Library ACLs, max content rating and signed URLs untouched; no server or API changes. Lives in the floating glass rail shell; DESIGN.md governs tokens and rules.

## Direction contract

THESIS: A wall of posters with a big preview card beside it: rest on any poster and its artwork, rating, synopsis and Play appear beside it, and the room takes on its colour. It refuses the category default of a bare poster grid under a row of filter dropdowns.

OWN-WORLD: Lune's screen-lit room: the hovered title's poster, blurred past recognition, tints the whole page behind the glass rail. Silver type, tight bold display (44px library name). A glass preview card with a 16:9 artwork tile and the title set on it, one white Play/Resume pill, a glass Details pill and a round Watchlist button. Glass chips for genres (the active one solid silver), glass Shuffle / Sort / Filters pills, a glass Filters sheet of chips. Posters are 16px-radius artwork with no box, lifting on hover; the previewed one carries a silver ring. Rating marks are one quiet label style for every source.

STORY: The viewer opens Movies, sweeps across posters and watches the card beside them answer: what it is, how good, how long, what happens. One tap narrows by genre or to unwatched; Shuffle picks for them. When something lands, they press Play in the card, or open Details. Phones and tablets get the wall alone; a tap opens the title.

FIRST VIEWPORT: Library name and count top-left; Shuffle, Sort and Filters top-right; the genre chip row under it, fading at the right edge. Below: the preview card on the left (sticky as the wall scrolls), a four-column poster wall on the right with the previewed poster ringed, the page tinted by its poster.

FORM: Preview beside the wall; position 7 of 7 grounded structures (dealt index 7, the roll). seed:9f59b0695510cbb3

FINISH: "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
