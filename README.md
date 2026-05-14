# Three-Way Match Engine

> Backend service for automated PO × GRN × Invoice reconciliation using Groq AI and MongoDB.

Built for the Finifi Backend & AI Developer Intern assignment.

---

## Table of Contents

- [Overview](#overview)
- [Tech Stack](#tech-stack)
- [Setup & Running Locally](#setup--running-locally)
- [API Reference](#api-reference)
- [Approach & Design Decisions](#approach--design-decisions)
- [Data Model](#data-model)
- [Parsing Flow](#parsing-flow)
- [Matching Logic](#matching-logic)
- [Out-of-Order Upload Handling](#out-of-order-upload-handling)
- [Item Matching Key: Why SKU Code?](#item-matching-key-why-sku-code)
- [Assumptions](#assumptions)
- [Tradeoffs](#tradeoffs)
- [What I'd Improve With More Time](#what-id-improve-with-more-time)
- [Sample Outputs](#sample-outputs)

---

## Overview

This service allows a user to upload Purchase Order (PO), Goods Receipt Note (GRN), and Invoice documents in **any order**. Each document is:

1. Parsed using **Groq (Llama 3.3-70b)** into structured JSON
2. Stored in **MongoDB** with `poNumber` as the linking key
3. Automatically matched against all related documents for that PO

The result is a real-time three-way match that reflects mismatch reasons at the **item level**.

> **Note on AI Parser**: The assignment specifies Gemini API. Gemini integration is fully implemented in `geminiService.js`. Groq (Llama 3.3-70b) is used as the active parser due to free tier quota limitations on Gemini during development. Switching back to Gemini requires only updating the `GEMINI_API_KEY` and the model call in `geminiService.js`.

---

## Tech Stack

| Layer | Technology |
|---|---|
| Runtime | Node.js |
| Framework | Express |
| Database | MongoDB + Mongoose |
| AI Parser | Groq API (Llama 3.3-70b-versatile) |
| PDF Extraction | pdfjs-dist |
| File Upload | Multer (memory storage) |
| API Docs | Swagger / OpenAPI 3.0 |

---

## Setup & Running Locally

### Prerequisites

- Node.js >= 18
- MongoDB running locally (or a MongoDB Atlas URI)
- A Groq API key (get one free at https://console.groq.com)

### Installation

```bash
git clone https://github.com/KumarManglam-123/three-way-match-engine.git
cd three-way-match-engine
npm install
```

### Configuration

```bash
cp .env.example .env
```

Edit `.env`:

```env
MONGO_URI=mongodb://localhost:27017/three-way-match
GROQ_API_KEY=your_groq_api_key_here
PORT=3000
```

### Run

```bash
# Development (with auto-reload)
npm run dev

# Production
npm start
```

The server starts at `http://localhost:3000`.
Swagger UI: `http://localhost:3000/api-docs`

---

## API Reference

### `POST /documents/upload`

Upload a PO, GRN, or Invoice document.

**Request** - `multipart/form-data`

| Field | Type | Required | Description |
|---|---|---|---|
| `file` | File | Yes | PDF (max 20 MB) |
| `documentType` | string | Yes | `po` or `grn` or `invoice` |

**Response** `201`

```json
{
  "success": true,
  "message": "PO document uploaded and parsed successfully",
  "document": {
    "id": "683a1b2c3d4e5f6a7b8c9d0e",
    "documentType": "po",
    "poNumber": "CI4PO05788",
    "fileName": "PO (1).pdf",
    "uploadedAt": "2026-05-13T12:00:00.000Z",
    "itemCount": 9,
    "poDate": "2026-03-17T00:00:00.000Z"
  },
  "matchResult": {
    "status": "insufficient_documents",
    "reasons": ["Missing documents: GRN, Invoice"],
    "summary": { "totalPoItems": 9, "matchedItems": 0, "mismatchedItems": 0 }
  }
}
```

---

### `GET /documents/:id`

Fetch a parsed document by its MongoDB `_id`.

---

### `GET /match/:poNumber`

Get the three-way match result for a PO number.

**Response** `200`

```json
{
  "success": true,
  "poNumber": "CI4PO05788",
  "status": "mismatch",
  "reasons": ["invoice_date_after_po_date", "item_missing_in_po"],
  "summary": {
    "totalPoItems": 9,
    "totalGrnItems": 10,
    "totalInvoiceItems": 9,
    "matchedItems": 3,
    "mismatchedItems": 16
  },
  "itemResults": [
    {
      "skuCode": "11423",
      "description": "Cheesy Spicy Veg Momos 24.0 Pieces",
      "poQty": 50,
      "totalGrnQty": 50,
      "totalInvoiceQty": 50,
      "status": "ok",
      "reasons": []
    }
  ],
  "lastUpdated": "2026-05-14T06:33:09.000Z"
}
```

**Status values:**

| Status | Meaning |
|---|---|
| `matched` | All items and rules pass |
| `mismatch` | At least one hard violation found |
| `partially_matched` | Soft issues only, no quantity violations |
| `insufficient_documents` | One or more document types not yet uploaded |

---

### `POST /match/:poNumber/recompute`

Force a fresh match computation.

---

### `GET /match?status=mismatch`

List all match results, optionally filtered by status.

---

### `GET /documents?poNumber=CI4PO05788`

List all documents for a given PO number.

---

Full interactive docs at `http://localhost:3000/api-docs`.

---

## Approach & Design Decisions

### Single Responsibility per Layer

- **Route handlers** - validate input, call services, format response
- **`geminiService`** - all AI parsing isolated here; easy to swap models or providers
- **`matchService`** - pure matching logic, no Express coupling; can be unit-tested independently
- **Models** - Mongoose schemas define the data contract

### Persistent Match Cache

`MatchResult` is upserted on every document upload. This gives `GET /match/:poNumber` O(1) read performance. Since we always recompute on upload, the cache stays fresh automatically.

---

## Data Model

### `Document`

```
_id           ObjectId
documentType  "po" | "grn" | "invoice"
poNumber      String  <- PRIMARY LINKING KEY
fileName      String
poDate        Date    (PO only)
grnNumber     String  (GRN only)
grnDate       Date    (GRN only)
invoiceNumber String  (Invoice only)
invoiceDate   Date    (Invoice only)
vendorName    String
items[]
  skuCode           String  <- ITEM MATCHING KEY
  description       String
  quantity          Number  (PO + Invoice)
  receivedQuantity  Number  (GRN)
  unitPrice         Number
  taxableValue      Number
  totalAmount       Number
  hsnCode           String
processingStatus    "pending" | "parsed" | "error"
```

### `MatchResult`

```
_id           ObjectId
poNumber      String  (unique)
status        "matched" | "partially_matched" | "mismatch" | "insufficient_documents"
reasons       String[]
itemResults[]
  skuCode         String
  poQty           Number
  totalGrnQty     Number
  totalInvoiceQty Number
  status          "ok" | "mismatch" | "missing_in_po"
  reasons         String[]
summary
  totalPoItems      Number
  matchedItems      Number
  mismatchedItems   Number
documents
  po        ObjectId -> Document
  grns      ObjectId[] -> Document[]
  invoices  ObjectId[] -> Document[]
lastUpdated   Date
```

---

## Parsing Flow

```
Client uploads file
        |
        v
multer (memory storage) - no disk writes
        |
        v
pdfjs-dist extracts raw text from PDF
        |
        v
Groq Llama 3.3-70b
  Text truncated to 3000 chars to fit token limits
  Prompt: structured schema + document type + extracted text
  Output: strict JSON (no markdown)
        |
        v
JSON validation + field mapping
  (dates parsed, numbers coerced, skuCodes normalised)
        |
        v
Document saved to MongoDB
        |
        v
matchService.runMatch(poNumber) triggered
        |
        v
MatchResult upserted in MongoDB
        |
        v
Response with document + match summary
```

The prompt is deliberately strict: "Respond with ONLY valid JSON - no markdown, no backticks, no explanation."

---

## Matching Logic

All matching is performed **at the item level** using `skuCode` as the key.

### Rules Implemented

| Rule | Error Code |
|---|---|
| GRN received qty > PO qty | `grn_qty_exceeds_po_qty` |
| Invoice qty > total GRN received qty | `invoice_qty_exceeds_grn_qty` |
| Invoice qty > PO qty | `invoice_qty_exceeds_po_qty` |
| Invoice date > PO date | `invoice_date_after_po_date` |
| More than one PO for same poNumber | `duplicate_po` |
| Item in GRN/Invoice not present in PO | `item_missing_in_po` |

### Multiple GRNs and Invoices

GRN quantities are **summed** across all GRNs for a PO before comparison. Same for Invoices.

```
totalGrnQty[sku] = sum of grn.items[sku].receivedQuantity across all GRNs
totalInvoiceQty[sku] = sum of inv.items[sku].quantity across all Invoices
```

### Cross-document SKU Resolution

- PO and GRN use **numeric SKU codes** (e.g. `11423`)
- Invoice uses **internal item codes** (e.g. `FG-P-F-0503`)

The engine first attempts a direct key match. If no match is found, it falls back to **description-based fuzzy matching**.

### Overall Status Determination

```
if reasons is empty               -> "matched"
if any hard quantity violation    -> "mismatch"
else (only soft issues)           -> "partially_matched"
if any doc type missing           -> "insufficient_documents"
```

---

## Out-of-Order Upload Handling

Documents are stored **independently** upon upload. The `poNumber` field extracted by Groq links them.

```
Invoice arrives first -> stored, match attempted -> "insufficient_documents" (no PO/GRN yet)
GRN arrives next     -> stored, match attempted -> "insufficient_documents" (no PO yet)
PO arrives last      -> stored, match attempted -> full match computed -> "matched" or "mismatch"
```

`matchService.runMatch()` is a **pure function** of the current database state. There is no dependency on upload order anywhere in the logic.

---

## Item Matching Key: Why SKU Code?

**Choice:** `skuCode` (the numeric SKU / item code field)

**Rationale:**

1. **Uniqueness**: Each SKU maps to exactly one product variant. Unlike descriptions, codes don't have typos or formatting differences between documents.

2. **Consistency**: PO and GRN documents from the same system always use the same numeric SKU codes.

3. **Granularity**: HSN codes are category-level, not item-level. Description strings are free-form and unreliable. SKU is the right granularity.

4. **Real-world validation**: The provided sample documents confirm that PO and GRN consistently use numeric SKU codes.

**Edge case handled**: Invoice documents use internal codes (e.g., `FG-P-F-0503`). The engine includes a description-based fallback to resolve these to the corresponding PO SKU code.

---

## Assumptions

1. **One PO per `poNumber`**: If multiple POs are uploaded, `duplicate_po` is flagged and the first one is used for matching.

2. **`poNumber` is always extractable**: Documents without a readable PO number are rejected with a `422` error.

3. **GRN `receivedQuantity`**: Only `receivedQuantity` is used (not expected qty) as it reflects actual goods received.

4. **Invoice date check**: Invoice date must not be after PO date.

5. **Partial deliveries are valid**: GRN receiving fewer items than PO ordered is not a mismatch - only over-delivery is flagged.

6. **Text truncation**: PDF text is truncated to 3000 characters due to Groq free tier token limits. Large documents may have incomplete item extraction.

---

## Tradeoffs

| Decision | Tradeoff |
|---|---|
| **Memory storage for uploads** | No disk I/O, faster, but file lost if server crashes mid-parse. Production would use S3 + a job queue. |
| **Recompute match on every GET** | Always fresh, but slightly slower reads. |
| **Groq + pdfjs-dist** | Free tier, very fast inference. Text truncated to 3000 chars due to free tier limits - may miss items from large documents. |
| **Description fallback for SKU resolution** | Handles real-world code mismatches but could produce false positives on ambiguous descriptions. |
| **Upsert MatchResult** | Simple and correct. At high concurrency, race condition possible. Fix: Mongoose transactions. |

---

## What I'd Improve With More Time

1. **Job Queue (Bull/BullMQ)**: Move parsing into an async queue for non-blocking uploads.

2. **File Storage (S3)**: Store original files in S3 for audit trails and re-parsing.

3. **Gemini API with billing**: Switch back to Gemini for native PDF vision support - no text truncation needed, better accuracy on complex layouts.

4. **Unit Tests**: Test `matchService.runMatch()` in isolation with fixture data.

5. **Webhook Notifications**: Fire a webhook when match status changes.

6. **Concurrency Safety**: Add Mongoose transactions around the match upsert.

7. **Frontend Dashboard**: React UI showing match status per PO with item-level drill-down.

8. **HSN Code Validation**: Cross-check HSN codes between PO and Invoice as an additional matching dimension.

---

## Sample Outputs

See [`sample-data/`](./sample-data/) for:

- `parsed-po.json` - full structured output from parsing `PO (1).pdf`
- `sample-match-result.json` - example match result for PO `CI4PO05788`

---

## Author

Built with care for the Finifi Backend & AI Developer Intern assignment.

GitHub: [KumarManglam-123](https://github.com/KumarManglam-123)