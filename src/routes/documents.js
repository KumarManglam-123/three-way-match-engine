const express = require("express");
const router = express.Router();
const multer = require("multer");
const Document = require("../models/Document");
const { parseDocument } = require("../services/geminiService");
const { runMatch } = require("../services/matchService");

// Store files in memory — we pass the buffer directly to Gemini
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 }, // 20 MB
  fileFilter: (req, file, cb) => {
    const allowed = ["application/pdf", "image/png", "image/jpeg", "image/webp"];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error("Only PDF and image files are supported"));
    }
  },
});

/**
 * @swagger
 * /documents/upload:
 *   post:
 *     summary: Upload a PO, GRN, or Invoice document
 *     description: |
 *       Uploads a file, parses it with Gemini AI into structured JSON,
 *       stores the result in MongoDB, then triggers or updates the
 *       three-way match for the associated PO number.
 *       Documents can be uploaded in any order.
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required: [file, documentType]
 *             properties:
 *               file:
 *                 type: string
 *                 format: binary
 *                 description: PDF or image of the document
 *               documentType:
 *                 type: string
 *                 enum: [po, grn, invoice]
 *                 description: Type of document being uploaded
 *     responses:
 *       201:
 *         description: Document parsed and stored; match triggered
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/UploadResponse'
 *       400:
 *         description: Missing file or invalid documentType
 *       422:
 *         description: Gemini could not parse the document
 *       500:
 *         description: Internal server error
 */
