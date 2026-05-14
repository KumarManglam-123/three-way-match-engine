/**
 * Centralised error handler.
 * Catches multer errors, Mongoose validation errors, and generic errors.
 */
function errorHandler(err, req, res, next) {
  console.error("❌ Error:", err.message);

  // Multer file size / type errors
  if (err.code === "LIMIT_FILE_SIZE") {
    return res.status(413).json({
      success: false,
      error: "File too large. Maximum size is 20 MB.",
    });
  }

  // Mongoose validation errors
  if (err.name === "ValidationError") {
    const messages = Object.values(err.errors).map((e) => e.message);
    return res.status(400).json({
      success: false,
      error: "Validation failed",
      details: messages,
    });
  }

  // Mongoose CastError (bad ObjectId)
  if (err.name === "CastError") {
    return res.status(400).json({
      success: false,
      error: `Invalid ID format: ${err.value}`,
    });
  }

  // Default
  res.status(err.status || 500).json({
    success: false,
    error: err.message || "Internal server error",
  });
}

module.exports = errorHandler;
