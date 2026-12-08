const express = require("express");
const router = express.Router();
const {
  getAllEbooks,
  getEbookById,
  downloadEbookPdf,
  uploadEbookPdf,
  uploadEbookCover,
  createEbook,
  updateEbook,
  deleteEbook,
} = require("../controllers/ebooks.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requireAdmin } = require("../middleware/rbac.middleware");

// Public
router.get("/", getAllEbooks);
router.get("/:id/download", downloadEbookPdf);
router.get("/:id", getEbookById);

// Admin Protected
router.post("/upload-pdf", authenticate, requireAdmin, uploadEbookPdf);
router.post("/upload-cover", authenticate, requireAdmin, uploadEbookCover);
router.post("/", authenticate, requireAdmin, createEbook);
router.patch("/:id", authenticate, requireAdmin, updateEbook);
router.delete("/:id", authenticate, requireAdmin, deleteEbook);

module.exports = router;
