const express = require("express");
const router = express.Router();
const {
  getContacts,
  getUnreadMessageCount,
  getConversations,
  getOrCreateConversation,
  getConversationMessages,
  sendMessage,
  clearConversationHistory,
  toggleMessageReaction,
  listContactPermissions,
  grantContactPermission,
  revokeContactPermission,
  updateHeartbeat,
  updateTypingStatus,
} = require("../controllers/messages.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requireSuperAdmin } = require("../middleware/rbac.middleware");

// 1. Super Admin Contact-Approval Endpoints (placed before dynamic :conversationId)
router.get("/admin/permissions", authenticate, requireSuperAdmin, listContactPermissions);
router.post("/admin/permissions", authenticate, requireSuperAdmin, grantContactPermission);
router.delete("/admin/permissions/:permissionId", authenticate, requireSuperAdmin, revokeContactPermission);

// 2. Standard Authenticated Messaging Endpoints
router.post("/heartbeat", authenticate, updateHeartbeat);
router.get("/unread-count", authenticate, getUnreadMessageCount);
router.get("/contacts", authenticate, getContacts);
router.get("/conversations", authenticate, getConversations);
router.post("/conversations", authenticate, getOrCreateConversation);
router.get("/:conversationId", authenticate, getConversationMessages);
router.post("/:conversationId/typing", authenticate, updateTypingStatus);
router.post("/:conversationId", authenticate, sendMessage);
router.patch("/:conversationId", authenticate, toggleMessageReaction);
router.patch("/:conversationId/react", authenticate, toggleMessageReaction);
router.delete("/:conversationId", authenticate, clearConversationHistory);

module.exports = router;
