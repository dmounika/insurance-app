# ABC Insurance — In-App Dashboard

React + TypeScript take-home assignment: a customer data grid with RBAC, large-document streaming, and a document workspace (edit, split, merge, delete, comments, annotations).

> **Design documentation:** See [DESIGN.md](./DESIGN.md) for architecture, decisions, assumptions, scalability, RBAC, and document loading strategy.

## Quick start

```bash
npm install
npm run dev      # http://localhost:5173
npm run test:run # unit tests
npm run build    # production build
```

## Demo walkthrough

1. **Landing page (`/`)** — 20,000 customer records in a virtualized grid with search, status filter, and sort.
2. **Row actions** — Edit / Delete / Assign (permission-gated). Click a row or **Open** to enter the document workspace.
3. **Role switcher** (header) — Switch between **Admin**, **Agent**, and **Viewer** to see RBAC in action. Data refetches after role change.
4. **Document workspace (`/document/:id`)** — Streams a large PDF (150 MB–1 GB simulated), then edit pages, split/merge/delete, add comments and annotations.

## Architecture overview

```
src/
├── api/                    # Mock “backend” — authorization enforced here
│   ├── mockCustomers.ts    # 20k records, list/filter/sort, mutations
│   ├── mockDocuments.ts    # Manifest + HTTP Range chunk simulation
│   └── mockDocumentEditor.ts # Page ops, comments, annotations
├── auth/                   # RBAC policy + session (demo users)
├── components/
│   ├── VirtualizedTable.tsx    # Main grid (react-window + infinite query)
│   └── documents/              # Document workspace UI
├── hooks/
│   ├── useDocumentStream.ts    # Progressive byte streaming
│   └── useDocumentEditor.ts    # React Query mutations for page ops
├── lib/gridSession.ts          # Grid ↔ workspace scroll handoff
└── pages/
    ├── Dashboard.tsx
    └── DocumentWorkspace.tsx
```

### Mock API as backend

There is **no real HTTP server**. All data comes from `src/api/mock*.ts` modules that:

- Filter, sort, and paginate before returning data
- Enforce permissions and throw `ForbiddenError` on unauthorized mutations
- Return per-row `allowedActions` for the UI

This mirrors a production pattern: **backend is the source of truth; frontend reflects API flags for UX only.**

UI components do **not** import `auth/permissions.ts` directly (except route guards).

## Requirements coverage

| Requirement | Approach | Key files |
|-------------|----------|-----------|
| **20k+ grid** | Virtualization (`react-window`) + infinite scroll (200 rows/page) | `VirtualizedTable.tsx`, `mockCustomers.ts` |
| **Sort / filter** | Server-side in mock API; debounced search | `Dashboard.tsx`, `fetchCustomers()` |
| **Row actions** | Edit / Delete / Assign + Open document | `VirtualizedTable.tsx` |
| **RBAC** | Record filtering + `allowedActions` + mutation guards | `auth/permissions.ts`, `mockCustomers.ts` |
| **Row → document** | Prefetch manifest on hover; save grid session; navigate | `VirtualizedTable.tsx`, `gridSession.ts` |
| **Large documents** | Metadata-first, 2 MB range chunks, stream progress, pause/resume | `useDocumentStream.ts`, `DocumentStreamPanel.tsx` |
| **Document ops** | Split, merge, delete, rotate, label edit, comments, annotations | `DocumentEditor.tsx`, `mockDocumentEditor.ts` |

## Design decisions

### Grid: virtualization + infinite scroll (not page numbers)

Rendering 20,000 DOM rows would freeze the browser. The grid uses:

- **`react-window`** — only visible rows are mounted (~10–15 at a time)
- **`useInfiniteQuery`** — fetches 200-row pages as the user scrolls
- **`keepPreviousData`** — avoids flicker when filters change

### Documents: range streaming (not full download)

Large PDFs (150 MB–1 GB) are never loaded into memory at once:

1. **Manifest** loads first (title, size, page count)
2. **Range chunks** (2 MB) stream progressively via `fetchDocumentRange`
3. **Preview cap** — demo stops at ~12 MB of preview bytes; production would use pdf.js with `Range` headers against a CDN
4. **Page preview** — one page at a time via `fetchPagePreview` (mock text summary)

The stream panel supports **Pause** and **Resume** for long-running loads.

### RBAC roles

| Role | Records | Edit | Delete | Assign | View docs |
|------|---------|------|--------|--------|-----------|
| Admin | All | ✓ | ✓ | ✓ | ✓ |
| Agent | Unassigned + own | Own only | ✗ | Unassigned only | Own only |
| Viewer | All | ✗ | ✗ | ✗ | ✓ |

Switch roles in the header to demo. Mutations that bypass disabled UI still fail with `ForbiddenError`.

## Known demo limits (intentional)

These are scoped for a browser-based interview demo, not production:

| Limit | Why | Production path |
|-------|-----|-----------------|
| In-memory mock API | No backend setup | Replace `src/api/*` with REST/GraphQL clients |
| 100 editor pages max | Keeps mock state manageable | Lazy-load page index from byte ranges |
| 12 MB stream preview cap | Avoid holding large blobs in JS heap | pdf.js range transport; never download full file |
| No real PDF rendering | Focus on architecture, not pdf.js integration | Wire `fetchPagePreview` → range → canvas |
| In-memory document store | Ops lost on refresh | Persist to API + optimistic React Query updates |
| Stat cards hardcoded | Cosmetic dashboard chrome | Drive from `fetchCustomers` totals |

## Error handling & recovery

| Surface | Behavior |
|---------|----------|
| Customer grid load failure | Error alert + **Retry** |
| Document manifest failure | Error alert + **Retry** |
| Document editor load failure | Error alert + **Retry** |
| Stream failure | Error message + **Resume** in stream panel |
| Grid mutations (edit/delete) | Optimistic update with rollback on error |
| Document mutations | Error alert; no optimistic update (safer for structural ops) |

## Testing

```bash
npm run test:run
npm run test:coverage
```

Vitest + React Testing Library. Key coverage includes `VirtualizedTable`, `DocumentEditor` (100% line/branch coverage), and document subcomponents.

## With more time

- Replace mock modules with a real API boundary
- Integrate **pdf.js** with HTTP Range for true large-PDF viewing
- Lazy page-index loading beyond 100 pages
- Rehydrate grid filters from `gridSession` on return from workspace
- Prune infinite-query cache to bound memory on very long scroll sessions
- Persist document operations and add conflict detection (`updatedAt` / ETags)

## Responsive design

The UI adapts for mobile, tablet, and desktop:

- **Mobile (<768px):** Collapsible sidebar drawer with overlay; stacked dashboard filters; horizontal scroll for the data grid; document editor stacks viewer → comments → page list
- **Tablet:** Reduced virtual list height; compact workspace panels
- **Desktop:** Full sidebar + multi-column document layout

See `src/styles/global.css` and `src/hooks/useMediaQuery.ts` for breakpoints.

## Tech stack

- React 19, TypeScript, Vite
- TanStack Router, TanStack Query
- react-window (virtualization)
- react-bootstrap (UI)
- Vitest, Testing Library

## Export source code to Word

To regenerate a single Word document with all project source files (for team sharing):

```bash
npm install docx --no-save
node scripts/export-code-to-docx.mjs
```

Output: `ABC-Insurance-In-App-Source-Code.docx` in the project root (includes `src/`, config files, README, and DESIGN.md).
