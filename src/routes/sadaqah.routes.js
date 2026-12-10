const express = require("express");
const router = express.Router();
const {
  getSadaqahAccounts,
  uploadSadaqahImage,
  createSadaqahAccount,
  updateSadaqahAccount,
  deleteSadaqahAccount,
} = require("../controllers/sadaqah.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requireAdmin } = require("../middleware/rbac.middleware");

router.get("/", getSadaqahAccounts);
router.post("/upload-image", authenticate, requireAdmin, uploadSadaqahImage);
router.post("/", authenticate, requireAdmin, createSadaqahAccount);
router.patch("/:id", authenticate, requireAdmin, updateSadaqahAccount);
router.delete("/:id", authenticate, requireAdmin, deleteSadaqahAccount);

module.exports = router;
