const express = require("express");
const router = express.Router();
const MatchResult = require("../models/MatchResult");
const Document = require("../models/Document");
const { runMatch } = require("../services/matchService");

/**
 * @swagger
 * /match/{poNumber}:
 *   get:
 *     summary: Get three-way match result for a PO number
 *     description: |
 *       Returns the current match status for all documents linked to the given
 *       PO number. The result reflects the latest state — if new documents have
 *       been uploaded since the last match was computed, a fresh match is triggered.
 *     parameters:
 *       - in: path
 *         name: poNumber
 *         required: true
 *         schema:
 *           type: string
 *         description: The PO number to look up (e.g. CI4PO05788)
 *     responses:
 *       200:
 *         description: Match result
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/MatchResult'
 *       404:
 *         description: No documents found for this PO number
 */
router.get("/:poNumber", async (req, res, next) => {
  try {
    const { poNumber } = req.params;

    // Check documents exist for this PO
    const docCount = await Document.countDocuments({ poNumber });
    if (docCount === 0) {
      return res.status(404).json({
        success: false,
        error: `No documents found for PO number: ${poNumber}`,
      });
    }

    // Always recompute to reflect latest state
    const result = await runMatch(poNumber);

    // Populate document references for a rich response
    const populated = await MatchResult.findById(result._id)
      .populate("documents.po", "documentType poDate vendorName fileName items")
      .populate("documents.grns", "documentType grnNumber grnDate fileName items")
      .populate("documents.invoices", "documentType invoiceNumber invoiceDate fileName items")
      .lean();

    res.json({
      success: true,
      poNumber,
      status: populated.status,
      reasons: populated.reasons,
      summary: populated.summary,
      itemResults: populated.itemResults,
      documents: {
        po: populated.documents?.po || null,
        grns: populated.documents?.grns || [],
        invoices: populated.documents?.invoices || [],
      },
      lastUpdated: populated.lastUpdated,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /match/{poNumber}/recompute:
 *   post:
 *     summary: Force re-run the match for a PO number
 *     description: Useful for debugging or after manual data corrections.
 *     parameters:
 *       - in: path
 *         name: poNumber
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Recomputed match result
 *       404:
 *         description: No documents found
 */
router.post("/:poNumber/recompute", async (req, res, next) => {
  try {
    const { poNumber } = req.params;

    const docCount = await Document.countDocuments({ poNumber });
    if (docCount === 0) {
      return res.status(404).json({
        success: false,
        error: `No documents found for PO number: ${poNumber}`,
      });
    }

    const result = await runMatch(poNumber);

    res.json({
      success: true,
      message: "Match recomputed successfully",
      poNumber,
      status: result.status,
      reasons: result.reasons,
      summary: result.summary,
      lastUpdated: result.lastUpdated,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * @swagger
 * /match:
 *   get:
 *     summary: List all match results
 *     description: Returns a summary of match results for all PO numbers in the system.
 *     parameters:
 *       - in: query
 *         name: status
 *         schema:
 *           type: string
 *           enum: [matched, partially_matched, mismatch, insufficient_documents]
 *     responses:
 *       200:
 *         description: List of match results
 */
router.get("/", async (req, res, next) => {
  try {
    const filter = {};
    if (req.query.status) filter.status = req.query.status;

    const results = await MatchResult.find(filter)
      .select("poNumber status reasons summary lastUpdated")
      .sort({ lastUpdated: -1 })
      .lean();

    res.json({
      success: true,
      count: results.length,
      results,
    });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
