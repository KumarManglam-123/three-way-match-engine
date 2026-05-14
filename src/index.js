require("dotenv").config();
const express = require("express");
const cors = require("cors");
const morgan = require("morgan");
const swaggerUi = require("swagger-ui-express");
const swaggerJsdoc = require("swagger-jsdoc");

const connectDB = require("./db");
const documentRoutes = require("./routes/documents");
const matchRoutes = require("./routes/match");
const errorHandler = require("./middleware/errorHandler");

const app = express();

// Connect to MongoDB
connectDB();

// Middleware
app.use(cors());
app.use(morgan("dev"));
app.use(express.json());

// Swagger config
const swaggerOptions = {
  definition: {
    openapi: "3.0.0",
    info: {
      title: "Three-Way Match Engine API",
      version: "1.0.0",
      description:
        "Backend service for PO, GRN, and Invoice three-way matching using Gemini AI. Handles out-of-order document uploads and performs item-level matching.",
    },
    servers: [{ url: "http://localhost:3000", description: "Local dev server" }],
    components: {
      schemas: {
        UploadResponse: {
          type: "object",
          properties: {
            success: { type: "boolean" },
            message: { type: "string" },
            document: { $ref: "#/components/schemas/Document" },
            matchResult: { $ref: "#/components/schemas/MatchResult" },
          },
        },
        Document: {
          type: "object",
          properties: {
            _id: { type: "string" },
            documentType: { type: "string", enum: ["po", "grn", "invoice"] },
            poNumber: { type: "string" },
            parsedData: { type: "object" },
            fileName: { type: "string" },
            uploadedAt: { type: "string", format: "date-time" },
          },
        },
        MatchResult: {
          type: "object",
          properties: {
            poNumber: { type: "string" },
            status: {
              type: "string",
              enum: [
                "matched",
                "partially_matched",
                "mismatch",
                "insufficient_documents",
              ],
            },
            reasons: { type: "array", items: { type: "string" } },
            summary: { type: "object" },
            documents: { type: "object" },
            itemResults: { type: "array" },
            lastUpdated: { type: "string", format: "date-time" },
          },
        },
      },
    },
  },
  apis: ["./src/routes/*.js"],
};

const swaggerSpec = swaggerJsdoc(swaggerOptions);
app.use("/api-docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec));

// Health check
app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    service: "Three-Way Match Engine",
    timestamp: new Date().toISOString(),
  });
});

// Routes
app.use("/documents", documentRoutes);
app.use("/match", matchRoutes);

// 404 handler
app.use((req, res) => {
  res.status(404).json({ success: false, error: "Route not found" });
});

// Global error handler
app.use(errorHandler);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`\n🚀 Three-Way Match Engine running on port ${PORT}`);
  console.log(`📖 API Docs: http://localhost:${PORT}/api-docs`);
  console.log(`❤️  Health: http://localhost:${PORT}/health\n`);
});

module.exports = app;
