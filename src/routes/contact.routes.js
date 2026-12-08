const express = require("express");
const router = express.Router();
const {
  submitContactMessage,
  getContactMessages,
} = require("../controllers/contact.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requireAdmin } = require("../middleware/rbac.middleware");

// Public contact form submission
router.post("/", submitContactMessage);

// Admin inbox view of submitted messages
router.get("/", authenticate, requireAdmin, getContactMessages);

module.exports = router;
