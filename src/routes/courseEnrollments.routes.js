const express = require("express");
const router = express.Router();
const {
  sendEnrollmentOtp,
  submitEnrollment,
  getAllEnrollments,
  getEnrollmentById,
  approveEnrollment,
  rejectEnrollment,
  patchEnrollment,
  deleteEnrollment,
} = require("../controllers/courseEnrollments.controller");
const { authenticate, optionalAuthenticate } = require("../middleware/auth.middleware");
const { requireAdmin } = require("../middleware/rbac.middleware");

// Public/Student: Guest OTP, Submit & List (optionalAuthenticate enforces teacher scoping)
router.post("/send-otp", sendEnrollmentOtp);
router.post("/", submitEnrollment);
router.get("/", optionalAuthenticate, getAllEnrollments);
router.get("/:id", optionalAuthenticate, getEnrollmentById);

// Admin: Approve, Reject, Unified PATCH, Delete (Protected by RBAC)
router.patch("/:id", authenticate, requireAdmin, patchEnrollment);
router.patch("/:id/approve", authenticate, requireAdmin, approveEnrollment);
router.post("/:id/approve", authenticate, requireAdmin, approveEnrollment);
router.patch("/:id/reject", authenticate, requireAdmin, rejectEnrollment);
router.post("/:id/reject", authenticate, requireAdmin, rejectEnrollment);
router.delete("/:id", authenticate, requireAdmin, deleteEnrollment);

module.exports = router;
