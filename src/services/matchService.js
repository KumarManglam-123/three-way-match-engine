const Document = require("../models/Document");
const MatchResult = require("../models/MatchResult");

/**
 * THREE-WAY MATCH ENGINE
 * ─────────────────────────────────────────────────────────────────────────────
 * Item Matching Key: skuCode
 *
 * Rationale: SKU codes are the most reliable and stable identifier across all
 * three document types in this domain. PO, GRN, and Invoice all reference the
 * same SKU codes as assigned by the buyer's system. Unlike description strings
 * (which can have typos or abbreviations) or HSN codes (category-level, not
 * item-level), SKU codes are a 1:1 mapping to specific product variants
 * (size, flavour, packaging). This makes them unambiguous for item-level matching.
 *
 * Matching Rules (from assignment spec):
 *  1. GRN received qty ≤ PO qty           → grn_qty_exceeds_po_qty
 *  2. Invoice qty ≤ total GRN received qty → invoice_qty_exceeds_grn_qty
 *  3. Invoice qty ≤ PO qty                → invoice_qty_exceeds_po_qty
 *  4. Invoice date ≤ PO date              → invoice_date_after_po_date
 *  5. Only one PO per poNumber            → duplicate_po
 *  6. Invoice items must exist in PO      → item_missing_in_po
 * ─────────────────────────────────────────────────────────────────────────────
 */

/**
 * Normalise a skuCode for comparison: trim whitespace, uppercase.
 * The GRN uses numeric codes; the Invoice uses internal item codes like FG-P-F-0503.
 * We store both and try to cross-reference via description when codes diverge.
 */
function normaliseKey(sku) {
  return String(sku || "").trim().toUpperCase();
}

/**
 * Build a map of { skuCode → item } from an items array.
 * Handles duplicate SKUs by summing quantities (e.g. multiple GRN lines for same SKU).
 */
function buildSkuMap(items, qtyField = "quantity") {
  const map = new Map();
  for (const item of items || []) {
    const key = normaliseKey(item.skuCode);
    if (!key) continue;
    if (map.has(key)) {
      const existing = map.get(key);
      existing[qtyField] = (existing[qtyField] || 0) + (item[qtyField] || 0);
    } else {
      map.set(key, { ...item });
    }
  }
  return map;
}

/**
 * Merge multiple GRN item lists into a single { skuCode → totalReceivedQty } map.
 */
function mergeGrnItems(grnDocs) {
  const merged = new Map();
  for (const grn of grnDocs) {
    for (const item of grn.items || []) {
      const key = normaliseKey(item.skuCode);
      if (!key) continue;
      const qty = item.receivedQuantity || item.quantity || 0;
      merged.set(key, (merged.get(key) || 0) + qty);
    }
  }
  return merged;
}

/**
 * Merge multiple Invoice item lists into a single { skuCode → totalQty } map.
 * Invoice skuCodes may be internal codes (FG-P-F-xxxx). We keep them as-is and
 * attempt matching against PO's numeric codes via description fallback.
 */
function mergeInvoiceItems(invoiceDocs) {
  const merged = new Map();
  const descMap = new Map(); // description → skuCode (for cross-reference)
  for (const inv of invoiceDocs) {
    for (const item of inv.items || []) {
      const key = normaliseKey(item.skuCode);
      if (!key) continue;
      const qty = item.quantity || 0;
      if (merged.has(key)) {
        merged.get(key).quantity += qty;
      } else {
        merged.set(key, { ...item, quantity: qty });
      }
      if (item.description) {
        descMap.set(item.description.toLowerCase().trim(), key);
      }
    }
  }
  return { merged, descMap };
}

/**
 * Core matching function. Called every time a document is uploaded or updated.
 * Designed to be idempotent — safe to call multiple times.
 *
 * @param {string} poNumber
 * @returns {Object} The saved MatchResult document
 */
