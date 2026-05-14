const Groq = require("groq-sdk");
const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

function buildPrompt(documentType, extractedText) {
  const schemas = {
    po: `Extract Purchase Order JSON:
{"poNumber":"string","poDate":"YYYY-MM-DD","vendorName":"string","vendorAddress":"string","buyerName":"string","paymentTerms":"string","expectedDeliveryDate":"YYYY-MM-DD","totalTaxableValue":0,"totalGst":0,"grandTotal":0,"items":[{"skuCode":"string","description":"string","quantity":0,"unitPrice":0,"mrp":0,"taxableValue":0,"totalAmount":0,"hsnCode":"string"}]}`,
    grn: `Extract GRN JSON:
{"grnNumber":"string","poNumber":"string","grnDate":"YYYY-MM-DD","inboundNumber":"string","invoiceRefNumber":"string","vendorName":"string","items":[{"skuCode":"string","description":"string","quantity":0,"receivedQuantity":0,"unitPrice":0,"mrp":0,"taxableValue":0,"totalAmount":0,"hsnCode":"string"}]}`,
    invoice: `Extract Invoice JSON. IMPORTANT: poNumber is in "Customer Order No." field (looks like CI4PO05788):
{"invoiceNumber":"string","invoiceDate":"YYYY-MM-DD","poNumber":"string - find Customer Order No. value","sellerName":"string","sellerGstin":"string","buyerName":"string","buyerGstin":"string","totalTaxableValue":0,"totalGst":0,"totalAmount":0,"items":[{"skuCode":"string","description":"string","quantity":0,"unitPrice":0,"taxableValue":0,"totalAmount":0,"hsnCode":"string"}]}`,
  };

  return `You are a document parser. Extract structured data and return ONLY valid JSON, no markdown, no explanation.
  
${schemas[documentType]}

Document text:
${extractedText}`;
}

async function extractTextFromPDF(buffer) {
  const pdfjsLib = require("pdfjs-dist/legacy/build/pdf.js");
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  const pdfDoc = await loadingTask.promise;
  let fullText = "";
  for (let i = 1; i <= pdfDoc.numPages; i++) {
    const page = await pdfDoc.getPage(i);
    const textContent = await page.getTextContent();
    fullText += textContent.items.map((item) => item.str).join(" ") + "\n";
  }
  return fullText;
}

async function parseDocument(fileBuffer, mimeType, documentType) {
  if (mimeType !== "application/pdf") throw new Error("Only PDF files are supported");

  const extractedText = await extractTextFromPDF(fileBuffer);
  if (!extractedText || extractedText.trim().length < 50) {
    throw new Error("Could not extract meaningful text from PDF");
  }

  const truncatedText = extractedText.slice(0, 3000);

  const completion = await groq.chat.completions.create({
    model: "llama-3.3-70b-versatile",
    messages: [{ role: "user", content: buildPrompt(documentType, truncatedText) }],
    temperature: 0,
    max_tokens: 2000,
  });

  const responseText = completion.choices[0]?.message?.content?.trim();
  if (!responseText) throw new Error("Groq returned empty response");

  const cleaned = responseText
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();

  try {
    return JSON.parse(cleaned);
  } catch (e) {
    throw new Error(`Invalid JSON from Groq: ${responseText.slice(0, 300)}`);
  }
}

module.exports = { parseDocument };