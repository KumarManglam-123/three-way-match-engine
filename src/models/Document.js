const mongoose = require("mongoose");

/**
 * Item sub-schema used across PO, GRN, and Invoice.
 * skuCode is our item matching key (see README for rationale).
 */
const itemSchema = new mongoose.Schema(
  {
    skuCode: { type: String, required: false, trim: true, default: "" },
    description: { type: String, trim: true },
    quantity: { type: Number, default: 0 },      // used by PO and Invoice
    receivedQuantity: { type: Number, default: 0 }, // used by GRN
    unitPrice: { type: Number },
    mrp: { type: Number },
    taxableValue: { type: Number },
    totalAmount: { type: Number },
    hsnCode: { type: String },
  },
  { _id: false }
);

const documentSchema = new mongoose.Schema(
  {
    documentType: {
      type: String,
      enum: ["po", "grn", "invoice"],
      required: true,
      index: true,
    },

    // The primary linking key across all three document types
    poNumber: { type: String, required: true, index: true, trim: true },

    fileName: { type: String },
    mimeType: { type: String },

    // ── PO fields ──────────────────────────────────────────────────────────
    poDate: { type: Date },
    vendorName: { type: String },
    vendorAddress: { type: String },
    buyerName: { type: String },
    paymentTerms: { type: String },
    expectedDeliveryDate: { type: Date },

    // ── GRN fields ─────────────────────────────────────────────────────────
    grnNumber: { type: String },
    grnDate: { type: Date },
    inboundNumber: { type: String },
    invoiceRefNumber: { type: String }, // Invoice number referenced on GRN

    // ── Invoice fields ─────────────────────────────────────────────────────
    invoiceNumber: { type: String },
    invoiceDate: { type: Date },
    sellerName: { type: String },
    sellerGstin: { type: String },
    buyerGstin: { type: String },
    totalTaxableValue: { type: Number },
    totalGst: { type: Number },
    totalAmount: { type: Number },

    // ── Items (all types) ──────────────────────────────────────────────────
    items: [itemSchema],

    // Raw Gemini output stored for auditability / debugging
    rawGeminiResponse: { type: mongoose.Schema.Types.Mixed },

    // Processing metadata
    processingStatus: {
      type: String,
      enum: ["pending", "parsed", "error"],
      default: "pending",
    },
    processingError: { type: String },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

// Compound index speeds up "give me all docs for a PO" queries
documentSchema.index({ poNumber: 1, documentType: 1 });

module.exports = mongoose.model("Document", documentSchema);
