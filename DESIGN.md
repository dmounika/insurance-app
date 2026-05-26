# Design Document — ABC Insurance In-App Dashboard

This document describes the architecture, decisions, assumptions, and strategies used in this take-home assignment. It is intended for technical review and interview discussion.

**Related:** [README.md](./README.md) (setup & demo) · **Stack:** React 19, TypeScript, Vite, TanStack Router, TanStack Query, react-window

---

## Table of contents

1. [System overview](#1-system-overview)
2. [Architecture](#2-architecture)
3. [Architecture decisions](#3-architecture-decisions)
4. [Assumptions](#4-assumptions)
5. [Scalability](#5-scalability)
6. [RBAC strategy](#6-rbac-strategy)
7. [Document loading strategy](#7-document-loading-strategy)
8. [Trade-offs summary](#8-trade-offs-summary)
9. [Production evolution](#9-production-evolution)

---

## 1. System overview

The application is a single-page insurance dashboard with two primary user flows:

| Flow | Route | Purpose |
|------|-------|---------|
| **Customer grid** | `/` | Browse, filter, sort, and act on 20,000+ customer records |
| **Document workspace** | `/document/:id` | View and edit large PDF documents (150 MB–1 GB simulated) per customer |

There is **no real HTTP backend**. All server behaviour is simulated by modules in `src/api/`, which enforce authorization, validation, and business rules as a production API would.

```mermaid
flowchart TB
  subgraph UI["Presentation layer"]
    Dashboard["Dashboard.tsx"]
    VTable["VirtualizedTable"]
    Workspace["DocumentWorkspace"]
    Editor["DocumentEditor"]
  end

  subgraph State["Client state"]
    RQ["TanStack Query cache"]
    Router["TanStack Router"]
    Session["gridSession / AuthContext"]
  end

  subgraph API["Mock API (backend contract)"]
    Customers["mockCustomers.ts"]
    Documents["mockDocuments.ts"]
    DocEditor["mockDocumentEditor.ts"]
  end

  subgraph Auth["Authorization"]
    Perms["permissions.ts"]
    SessionAuth["session.ts"]
  end

  Dashboard --> VTable
  Workspace --> Editor
  VTable --> RQ
  Editor --> RQ
  RQ --> Customers
  RQ --> Documents
  RQ --> DocEditor
  Customers --> Perms
  Documents --> Perms
  DocEditor --> Perms
  Perms --> SessionAuth
  VTable --> Session
```

---

## 2. Architecture

### 2.1 Layering & component boundaries

| Layer | Responsibility | Key files |
|-------|----------------|-----------|
| **Pages** | Route composition, loading/error shells | `Dashboard.tsx`, `DocumentWorkspace.tsx` |
| **Feature components** | Grid UX, document editor layout, toolbars | `VirtualizedTable.tsx`, `documents/*` |
| **Hooks** | Data fetching, streaming, mutations | `useDocumentEditor.ts`, `useDocumentStream.ts` |
| **Mock API** | Data access, authz, validation, DTO shaping | `src/api/mock*.ts` |
| **Auth policy** | Role/permission rules (shared with API) | `auth/permissions.ts` |
| **Cross-route bridge** | Grid ↔ workspace continuity | `lib/gridSession.ts` |

**Principle:** UI components render data and handle interaction. They do **not** compute permissions or filter records. The mock API returns ready-to-render DTOs including `allowedActions` and `DocumentPermissions`.

### 2.2 State management

| State type | Mechanism | Example |
|------------|-----------|---------|
| **Server state** | TanStack Query | Customer pages, manifest, editor state, page preview |
| **URL state** | TanStack Router | `/document/$id`, optional `?doc=` |
| **Local UI state** | React `useState` | Active page, merge selection, annotation tool |
| **Session handoff** | `sessionStorage` | Scroll offset, selected customer when navigating grid → workspace |
| **Auth identity** | `AuthContext` + `session.ts` | Current demo user (admin / agent / viewer) |

Query keys include **user identity** so permission changes never serve stale cached rows:

```ts
['customers', { userId, query, statusFilter, sortKey, sortDir }]
['document-editor', documentId]
['document-manifest', customerId]
```

On role switch, the header invalidates customer and document queries to force a refetch under the new identity.

### 2.3 Data fetching & caching

**Customer grid**

- `useInfiniteQuery` with `pageSize = 200`
- `placeholderData: keepPreviousData` — avoids empty/flicker state when filters change
- Debounced search (300 ms) to reduce fetch churn
- Prefetch document manifest on row hover

**Document workspace**

- Manifest fetched first (metadata only)
- Byte stream loaded progressively via range chunks
- Editor state fetched once per document; mutations replace cache on success
- Page preview fetched per active page (`staleTime: 60s`)

### 2.4 Backend API contract (assumed shape)

Even though implemented in-process, the mock modules model these REST-like endpoints:

| Operation | Contract |
|-----------|----------|
| `GET /customers` | Query params: `page`, `pageSize`, `query`, `statusFilter`, `sortKey`, `sortDir`. Returns `{ items[], total, page, pageSize }` with `allowedActions` on each item. |
| `PATCH /customers/:id` | Partial update; 403 if not allowed |
| `DELETE /customers/:id` | 403 if not allowed |
| `POST /customers/:id/assign` | Assign to user; agent may only assign unassigned records |
| `GET /customers/:id/documents` | Manifest only (no bytes) |
| `GET /documents/:id/range` | `Range: bytes=start-end`; returns chunk + total size |
| `GET /documents/:id/editor` | Page index, comments, annotations, permissions |
| `POST /documents/:id/pages/*` | Split, merge, delete, rotate, comment, annotate |

Replacing mocks with real HTTP clients should not require restructuring UI components — only the `src/api/` implementations.

### 2.5 Where enforcement lives

| Concern | Enforced in | UI behaviour |
|---------|-------------|--------------|
| Record visibility | `fetchCustomers()` → `canAccessRecord()` | Only visible rows returned |
| Row action permissions | `getAllowedActionsForRecord()` + `assertAllowedActions()` | Buttons disabled from API flags |
| Document read access | `assertCanViewDocuments()`, route `beforeLoad` | Open hidden / redirect |
| Document mutations | `assertPerm()` in `mockDocumentEditor.ts` | Toolbar disabled; 403 on bypass |
| Business validation | API (e.g. consecutive merge, min one page) | Error alert in UI |

**Critical rule:** UI components do **not** import `auth/permissions.ts`. Authorization is enforced at the API boundary; the UI reflects `allowedActions` / `DocumentPermissions` for UX only.

---

## 3. Architecture decisions

### 3.1 Grid: virtualization + infinite scroll (not page-number pagination)

**Problem:** 20,000 DOM rows cause layout thrashing and high memory use.

**Decision:** Combine three techniques:

1. **Server-side filter/sort/pagination** — API returns 200 rows per request
2. **Infinite scroll** — `useInfiniteQuery` loads next page near scroll end
3. **DOM virtualization** — `react-window` renders only visible rows (~10–15)

**Why not page numbers alone?** Pagination reduces network payload but does not fix render cost if all rows were mounted. Virtualization alone does not reduce data transfer. Together they address both bottlenecks.

**Scrollbar behaviour:** `rowCount` uses server-reported `total` so the scrollbar represents the full 20k dataset even when only a subset is loaded.

### 3.2 Mock API as backend boundary

**Decision:** Implement all data access and authorization in `src/api/` rather than scattering logic in components.

**Rationale:**

- Demonstrates where production enforcement would live
- Enables swapping mocks for real HTTP without rewriting UI
- Keeps components testable (mock the API module)

### 3.3 TanStack Query for server state

**Decision:** Use React Query for all remote data; avoid duplicating server state in React context.

**Rationale:**

- Built-in caching, deduplication, background refetch
- Optimistic update support with rollback
- Query invalidation on role change

### 3.4 Optimistic vs pessimistic updates

| Operation | Strategy | Rationale |
|-----------|----------|-----------|
| Edit / delete / assign customer | **Optimistic** | Simple field changes; easy rollback on 403 |
| Split / merge / delete page | **Pessimistic** | Structural changes renumber pages and affect comments/annotations |
| Comments / annotations | **Pessimistic** | Authoritative server state preferred |

### 3.5 Grid → workspace transition

**Decision:** Save grid context to `sessionStorage` before navigation; restore scroll and highlight on return.

**Saved:** scroll offset, filters, sort, selected customer ID  
**Not yet restored:** filter/sort rehydration into Dashboard controls (documented as future work)

**Additional UX:** Manifest prefetch on row hover; CSS enter animation on workspace; breadcrumb back navigation.

### 3.6 Document workspace composition

**Decision:** `DocumentWorkspace` is a thin shell; `DocumentEditor` owns stream + operations + three-column layout (thumbnails | viewer | comments).

**Rationale:** Separates routing/customer chrome from document interaction logic.

---

## 4. Assumptions

### 4.1 Environment & scope

| Assumption | Detail |
|------------|--------|
| Browser-only demo | No separate backend service; mocks run in-process |
| Single active user session | Module-level `session.ts`; no multi-tab sync |
| PDF documents | Modelled as byte ranges; no pdf.js integration in this assignment |
| Document size | 150 MB–1 GB per document (deterministic from customer ID) |
| Customer volume | 20,000 records; mock generates in-memory array |
| Network latency | Simulated with `delay()` in mock APIs |

### 4.2 Data model

| Assumption | Detail |
|------------|--------|
| Customer assignment | Optional `assignedTo` field drives agent visibility |
| Documents per customer | Up to 3 kinds: policy, claim, endorsement |
| Page index | Each page has `byteStart` / `byteEnd` for range loading |
| Editor page cap | Max 100 pages loaded in editor (demo limit; metadata may report more) |
| Stream preview cap | ~12 MB of preview bytes loaded (demo safety cap) |

### 4.3 API behaviour

| Assumption | Detail |
|------------|--------|
| List endpoints filter before paginate | Agents never receive inaccessible records in the response |
| Mutations are atomic | Success returns full updated state; failure throws (no partial apply in mock) |
| `ForbiddenError` = HTTP 403 | Standard signal for unauthorized actions |
| `allowedActions` is authoritative for UI | Frontend does not re-derive permissions |

### 4.4 UX assumptions

| Assumption | Detail |
|------------|--------|
| Fixed row height | Required for `react-window` (54 px) |
| Edit action (demo) | Sets status to Active (stub; no modal) |
| Assign action (demo) | Assigns to current user (no picker) |
| Merge rule | Only consecutive pages may be merged |

---

## 5. Scalability

### 5.1 Customer grid (20k+ records)

| Dimension | Current approach | Scales to… | Production extension |
|-----------|------------------|------------|----------------------|
| **Render** | react-window virtualization | Millions of rows (DOM constant) | Same; consider variable row height lib if needed |
| **Network** | 200-row pages, infinite scroll | Larger DB with indexed queries | Cursor-based pagination, server-side full-text search |
| **Memory** | Loaded pages accumulate in Query cache | Long scroll sessions | Prune old pages from cache; windowed data retention |
| **Filter/sort** | Server-side in mock | DB indexes on name, company, status | Elasticsearch / Postgres FTS |
| **Concurrent users** | N/A (in-memory mock) | Many users | Real API + connection pooling |

**Performance techniques in use:**

- Debounced search (300 ms)
- `keepPreviousData` during refetch
- Prefetch threshold (30 rows from end of loaded data)
- Memoized `rowProps` for virtual list

### 5.2 Large documents (150 MB–1 GB)

| Dimension | Current approach | Scales to… | Production extension |
|-----------|------------------|------------|----------------------|
| **Full file in memory** | Never | N/A | Same — always range-based |
| **Initial load** | Manifest + progressive chunks | Any file size | CDN with `Accept-Ranges` |
| **Page viewing** | One page preview at a time | Thousands of pages | pdf.js range transport per page |
| **Page list UI** | Virtualized thumbnail list | Large page counts | Lazy page index from API |
| **Editor state** | In-memory Map (demo) | Multi-user | Persistent store + ETags / versioning |
| **CPU-heavy decode** | Not implemented | Large PDFs | Web Worker for pdf.js parse/render |

### 5.3 Document operations & concurrency

| Concern | Demo | Production |
|---------|------|------------|
| Split/merge/delete | Synchronous mock, single user | Optimistic locking, `updatedAt` checks |
| Comments/annotations | In-memory | Real-time optional (WebSocket) |
| Partial failure | Atomic success/throw | Idempotent APIs, retry with dedup keys |

### 5.4 Known demo limits (not production-scale)

- 20k customers held in JS memory in `mockCustomers.ts`
- Document editor capped at 100 pages
- Stream preview capped at ~12 MB
- No Web Workers, no Service Worker cache
- Document state lost on page refresh

These limits are **intentional** for assignment scope and documented in README.

---

## 6. RBAC strategy

### 6.1 Model

**Roles:** `admin`, `agent`, `viewer`  
**Permissions:** granular strings (`customers:read`, `customers:edit`, `customers:delete`, `customers:assign`, `documents:read`)

Role → permission mapping is defined in `auth/permissions.ts` (`ROLE_PERMISSIONS`).

### 6.2 Two layers of access control

```mermaid
flowchart LR
  Request["API request"] --> Filter["Record filter\n(canAccessRecord)"]
  Filter --> List["Filtered list response"]
  List --> Flags["Per-row allowedActions"]
  Request --> Mutate["Mutation"]
  Mutate --> Assert["assertAllowedActions / assertPerm"]
  Assert -->|allowed| Success["200 + updated state"]
  Assert -->|denied| Forbidden["403 ForbiddenError"]
```

**Layer 1 — Record visibility (list filter)**  
Before search/sort/pagination, `fetchCustomers()` removes records the user cannot see:

| Role | Visible records |
|------|-----------------|
| Admin | All |
| Viewer | All |
| Agent | Unassigned **or** assigned to self |

**Layer 2 — Action permissions (per row)**  
Each returned record includes `allowedActions`:

| Action | Admin | Agent | Viewer |
|--------|-------|-------|--------|
| Edit | ✓ | Own records only | ✗ |
| Delete | ✓ | ✗ | ✗ |
| Assign | ✓ | Unassigned only | ✗ |
| View document | ✓ | Own records only | ✓ (all visible) |

Document workspace permissions derive from customer record access via `getAllowedActionsForRecord()` → `DocumentPermissions` (`canEdit`, `canDelete`, `canComment`, `canAnnotate`).

### 6.3 Enforcement points

| Location | Check |
|----------|-------|
| `mockCustomers.fetchCustomers` | `canAccessRecord` filter |
| `mockCustomers.edit/delete/assign` | `assertAllowedActions` + agent assign rule |
| `mockDocuments.fetchDocumentManifest` | `assertCanViewDocuments` |
| `mockDocuments.fetchDocumentRange` | `assertCanViewDocuments` |
| `mockDocumentEditor.*` | `assertPerm` on every mutation |
| `routes/router.ts` `beforeLoad` | `canViewCustomerDocument` → redirect if denied |

### 6.4 Frontend UX (not security)

- Grid buttons **disabled** when `allowedActions` is false
- **Open** action hidden when `viewDocument` is false
- Document toolbar/sidebar controls disabled from `DocumentPermissions`
- If user bypasses disabled UI, API throws `ForbiddenError` → alert shown

**Demo:** Header role switcher changes `session.ts` user and invalidates queries.

### 6.5 Production RBAC notes

In production, `permissions.ts` would live **server-side only**. The client would receive JWT/session claims and per-resource flags from the API. This assignment demonstrates the **contract** (filtered lists + action flags + 403 on mutation) using in-process mocks.

---

## 7. Document loading strategy

### 7.1 Goals

- Never download or hold a full 150 MB–1 GB file in browser memory
- Show workspace shell quickly (perceived performance)
- Support pause/resume for long streams
- Load only the active page content on demand

### 7.2 Loading pipeline

```mermaid
sequenceDiagram
  participant Grid as VirtualizedTable
  participant Router as TanStack Router
  participant WS as DocumentWorkspace
  participant API as mockDocuments
  participant Stream as useDocumentStream
  participant Editor as DocumentEditor

  Grid->>API: prefetchDocumentManifest (hover)
  Grid->>Router: navigate /document/:id
  WS->>API: getCustomerForDocument
  WS->>API: fetchDocumentManifest
  Note over WS: Render header + doc list
  Editor->>Stream: startStream on mount
  loop 2 MB chunks until preview cap
    Stream->>API: fetchDocumentRange(start, end)
    API-->>Stream: chunk + progress
  end
  Editor->>API: fetchDocumentEditorState
  Editor->>API: fetchPagePreview(activePage)
  Note over Editor: User interacts with pages
```

### 7.3 Phases

| Phase | What loads | Purpose |
|-------|------------|---------|
| **1. Navigation handoff** | Grid session saved | Restore scroll on return |
| **2. Customer + auth** | `getCustomerForDocument` | Workspace header; 403 if denied |
| **3. Manifest** | Titles, sizes, page counts | UI shell before bytes |
| **4. Byte stream** | 2 MB range chunks | Progressive readiness; progress bar |
| **5. Editor structure** | Page index, permissions | Thumbnails, toolbar state |
| **6. Active page** | Single page preview | On-demand content for viewer |

### 7.4 Range streaming details

| Parameter | Value | Rationale |
|-----------|-------|-----------|
| Chunk size | 2 MB | Typical CDN/object-storage range size |
| Preview cap | ~12 MB | Demo safety — production uses pdf.js per-page ranges only |
| Abort | `abortRef` + cleanup on unmount | Prevent leaks when leaving workspace |
| UI | `DocumentStreamPanel` | Pause (`cancelStream`) / Resume (`restart`) |

**Production path:** Replace mock chunks with real `Range` requests to S3/Azure/GCS; wire pdf.js `PDFDataRangeTransport` so the viewer requests only bytes needed for the current page.

### 7.5 Page-level operations (post-load)

Structural operations (split, merge, delete) mutate the **page index** server-side:

- Pages renumbered after split/merge/delete
- Comments/annotations on removed pages cleaned up on merge/delete
- `activePage` reset in UI if current page no longer exists

These are **pessimistic** updates: UI waits for API response before updating Query cache.

### 7.6 Error handling & recovery

| Failure | Recovery |
|---------|----------|
| Manifest load | Alert + **Retry** |
| Editor load | Alert + **Retry** |
| Stream error | Error message + **Resume** in stream panel |
| Grid load | Alert + **Retry** |
| Mutation 403 | Dismissible warning; grid ops roll back optimistic state |

---

## 8. Trade-offs summary

| Topic | Choice | Alternative considered | Why this choice |
|-------|--------|------------------------|-----------------|
| Grid data loading | Infinite scroll | Page numbers | Better scanning UX at 20k scale |
| Grid rendering | Virtualization | Full list | Required for performance |
| Filter/sort | Server-side | Client-side | Payload + CPU at 20k rows |
| Auth enforcement | Mock API layer | UI-only checks | Security; backend as source of truth |
| Customer mutations | Optimistic | Wait for server | Snappy UX; easy rollback |
| Document mutations | Pessimistic | Optimistic | Avoid inconsistent page index |
| Document bytes | Range streaming | Full download | Memory safe at 150 MB–1 GB |
| PDF rendering | Mock text preview | pdf.js | Assignment scope; architecture demonstrated |
| State library | TanStack Query | Redux/global context | Server state fits Query model |
| Persistence | In-memory | Database | Demo simplicity |

---

## 9. Production evolution

If this were extended to production, the recommended order of work:

1. **Replace `src/api/*`** with HTTP clients against a real backend
2. **Move `permissions.ts` server-side**; client consumes tokens + API flags only
3. **Integrate pdf.js** with CDN Range headers for true PDF viewing
4. **Lazy-load page index** beyond 100 pages (paginated page metadata API)
5. **Prune infinite-query cache** for long grid sessions
6. **Persist document ops** with versioning (`updatedAt`, ETags)
7. **Web Worker** for PDF parse/decode off main thread
8. **Rehydrate grid filters** from `gridSession` on workspace return

---

## Appendix — Key file reference

| File | Role |
|------|------|
| `src/components/VirtualizedTable.tsx` | Virtualized grid, infinite query, optimistic mutations |
| `src/api/mockCustomers.ts` | 20k records, list filter, RBAC on mutations |
| `src/auth/permissions.ts` | Role matrix, `canAccessRecord`, `getAllowedActionsForRecord` |
| `src/api/mockDocuments.ts` | Manifest, range chunks, document sizes |
| `src/hooks/useDocumentStream.ts` | Progressive streaming hook |
| `src/components/documents/DocumentStreamPanel.tsx` | Stream progress, pause/resume UI |
| `src/api/mockDocumentEditor.ts` | Page ops, comments, annotations, renumbering |
| `src/components/documents/DocumentEditor.tsx` | Workspace editor orchestration |
| `src/lib/gridSession.ts` | Grid ↔ workspace session handoff |
| `src/routes/router.ts` | Route guard for document access |

---

*Author: Take-home assignment implementation · Last updated: May 2026*
