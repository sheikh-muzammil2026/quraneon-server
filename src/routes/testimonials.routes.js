const express = require("express");
const router = express.Router();
const {
  getAllTestimonials,
  uploadTestimonialAvatar,
  createTestimonial,
  updateTestimonial,
  deleteTestimonial,
} = require("../controllers/testimonials.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requireAdmin } = require("../middleware/rbac.middleware");

// Public read endpoint (supports ?visibleOnly=true)
router.get("/", getAllTestimonials);

// Admin & Super Admin protected endpoints
router.post("/upload-avatar", authenticate, requireAdmin, uploadTestimonialAvatar);
router.post("/", authenticate, requireAdmin, createTestimonial);
router.patch("/:id", authenticate, requireAdmin, updateTestimonial);
router.delete("/:id", authenticate, requireAdmin, deleteTestimonial);

module.exports = router;