router.post("/upload", upload.single("file"), async (req, res, next) => {
  try {
    const { documentType } = req.body;
    const file = req.file;

    // ── Validation ──────────────────────────────────────────────────────
    if (!file) {
      return res.status(400).json({ success: false, error: "No file uploaded" });
    }
    if (!["po", "grn", "invoice"].includes(documentType)) {
      return res.status(400).json({
        success: false,
        error: "documentType must be one of: po, grn, invoice",
      });
    }

    // ── Create placeholder doc ──────────────────────────────────────────
    const doc = new Document({
      documentType,
      poNumber: "PENDING", // will be filled after Gemini parse
      fileName: file.originalname,
      mimeType: file.mimetype,
      processingStatus: "pending",
    });
    await doc.save();

    // ── Parse with Gemini ───────────────────────────────────────────────
    let parsed;
    try {
      parsed = await parseDocument(file.buffer, file.mimetype, documentType);
    } catch (geminiError) {
      doc.processingStatus = "error";
      doc.processingError = geminiError.message;
      await doc.save();
      return res.status(422).json({
        success: false,
        error: "Gemini parsing failed",
        details: geminiError.message,
      });
    }

    // ── Extract poNumber (mandatory for linking) ────────────────────────
    const poNumber = parsed.poNumber;
    if (!poNumber) {
      doc.processingStatus = "error";
      doc.processingError = "Could not extract poNumber from document";
      await doc.save();
      return res.status(422).json({
        success: false,
        error: "Could not extract poNumber from document",
        rawParsed: parsed,
      });
    }

    // ── Map parsed fields onto the document model ───────────────────────
    doc.poNumber = poNumber;
    doc.rawGeminiResponse = parsed;
    doc.processingStatus = "parsed";

    if (documentType === "po") {
      doc.poDate = parsed.poDate ? new Date(parsed.poDate) : null;
      doc.vendorName = parsed.vendorName;
      doc.vendorAddress = parsed.vendorAddress;
      doc.buyerName = parsed.buyerName;
      doc.paymentTerms = parsed.paymentTerms;
      doc.expectedDeliveryDate = parsed.expectedDeliveryDate
        ? new Date(parsed.expectedDeliveryDate)
        : null;
      doc.totalTaxableValue = parsed.totalTaxableValue;
      doc.totalGst = parsed.totalGst;
      doc.totalAmount = parsed.grandTotal;
      doc.items = (parsed.items || []).map((i) => ({
        skuCode: String(i.skuCode || ""),
        description: i.description,
        quantity: Number(i.quantity) || 0,
        receivedQuantity: 0,
        unitPrice: i.unitPrice,
        mrp: i.mrp,
        taxableValue: i.taxableValue,
        totalAmount: i.totalAmount,
        hsnCode: i.hsnCode,
      }));
    } else if (documentType === "grn") {
      doc.grnNumber = parsed.grnNumber;
      doc.grnDate = parsed.grnDate ? new Date(parsed.grnDate) : null;
      doc.inboundNumber = parsed.inboundNumber;
      doc.invoiceRefNumber = parsed.invoiceRefNumber;
      doc.vendorName = parsed.vendorName;
      doc.items = (parsed.items || []).map((i) => ({
        skuCode: String(i.skuCode || ""),
        description: i.description,
        quantity: Number(i.quantity) || 0,
        receivedQuantity: Number(i.receivedQuantity) || Number(i.quantity) || 0,
        unitPrice: i.unitPrice,
        mrp: i.mrp,
        taxableValue: i.taxableValue,
        totalAmount: i.totalAmount,
        hsnCode: i.hsnCode,
      }));
    } else if (documentType === "invoice") {
      doc.invoiceNumber = parsed.invoiceNumber;
      doc.invoiceDate = parsed.invoiceDate ? new Date(parsed.invoiceDate) : null;
      doc.sellerName = parsed.sellerName;
      doc.sellerGstin = parsed.sellerGstin;
      doc.buyerName = parsed.buyerName;
      doc.buyerGstin = parsed.buyerGstin;
      doc.totalTaxableValue = parsed.totalTaxableValue;
      doc.totalGst = parsed.totalGst;
      doc.totalAmount = parsed.totalAmount;
      doc.items = (parsed.items || []).map((i) => ({
        skuCode: String(i.skuCode || ""),
        description: i.description,
        quantity: Number(i.quantity) || 0,
        receivedQuantity: 0,
        unitPrice: i.unitPrice,
        taxableValue: i.taxableValue,
        totalAmount: i.totalAmount,
        hsnCode: i.hsnCode,
      }));
    }

    await doc.save();

    // ── Trigger match (non-blocking on failure) ─────────────────────────
    let matchResult = null;
    try {
      matchResult = await runMatch(poNumber);
    } catch (matchError) {
      console.error("Match computation error (non-fatal):", matchError.message);
    }

    res.status(201).json({
      success: true,
      message: `${documentType.toUpperCase()} document uploaded and parsed successfully`,
      document: {
        id: doc._id,
        documentType: doc.documentType,
        poNumber: doc.poNumber,
        fileName: doc.fileName,
        uploadedAt: doc.createdAt,
        itemCount: doc.items.length,
        ...(documentType === "po" && { poDate: doc.poDate }),
        ...(documentType === "grn" && {
          grnNumber: doc.grnNumber,
          grnDate: doc.grnDate,
        }),
        ...(documentType === "invoice" && {
          invoiceNumber: doc.invoiceNumber,
          invoiceDate: doc.invoiceDate,
        }),
      },
      matchResult: matchResult
        ? {
            status: matchResult.status,
            reasons: matchResult.reasons,
            summary: matchResult.summary,
          }
        : null,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /documents/{id}:
 *   get:
 *     summary: Get a parsed document by ID
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *         description: MongoDB document ID
 *     responses:
 *       200:
 *         description: Parsed document data
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/Document'
 *       404:
 *         description: Document not found
 */
router.get("/:id", async (req, res, next) => {
  try {
    const doc = await Document.findById(req.params.id).lean();
    if (!doc) {
      return res.status(404).json({ success: false, error: "Document not found" });
    }
    res.json({ success: true, document: doc });
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /documents:
 *   get:
 *     summary: List all documents (optional filter by poNumber or documentType)
 *     parameters:
 *       - in: query
 *         name: poNumber
 *         schema:
 *           type: string
 *       - in: query
 *         name: documentType
 *         schema:
 *           type: string
 *           enum: [po, grn, invoice]
 *     responses:
 *       200:
 *         description: List of documents
 */
router.get("/", async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.poNumber) filter.poNumber = req.query.poNumber;
    if (req.query.documentType) filter.documentType = req.query.documentType;

    const docs = await Document.find(filter)
      .select("-rawGeminiResponse") // omit large raw field from list
      .sort({ createdAt: -1 })
      .lean();

    res.json({ success: true, count: docs.length, documents: docs });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
