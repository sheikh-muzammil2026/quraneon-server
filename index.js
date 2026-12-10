const path = require("path");
const dotenv = require("dotenv");
dotenv.config({ path: path.resolve(__dirname, ".env") });
dotenv.config(); // fallback to cwd if needed

const express = require("express");
const cors = require("cors");
const { connectDB } = require("./src/config/db");
const { BRANDING } = require("./src/config/branding");

// Import Routes
const coursesRoutes = require("./src/routes/courses.routes");
const ebooksRoutes = require("./src/routes/ebooks.routes");
const testimonialsRoutes = require("./src/routes/testimonials.routes");
const usersRoutes = require("./src/routes/users.routes");
const authRoutes = require("./src/routes/auth.routes");
const teacherApplicationsRoutes = require("./src/routes/teacherApplications.routes");
const courseEnrollmentsRoutes = require("./src/routes/courseEnrollments.routes");
const teacherRoutes = require("./src/routes/teacher.routes");
const chatbotRoutes = require("./src/routes/chatbot.routes");
const galleryRoutes = require("./src/routes/gallery.routes");
const messagesRoutes = require("./src/routes/messages.routes");
const teacherLeavesRoutes = require("./src/routes/teacherLeaves.routes");
const leavePolicyRoutes = require("./src/routes/leavePolicy.routes");
const financeRoutes = require("./src/routes/finance.routes");
const monthlyReportsRoutes = require("./src/routes/monthlyReports.routes");
const noticesRoutes = require("./src/routes/notices.routes");
const contactRoutes = require("./src/routes/contact.routes");
const sadaqahRoutes = require("./src/routes/sadaqah.routes");
const certificatesRoutes = require("./src/routes/certificates.routes");
const { verifyBySerial } = require("./src/controllers/certificates.controller");
const teacherStudentAssignmentsRoutes = require("./src/routes/teacherStudentAssignments.routes");
const { getTeacherAttendance, saveTeacherAttendance } = require("./src/controllers/teacher.controller");
const { authenticate } = require("./src/middleware/auth.middleware");
const { requireTeacher } = require("./src/middleware/rbac.middleware");
const { verifyEmailWithMx } = require("./src/utils/emailVerify");

const app = express();
const port = process.env.PORT || 8000;

// Middleware
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: "15mb" }));

// Root healthcheck
app.get("/", (req, res) => {
  res.send(`${BRANDING.nameEn} Online Madrasah API is Running!`);
});

// Modular Routes
app.use("/api/courses", coursesRoutes);
app.use("/api/ebooks", ebooksRoutes);
app.use("/api/testimonials", testimonialsRoutes);
app.use("/api/dashboard", usersRoutes);
app.use("/api/users", usersRoutes);
app.use("/api/auth", authRoutes);
app.use("/api/teacher-applications", teacherApplicationsRoutes);
app.use("/api/course-enrollments", courseEnrollmentsRoutes);
app.use("/api/teacher", teacherRoutes);
app.use("/api/attendance", teacherRoutes);
app.use("/api/chatbot", chatbotRoutes);
app.use("/api/gallery", galleryRoutes);
app.use("/api/messages", messagesRoutes);
app.use("/api/teacher-leaves", teacherLeavesRoutes);
app.use("/api/leave-policies", leavePolicyRoutes);
app.use("/api/finance", financeRoutes);
app.use("/api/monthly-reports", monthlyReportsRoutes);
app.use("/api/notices", noticesRoutes);
app.use("/api/contact", contactRoutes);
app.use("/api/sadaqah", sadaqahRoutes);
app.use("/api/certificates", certificatesRoutes);
app.get("/api/verify/:serial", verifyBySerial);
app.use("/api/teacher-student-assignments", teacherStudentAssignmentsRoutes);
app.get("/api/teacher-attendance", authenticate, getTeacherAttendance);
app.post("/api/teacher-attendance", authenticate, requireTeacher, saveTeacherAttendance);
app.post("/api/verify-email", async (req, res) => {
  try {
    const check = await verifyEmailWithMx(req.body?.email || "");
    return res.status(check.isValid ? 200 : 400).json({
      success: check.isValid,
      isValid: check.isValid,
      valid: check.isValid,
      reason: check.reason || "",
      suggestion: check.suggestion || null,
      normalized: check.normalized || "",
      message: check.message || (check.isValid ? "বৈধ ইমেইল।" : "অবৈধ ইমেইল।"),
    });
  } catch (error) {
    return res.status(500).json({ success: false, isValid: false, valid: false, message: error.message });
  }
});

// Backwards-compatible aliases
app.use("/courses", coursesRoutes);
app.use("/available-courses", (req, res, next) => {
  req.url = "/available";
  coursesRoutes(req, res, next);
});
app.use("/enrolled-courses", (req, res, next) => {
  if (req.method === "POST") req.url = "/enroll";
  coursesRoutes(req, res, next);
});

// Initialize database and start server
connectDB()
  .then(() => {
    app.listen(port, () => {
      console.log(`${BRANDING.nameEn} Server listening on port ${port}`);
    });
  })
  .catch((err) => {
    console.error("Failed to connect to MongoDB, starting server anyway...", err);
    app.listen(port, () => {
      console.log(`${BRANDING.nameEn} Server listening on port ${port} (DB connecting in background)`);
    });
  });

module.exports = app;
