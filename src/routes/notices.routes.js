const express = require("express");
const router = express.Router();
const {
  getNotices,
  getUnreadNoticeCount,
  createNotice,
  markNoticeRead,
  markAllNoticesRead,
  acknowledgeNotice,
  updateNotice,
  deleteNotice,
} = require("../controllers/notices.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requireAdmin } = require("../middleware/rbac.middleware");

router.get("/unread-count", authenticate, getUnreadNoticeCount);
router.post("/mark-all-read", authenticate, markAllNoticesRead);
router.get("/", authenticate, getNotices);
router.post("/", authenticate, requireAdmin, createNotice);
router.post("/:id/read", authenticate, markNoticeRead);
router.post("/:id/acknowledge", authenticate, acknowledgeNotice);
router.patch("/:id", authenticate, requireAdmin, updateNotice);
router.delete("/:id", authenticate, requireAdmin, deleteNotice);

module.exports = router;
