const express = require("express");
const router = express.Router();
const {
  getCertificates,
  createCertificate,
  deleteCertificate,
  verifyBySerial,
} = require("../controllers/certificates.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requireAdmin } = require("../middleware/rbac.middleware");

router.get("/verify/:serial", verifyBySerial);
router.get("/", authenticate, requireAdmin, getCertificates);
router.post("/", authenticate, requireAdmin, createCertificate);
router.delete("/:id", authenticate, requireAdmin, deleteCertificate);

module.exports = router;
