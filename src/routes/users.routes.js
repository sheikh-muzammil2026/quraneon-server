const express = require("express");
const router = express.Router();
const {
  getDashboardStats,
  getPublicFaculty,
  getAllUsers,
  getUserById,
  updateUserRole,
  toggleUserStatus,
  updateUserContact,
  deleteUser,
  fetchAuditLogs,
  uploadUserAvatar,
} = require("../controllers/users.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requireAdmin, requireSuperAdmin } = require("../middleware/rbac.middleware");
const authRoutes = require("./auth.routes");

// Public endpoints
router.post("/upload-avatar", uploadUserAvatar);
router.get("/faculty", getPublicFaculty);
router.get("/stats", getDashboardStats);

// Protected Admin/Super Admin user management (GET /users/:id also permits assigned teachers & self inside controller)
router.get("/users", authenticate, requireAdmin, getAllUsers);
router.get("/users/:id", authenticate, getUserById);
router.patch("/users/:id/role", authenticate, requireAdmin, updateUserRole);
router.patch("/users/:id/status", authenticate, requireAdmin, toggleUserStatus);
router.patch("/users/:id/contact", authenticate, requireAdmin, updateUserContact);
router.delete("/users/:id", authenticate, requireAdmin, deleteUser);
router.delete("/:id", authenticate, requireAdmin, deleteUser);
router.get("/audit-logs", authenticate, requireSuperAdmin, fetchAuditLogs);

// Forward /api/users/register and /api/users/login to auth router
router.use("/", authRoutes);

module.exports = router;