async function runMatch(poNumber) {
  // ── 1. Fetch all documents for this PO ─────────────────────────────────
  const docs = await Document.find({
    poNumber,
    processingStatus: "parsed",
  }).lean();

  const poDocs = docs.filter((d) => d.documentType === "po");
  const grnDocs = docs.filter((d) => d.documentType === "grn");
  const invoiceDocs = docs.filter((d) => d.documentType === "invoice");

  const reasons = [];
  const itemResults = [];

  // ── 2. Check for duplicate PO ───────────────────────────────────────────
  if (poDocs.length > 1) {
    reasons.push("duplicate_po");
  }

  // ── 3. Insufficient documents guard ────────────────────────────────────
  if (poDocs.length === 0 || grnDocs.length === 0 || invoiceDocs.length === 0) {
    const missingDocs = [];
    if (poDocs.length === 0) missingDocs.push("PO");
    if (grnDocs.length === 0) missingDocs.push("GRN");
    if (invoiceDocs.length === 0) missingDocs.push("Invoice");

    const result = await MatchResult.findOneAndUpdate(
      { poNumber },
      {
        poNumber,
        status: "insufficient_documents",
        reasons: [`Missing documents: ${missingDocs.join(", ")}`],
        itemResults: [],
        summary: {
          totalPoItems: poDocs[0]?.items?.length || 0,
          totalGrnItems: grnDocs.reduce((s, g) => s + (g.items?.length || 0), 0),
          totalInvoiceItems: invoiceDocs.reduce((s, i) => s + (i.items?.length || 0), 0),
          matchedItems: 0,
          mismatchedItems: 0,
        },
        documents: {
          po: poDocs[0]?._id || null,
          grns: grnDocs.map((g) => g._id),
          invoices: invoiceDocs.map((i) => i._id),
        },
        lastUpdated: new Date(),
      },
      { upsert: true, new: true }
    );
    return result;
  }

  // ── 4. Use the first (canonical) PO ────────────────────────────────────
  const po = poDocs[0];

  // ── 5. Check invoice date vs PO date ───────────────────────────────────
  const poDate = po.poDate ? new Date(po.poDate) : null;
  for (const inv of invoiceDocs) {
    const invDate = inv.invoiceDate ? new Date(inv.invoiceDate) : null;
    if (poDate && invDate && invDate > poDate) {
      if (!reasons.includes("invoice_date_after_po_date")) {
        reasons.push("invoice_date_after_po_date");
      }
    }
  }

  // ── 6. Build lookup maps ────────────────────────────────────────────────
  const poMap = buildSkuMap(po.items, "quantity");             // skuCode → PO item
  const grnMap = mergeGrnItems(grnDocs);                       // skuCode → totalReceivedQty
  const { merged: invMap, descMap: invDescMap } = mergeInvoiceItems(invoiceDocs); // skuCode → invoice item

  /**
   * Invoice uses internal item codes (FG-P-F-xxxx) while PO/GRN use numeric SKU codes.
   * We attempt to resolve invoice items to PO SKU codes via description matching.
   * This is the cross-reference bridge for real-world messy data.
   */
  function resolveInvoiceSkuToPo(invSku, invDescription) {
    if (poMap.has(invSku)) return invSku; // direct match
    // Try description-based lookup
    if (invDescription) {
      const descKey = invDescription.toLowerCase().trim();
      // Check if any PO item description overlaps
      for (const [poSku, poItem] of poMap) {
        const poDesc = (poItem.description || "").toLowerCase().trim();
        if (poDesc && descKey && (poDesc.includes(descKey) || descKey.includes(poDesc))) {
          return poSku;
        }
      }
    }
    return invSku; // fallback: use as-is
  }

  // ── 7. Item-level matching ──────────────────────────────────────────────
  const allSkus = new Set([
    ...poMap.keys(),
    ...grnMap.keys(),
    ...invMap.keys(),
  ]);

  let matchedItems = 0;
  let mismatchedItems = 0;

  for (const sku of allSkus) {
    const poItem = poMap.get(sku);
    const poQty = poItem?.quantity || 0;
    const grnQty = grnMap.get(sku) || 0;

    // Resolve invoice SKU → might map to same PO sku via description
    let invItem = invMap.get(sku);
    let resolvedSku = sku;
    if (!invItem) {
      // Try resolving from invoice side
      for (const [iSku, iItem] of invMap) {
        const resolved = resolveInvoiceSkuToPo(iSku, iItem.description);
        if (resolved === sku) {
          invItem = iItem;
          resolvedSku = iSku;
          break;
        }
      }
    }
    const invQty = invItem?.quantity || 0;

    const itemReasons = [];

    // Rule: item in GRN/Invoice but not in PO
    if (!poItem && (grnQty > 0 || invQty > 0)) {
      itemReasons.push("item_missing_in_po");
      if (!reasons.includes("item_missing_in_po")) {
        reasons.push("item_missing_in_po");
      }
    }

    // Rule 1: GRN qty ≤ PO qty
    if (poItem && grnQty > poQty) {
      itemReasons.push("grn_qty_exceeds_po_qty");
      if (!reasons.includes("grn_qty_exceeds_po_qty")) {
        reasons.push("grn_qty_exceeds_po_qty");
      }
    }

    // Rule 2: Invoice qty ≤ total GRN qty
    if (grnQty > 0 && invQty > grnQty) {
      itemReasons.push("invoice_qty_exceeds_grn_qty");
      if (!reasons.includes("invoice_qty_exceeds_grn_qty")) {
        reasons.push("invoice_qty_exceeds_grn_qty");
      }
    }

    // Rule 3: Invoice qty ≤ PO qty
    if (poItem && invQty > poQty) {
      itemReasons.push("invoice_qty_exceeds_po_qty");
      if (!reasons.includes("invoice_qty_exceeds_po_qty")) {
        reasons.push("invoice_qty_exceeds_po_qty");
      }
    }

    const itemStatus =
      itemReasons.length === 0
        ? "ok"
        : itemReasons.includes("item_missing_in_po")
        ? "missing_in_po"
        : "mismatch";

    if (itemStatus === "ok") matchedItems++;
    else mismatchedItems++;

    itemResults.push({
      skuCode: sku,
      description: poItem?.description || invItem?.description || "",
      poQty,
      totalGrnQty: grnQty,
      totalInvoiceQty: invQty,
      status: itemStatus,
      reasons: itemReasons,
    });
  }

  // ── 8. Determine overall status ─────────────────────────────────────────
  let status;
  if (reasons.length === 0) {
    status = "matched";
  } else if (
    reasons.some((r) =>
      [
        "grn_qty_exceeds_po_qty",
        "invoice_qty_exceeds_grn_qty",
        "invoice_qty_exceeds_po_qty",
        "invoice_date_after_po_date",
        "duplicate_po",
      ].includes(r)
    )
  ) {
    status = "mismatch";
  } else {
    // Only soft issues like item_missing_in_po for items that exist in GRN but not PO
    status = "partially_matched";
  }

  // ── 9. Persist result ───────────────────────────────────────────────────
  const savedResult = await MatchResult.findOneAndUpdate(
    { poNumber },
    {
      poNumber,
      status,
      reasons,
      itemResults,
      summary: {
        totalPoItems: poMap.size,
        totalGrnItems: grnMap.size,
        totalInvoiceItems: invMap.size,
        matchedItems,
        mismatchedItems,
      },
      documents: {
        po: po._id,
        grns: grnDocs.map((g) => g._id),
        invoices: invoiceDocs.map((i) => i._id),
      },
      lastUpdated: new Date(),
    },
    { upsert: true, new: true }
  );

  return savedResult;
}

module.exports = { runMatch };
