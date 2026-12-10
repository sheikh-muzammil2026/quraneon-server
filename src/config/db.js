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
    // Ensure core query indexes exist in background without blocking server boot
    initCoreIndexes().catch((err) => {
      console.warn("Core MongoDB index initialization warning:", err?.message || err);
    });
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

let coreIndexesInitialized = false;
async function initCoreIndexes() {
  if (coreIndexesInitialized) return;
  coreIndexesInitialized = true;
  const database = getDB();
  const tasks = [
    database.collection("users").createIndex({ email: 1 }),
    database.collection("users").createIndex({ role: 1, status: 1 }),
    database.collection("users").createIndex({ studentId: 1 }),
    database.collection("users").createIndex({ teacherId: 1 }),
    database.collection("courses").createIndex({ slug: 1 }),
    database.collection("courses").createIndex({ status: 1, isPublished: 1, createdAt: -1 }),
    database.collection("courses").createIndex({ createdBy: 1 }),
    database.collection("course_enrollments").createIndex({ userEmail: 1, status: 1 }),
    database.collection("course_enrollments").createIndex({ status: 1, appliedAt: -1 }),
    database.collection("course_enrollments").createIndex({ userId: 1 }),
    database.collection("course_enrollments").createIndex({ transactionId: 1 }),
    database.collection("teacher_student_assignments").createIndex({ teacherId: 1, status: 1 }),
    database.collection("teacher_student_assignments").createIndex({ teacherEmail: 1, status: 1 }),
    database.collection("teacher_student_assignments").createIndex({ studentIds: 1, status: 1 }),
    database.collection("attendance_records").createIndex({ courseSlug: 1, date: -1 }),
    database.collection("attendance_records").createIndex({ teacherId: 1, date: -1 }),
    database.collection("teacher_attendance").createIndex({ teacherEmail: 1, date: -1 }),
    database.collection("teacher_attendance").createIndex({ date: -1 }),
    database.collection("teacher_leaves").createIndex({ teacherEmail: 1, createdAt: -1 }),
    database.collection("teacher_leaves").createIndex({ status: 1, createdAt: -1 }),
    database.collection("finance_transactions").createIndex({ date: -1, type: 1 }),
    database.collection("finance_transactions").createIndex({ recipientEmail: 1, date: -1 }),
    database.collection("finance_transactions").createIndex({ enrollmentId: 1 }),
    database.collection("notices").createIndex({ createdAt: -1 }),
    database.collection("monthly_reports").createIndex({ studentEmail: 1, month: -1 }),
    database.collection("monthly_reports").createIndex({ reportSerial: 1 }),
    database.collection("certificates").createIndex({ serialNumber: 1 }, { unique: true, sparse: true }),
    database.collection("certificates").createIndex({ issuedAt: -1 }),
    database.collection("users").createIndex({ idCardSerial: 1 }),
    database.collection("ebooks").createIndex({ createdAt: -1 }),
    database.collection("ebooks").createIndex({ category: 1 }),
    database.collection("audit_logs").createIndex({ timestamp: -1 }),
    database.collection("contact_messages").createIndex({ createdAt: -1 }),
    database.collection("testimonials").createIndex({ isVisible: 1, displayOrder: 1, createdAt: -1 }),
    database.collection("sadaqah_accounts").createIndex({ isActive: 1, displayOrder: 1, createdAt: -1 }),
  ];
  await Promise.allSettled(tasks);
}

module.exports = {
  connectDB,
  getDB,
  getClient,
  initEmailOtpsTTLIndex,
  initCoreIndexes,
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
  getContactMessagesCollection: () => getDB().collection("contact_messages"),
  getSadaqahAccountsCollection: () => getDB().collection("sadaqah_accounts"),
  getCertificatesCollection: () => getDB().collection("certificates"),
  getCountersCollection: () => getDB().collection("counters"),
  getSystemSettingsCollection: () => getDB().collection("system_settings"),
};
