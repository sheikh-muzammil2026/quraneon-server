const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, "../../.env") });
require("dotenv").config(); // fallback to cwd

const { MongoClient, ServerApiVersion } = require("mongodb");

let client = null;
let db = null;

function getClient() {
  if (!client) {
    const uri = process.env.MONGODB_URI;
    if (!uri) {
      console.error("MONGODB_URI is not defined in environment variables!");
    }
    client = new MongoClient(uri, {
      serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true,
      },
    });
  }
  return client;
}

async function connectDB() {
  if (!db) {
    const cl = getClient();
    await cl.connect();
    db = cl.db("imadrasah");
    console.log("Successfully connected to MongoDB (imadrasah)");
  }
  return db;
}

function getDB() {
  if (!db) {
    const cl = getClient();
    db = cl.db("imadrasah");
  }
  return db;
}

let emailOtpsTtlInitialized = false;
async function initEmailOtpsTTLIndex() {
  if (emailOtpsTtlInitialized) return;
  try {
    const col = getDB().collection("email_otps");
    await col.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }).catch(() => {});
    await col.createIndex({ email: 1, purpose: 1 }).catch(() => {});
    emailOtpsTtlInitialized = true;
  } catch (err) {
    console.error("Error creating TTL index on email_otps:", err);
  }
}

module.exports = {
  connectDB,
  getDB,
  getClient,
  initEmailOtpsTTLIndex,
  getCoursesCollection: () => getDB().collection("courses"),
  getEnrolledCollection: () => getDB().collection("enrolled"),
  getEbooksCollection: () => getDB().collection("ebooks"),
  getTestimonialsCollection: () => getDB().collection("testimonials"),
  getUsersCollection: () => getDB().collection("users"),
  getTeacherApplicationsCollection: () => getDB().collection("teacher_applications"),
  getCourseEnrollmentsCollection: () => getDB().collection("course_enrollments"),
  getAuditLogsCollection: () => getDB().collection("audit_logs"),
  getAttendanceCollection: () => getDB().collection("attendance_records"),
  getAssignmentsCollection: () => getDB().collection("assignments"),
  getSubmissionsCollection: () => getDB().collection("submissions"),
  getGalleryCollection: () => getDB().collection("gallery"),
  getConversationsCollection: () => getDB().collection("conversations"),
  getMessagesCollection: () => getDB().collection("messages"),
  getContactPermissionsCollection: () => getDB().collection("contact_permissions"),
  getTeacherAttendanceCollection: () => getDB().collection("teacher_attendance"),
  getTeacherLeavesCollection: () => getDB().collection("teacher_leaves"),
  getMonthlyReportsCollection: () => getDB().collection("monthly_reports"),
  getTeacherStudentAssignmentsCollection: () => getDB().collection("teacher_student_assignments"),
  getEmailOtpsCollection: () => getDB().collection("email_otps"),
  getEmailVerificationsCollection: () => getDB().collection("email_verifications"),
  getFinanceCategoriesCollection: () => getDB().collection("finance_categories"),
  getFinanceTransactionsCollection: () => getDB().collection("finance_transactions"),
  getNoticesCollection: () => getDB().collection("notices"),
  getSystemSettingsCollection: () => getDB().collection("system_settings"),
};
