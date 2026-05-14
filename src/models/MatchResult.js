const mongoose = require("mongoose");

/**
 * Stores the latest match result for each poNumber.
 * Re-computed and upserted every time a new document for that PO arrives.
 * This gives O(1) reads for GET /match/:poNumber.
 */
const itemResultSchema = new mongoose.Schema(
  {
    skuCode: String,
    description: String,
    poQty: Number,
    totalGrnQty: Number,
    totalInvoiceQty: Number,
    status: {
      type: String,
      enum: ["ok", "mismatch", "missing_in_grn", "missing_in_invoice", "missing_in_po"],
    },
    reasons: [String],
  },
  { _id: false }
);

const matchResultSchema = new mongoose.Schema(
  {
    poNumber: { type: String, required: true, unique: true, index: true },

    // Overall verdict
    status: {
      type: String,
      enum: ["matched", "partially_matched", "mismatch", "insufficient_documents"],
      required: true,
    },

    // Human-readable reason codes (subset defined in assignment spec + extras)
    reasons: [{ type: String }],

    // Per-item breakdown
    itemResults: [itemResultSchema],

    // Convenience summary counts
    summary: {
      totalPoItems: { type: Number, default: 0 },
      totalGrnItems: { type: Number, default: 0 },
      totalInvoiceItems: { type: Number, default: 0 },
      matchedItems: { type: Number, default: 0 },
      mismatchedItems: { type: Number, default: 0 },
    },

    // Document refs for traceability
    documents: {
      po: { type: mongoose.Schema.Types.ObjectId, ref: "Document" },
      grns: [{ type: mongoose.Schema.Types.ObjectId, ref: "Document" }],
      invoices: [{ type: mongoose.Schema.Types.ObjectId, ref: "Document" }],
    },

    lastUpdated: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

module.exports = mongoose.model("MatchResult", matchResultSchema);
