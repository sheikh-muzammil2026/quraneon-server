const express = require("express");
const router = express.Router();
const {
  getLeavePolicy,
  updateLeavePolicy,
} = require("../controllers/leavePolicy.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requireSuperAdmin } = require("../middleware/rbac.middleware");

router.get("/", authenticate, getLeavePolicy);
router.put("/", authenticate, requireSuperAdmin, updateLeavePolicy);

module.exports = router;
