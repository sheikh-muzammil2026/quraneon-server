const express = require("express");
const router = express.Router();
const {
  getCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  lookupTeacher,
  lookupStudent,
  getTransactions,
  createTransaction,
  getMonthlyReport,
  getMyFinanceHistory,
  getUserFinanceHistory,
  getStudentFeeStatus,
  getTeacherPayroll,
  payTeacherSalary,
  confirmSalaryReceived,
  remindGuardian,
  dispatchStudentMessage,
  deleteTransaction,
} = require("../controllers/finance.controller");
const { authenticate } = require("../middleware/auth.middleware");
const { requireAdmin } = require("../middleware/rbac.middleware");

// Categories
router.get("/categories", getCategories);
router.post("/categories", authenticate, createCategory);
router.patch("/categories/:id", authenticate, updateCategory);
router.delete("/categories/:id", authenticate, deleteCategory);

// Teacher & Student Auto-Lookup, Payroll, Monthly Report & Role-Based History
router.get("/lookup-teacher", authenticate, requireAdmin, lookupTeacher);
router.get("/lookup-student", authenticate, requireAdmin, lookupStudent);
router.get("/teacher-payroll", authenticate, requireAdmin, getTeacherPayroll);
router.post("/teacher-payroll/pay", authenticate, requireAdmin, payTeacherSalary);
router.get("/monthly-report", authenticate, requireAdmin, getMonthlyReport);
router.get("/student-fee-status", authenticate, requireAdmin, getStudentFeeStatus);
router.post("/remind-guardian", authenticate, requireAdmin, remindGuardian);
router.post("/dispatch-student-message", authenticate, requireAdmin, dispatchStudentMessage);
router.get("/my-history", authenticate, getMyFinanceHistory);
router.get("/user-history/:userId", authenticate, requireAdmin, getUserFinanceHistory);

// Transactions
router.get("/transactions", getTransactions);
router.post("/transactions", authenticate, createTransaction);
router.patch("/transactions/:id/confirm-receipt", authenticate, confirmSalaryReceived);
router.delete("/transactions/:id", authenticate, deleteTransaction);

module.exports = router;
