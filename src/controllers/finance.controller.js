const { ObjectId } = require("mongodb");
const {
  getDB,
  getUsersCollection,
  getCourseEnrollmentsCollection,
  getNoticesCollection,
} = require("../config/db");
const { BRANDING } = require("../config/branding");
const {
  resolveStudentEmailRecipients,
  sendGuardianFeeReminderEmail,
  sendFeeVoucherReceiptEmail,
  sendCustomStudentNoticeEmail,
} = require("../utils/mailer");
const { recordAuditLog } = require("../services/auditLog.service");

const getCategoriesCollection = () => getDB().collection("finance_categories");
const getTransactionsCollection = () => getDB().collection("finance_transactions");

function escapeRegex(str) {
  return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function getCurrentMonthKey() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

// List Categories
async function getCategories(req, res) {
  try {
    const { type } = req.query;
    const query = {};
    if (type && (type === "income" || type === "expense")) {
      query.type = type;
    }
    const categories = await getCategoriesCollection()
      .find(query)
      .sort({ type: 1, name: 1 })
      .toArray();

    res.json({
      success: true,
      count: categories.length,
      categories,
    });
  } catch (err) {
    console.error("getCategories error:", err);
    res.status(500).json({ success: false, message: "সার্ভার এরর", error: err.message });
  }
}

// Create Category
async function createCategory(req, res) {
  try {
    const { name, type, description = "" } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: "ক্যাটাগরির নাম আবশ্যক।" });
    }
    if (!type || (type !== "income" && type !== "expense")) {
      return res.status(400).json({ success: false, message: "সঠিক ক্যাটাগরি ধরণ নির্বাচন করুন।" });
    }

    const col = getCategoriesCollection();
    const existing = await col.findOne({ name: name.trim(), type });
    if (existing) {
      return res.status(409).json({ success: false, message: "এই নামে ক্যাটাগরি রয়েছে।" });
    }

    const newDoc = {
      name: name.trim(),
      type,
      description: description.trim(),
      isActive: true,
      createdAt: new Date(),
      updatedAt: new Date(),
      createdBy: req.user?.name || req.user?.email || "অ্যাডমিন",
    };

    const result = await col.insertOne(newDoc);
    res.json({
      success: true,
      message: "ক্যাটাগরি সফলভাবে তৈরি করা হয়েছে।",
      category: { ...newDoc, _id: result.insertedId },
    });
  } catch (err) {
    console.error("createCategory error:", err);
    res.status(500).json({ success: false, message: "সার্ভার এরর", error: err.message });
  }
}

// Update Category
async function updateCategory(req, res) {
  try {
    const { id } = req.params;
    const { name, type, description, isActive } = req.body;

    const updateFields = { updatedAt: new Date() };
    if (typeof name === "string" && name.trim()) updateFields.name = name.trim();
    if (type === "income" || type === "expense") updateFields.type = type;
    if (typeof description === "string") updateFields.description = description.trim();
    if (typeof isActive === "boolean") updateFields.isActive = isActive;

    const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    await getCategoriesCollection().updateOne(filter, { $set: updateFields });

    res.json({ success: true, message: "ক্যাটাগরি আপডেট হয়েছে।" });
  } catch (err) {
    console.error("updateCategory error:", err);
    res.status(500).json({ success: false, message: "সার্ভার এরর", error: err.message });
  }
}

// Delete Category
async function deleteCategory(req, res) {
  try {
    const { id } = req.params;
    const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    await getCategoriesCollection().deleteOne(filter);
    res.json({ success: true, message: "ক্যাটাগরি মুছে ফেলা হয়েছে।" });
  } catch (err) {
    console.error("deleteCategory error:", err);
    res.status(500).json({ success: false, message: "সার্ভার এরর", error: err.message });
  }
}

// Teacher Auto-Lookup for Admin Expense Voucher (GET /api/finance/lookup-teacher?q=...)
async function lookupTeacher(req, res) {
  try {
    const q = String(req.query?.q || "").trim();
    const usersCol = getUsersCollection();

    const includeAdmins = String(req.query?.includeAdmins || "").toLowerCase() === "true";
    const query = includeAdmins
      ? { role: { $in: ["teacher", "admin", "super_admin"] } }
      : { role: { $in: ["teacher", "admin"] } };
    if (q) {
      const rx = { $regex: escapeRegex(q), $options: "i" };
      query.$or = [
        { teacherId: rx },
        { email: rx },
        { name: rx },
        { phone: rx },
      ];
    }

    const teachers = await usersCol
      .find(query, {
        projection: {
          name: 1,
          email: 1,
          teacherId: 1,
          phone: 1,
          department: 1,
          designation: 1,
          role: 1,
          status: 1,
        },
      })
      .sort({ teacherId: 1, name: 1 })
      .limit(20)
      .toArray();

    return res.json({
      success: true,
      count: teachers.length,
      teachers: teachers.map((t) => ({
        _id: String(t._id),
        id: String(t._id),
        teacherId: t.teacherId || "",
        role: t.role || "teacher",
        name: t.name || "",
        email: t.email || "",
        phone: t.phone || "",
        department: t.department || "",
        designation: t.designation || "",
        status: t.status || "active",
      })),
    });
  } catch (err) {
    console.error("lookupTeacher error:", err);
    return res.status(500).json({
      success: false,
      message: "শিক্ষকের তথ্য খুঁজতে সমস্যা হয়েছে।",
      teachers: [],
    });
  }
}

// List Transactions
async function getTransactions(req, res) {
  try {
    const { type, categoryId, search, month, startDate, endDate } = req.query;
    const query = {};
    if (type && (type === "income" || type === "expense")) query.type = type;
    if (categoryId) query.categoryId = categoryId;
    if (month) {
      query.date = { $regex: `^${escapeRegex(month)}` };
    } else if (startDate || endDate) {
      query.date = {};
      if (startDate) query.date.$gte = startDate;
      if (endDate) query.date.$lte = endDate;
    }
    if (search) {
      const rx = { $regex: escapeRegex(search), $options: "i" };
      query.$or = [
        { voucherNo: rx },
        { note: rx },
        { reference: rx },
        { transactionId: rx },
        { categoryName: rx },
        { paidTo: rx },
        { receivedFrom: rx },
        { teacherId: rx },
        { studentId: rx },
        { recipientEmail: rx },
      ];
    }

    const col = getTransactionsCollection();
    const transactions = await col.find(query).sort({ date: -1, createdAt: -1 }).toArray();

    let totalIncome = 0;
    let totalExpense = 0;
    transactions.forEach((tx) => {
      const amt = Number(tx.amount) || 0;
      if (tx.type === "income") totalIncome += amt;
      else if (tx.type === "expense") totalExpense += amt;
    });

    res.json({
      success: true,
      count: transactions.length,
      metrics: {
        totalIncome,
        totalExpense,
        netBalance: totalIncome - totalExpense,
      },
      transactions: transactions.map((tx) => ({ ...tx, _id: String(tx._id) })),
    });
  } catch (err) {
    console.error("getTransactions error:", err);
    res.status(500).json({ success: false, message: "সার্ভার এরর", error: err.message });
  }
}

// Create Transaction (supports teacher/student recipient linking)
async function createTransaction(req, res) {
  try {
    const {
      type,
      categoryId,
      categoryName,
      amount,
      currency = "BDT",
      date,
      paymentMethod = "ক্যাশ",
      reference = "",
      note = "",
      paidTo = "",
      receivedFrom = "",
      recipientUserId = "",
      recipientRole = "",
      recipientEmail = "",
      teacherId = "",
      studentId = "",
      recipientDepartment = "",
      recipientDesignation = "",
      salaryMonth = "",
      transactionId = "",
      senderNumber = "",
      courseTitle = "",
    } = req.body || {};

    const numericAmount = Number(amount);
    if (!numericAmount || numericAmount <= 0) {
      return res.status(400).json({ success: false, message: "সঠিক টাকার পরিমাণ দিন।" });
    }

    // Auto-resolve linked teacher if teacherId or recipientEmail was supplied without recipientUserId
    let resolvedRecipientUserId = String(recipientUserId || "").trim();
    let resolvedRecipientRole = String(recipientRole || "").trim().toLowerCase();
    let resolvedRecipientEmail = String(recipientEmail || "").trim().toLowerCase();
    let resolvedTeacherId = String(teacherId || "").trim();
    let resolvedPaidTo = String(paidTo || "").trim();
    let resolvedDepartment = String(recipientDepartment || "").trim();
    let resolvedDesignation = String(recipientDesignation || "").trim();

    if (type === "expense" && !resolvedRecipientUserId && (resolvedTeacherId || resolvedRecipientEmail)) {
      const lookupOr = [];
      if (resolvedTeacherId) lookupOr.push({ teacherId: resolvedTeacherId });
      if (resolvedRecipientEmail) lookupOr.push({ email: resolvedRecipientEmail });
      const matchedTeacher = await getUsersCollection()
        .findOne({ role: "teacher", $or: lookupOr })
        .catch(() => null);
      if (matchedTeacher) {
        resolvedRecipientUserId = String(matchedTeacher._id);
        resolvedRecipientRole = "teacher";
        resolvedRecipientEmail = matchedTeacher.email || resolvedRecipientEmail;
        resolvedTeacherId = matchedTeacher.teacherId || resolvedTeacherId;
        resolvedPaidTo = resolvedPaidTo || matchedTeacher.name || "";
        resolvedDepartment = resolvedDepartment || matchedTeacher.department || "";
        resolvedDesignation = resolvedDesignation || matchedTeacher.designation || "";
      }
    }

    const col = getTransactionsCollection();
    const count = await col.countDocuments();
    const year = new Date().getFullYear();
    const seqStr = String(count + 1).padStart(4, "0");
    const voucherNo = `VCH-${year}-${seqStr}`;

    const newTx = {
      voucherNo,
      type,
      categoryId: categoryId || "",
      categoryName: categoryName || "সাধারণ",
      amount: numericAmount,
      currency: String(currency || "BDT").toUpperCase(),
      date: date || new Date().toISOString().split("T")[0],
      paymentMethod,
      reference: String(reference || transactionId || "").trim(),
      transactionId: String(transactionId || reference || "").trim(),
      senderNumber: String(senderNumber || "").trim(),
      note: String(note || "").trim(),
      paidTo: resolvedPaidTo,
      receivedFrom: String(receivedFrom || "").trim(),
      recipientUserId: resolvedRecipientUserId,
      recipientRole: resolvedRecipientRole,
      recipientEmail: resolvedRecipientEmail,
      teacherId: resolvedTeacherId,
      studentId: String(studentId || "").trim(),
      recipientDepartment: resolvedDepartment,
      recipientDesignation: resolvedDesignation,
      salaryMonth: String(salaryMonth || "").trim(),
      courseTitle: String(courseTitle || "").trim(),
      createdBy: req.user?.name || req.user?.email || "অ্যাকাউন্ট্যান্ট",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const result = await col.insertOne(newTx);

    // Non-blocking automated HTML email receipt for student fee/voucher income transactions
    if (type === "income") {
      setImmediate(async () => {
        try {
          const sId = String(newTx.studentId || "").trim();
          const rEmail = String(newTx.recipientEmail || "").trim().toLowerCase();
          const rUid = String(newTx.recipientUserId || "").trim();
          const isStudentLinked =
            newTx.recipientRole === "student" || Boolean(sId || rEmail || rUid);

          if (!isStudentLinked) return;

          const lookupOr = [];
          if (rUid && ObjectId.isValid(rUid)) lookupOr.push({ _id: new ObjectId(rUid) });
          if (rEmail) lookupOr.push({ email: rEmail });
          if (sId) lookupOr.push({ studentId: sId });

          let matchedStudent = null;
          if (lookupOr.length > 0) {
            matchedStudent = await getUsersCollection()
              .findOne({ $or: lookupOr }, { projection: { password: 0, passwordHash: 0 } })
              .catch(() => null);
          }

          let fallbackEnrollment = null;
          if ((!matchedStudent || !matchedStudent.guardianEmail) && (rEmail || sId)) {
            const enrOr = [];
            if (rEmail) enrOr.push({ userEmail: rEmail });
            if (sId) enrOr.push({ studentId: sId });
            fallbackEnrollment = await getCourseEnrollmentsCollection()
              .findOne({ $or: enrOr }, { sort: { appliedAt: -1 } })
              .catch(() => null);
          }

          const resolvedStudentEmail = String(
            matchedStudent?.studentEmail || matchedStudent?.email || rEmail || ""
          )
            .trim()
            .toLowerCase();
          const resolvedGuardianEmail = String(
            req.body?.guardianEmail ||
              matchedStudent?.guardianEmail ||
              fallbackEnrollment?.guardianEmail ||
              ""
          )
            .trim()
            .toLowerCase();
          const resolvedRouting =
            matchedStudent?.guardianEmailRouting ||
            fallbackEnrollment?.guardianEmailRouting ||
            "both";

          const { toEmail, ccEmails } = resolveStudentEmailRecipients({
            studentEmail: resolvedStudentEmail,
            guardianEmail: resolvedGuardianEmail,
            routing: resolvedRouting,
          });

          if (!toEmail) return;

          await sendFeeVoucherReceiptEmail({
            toEmail,
            ccEmails,
            studentName:
              newTx.receivedFrom ||
              matchedStudent?.name ||
              fallbackEnrollment?.userName ||
              "শিক্ষার্থী",
            studentId: newTx.studentId || matchedStudent?.studentId || "",
            voucherNo: newTx.voucherNo,
            amount: newTx.amount,
            currency: newTx.currency,
            date: newTx.date,
            paymentMethod: newTx.paymentMethod,
            categoryName: newTx.categoryName,
            courseTitle: newTx.courseTitle || fallbackEnrollment?.courseTitle || "",
            salaryMonth: newTx.salaryMonth || "",
            statusLabel: "পরিশোধিত ও ভাউচার জারি (Paid)",
            note: newTx.note || "",
          });
        } catch (mailErr) {
          console.warn(
            "Non-blocking student fee voucher receipt email warning:",
            mailErr?.message || mailErr
          );
        }
      });
    }

    res.json({
      success: true,
      message: `লেনদেন সফলভাবে সংরক্ষণ করা হয়েছে! ভাউচার নং: ${voucherNo}`,
      transaction: { ...newTx, _id: String(result.insertedId) },
    });
  } catch (err) {
    console.error("createTransaction error:", err);
    res.status(500).json({ success: false, message: "সার্ভার এরর", error: err.message });
  }
}

// Monthly Income & Expense Report (GET /api/finance/monthly-report?month=YYYY-MM)
async function getMonthlyReport(req, res) {
  try {
    const requestedMonth = String(req.query?.month || "").trim();
    const month = /^\d{4}-\d{2}$/.test(requestedMonth) ? requestedMonth : getCurrentMonthKey();

    const col = getTransactionsCollection();
    const transactions = await col
      .find({ date: { $regex: `^${escapeRegex(month)}` } })
      .sort({ date: -1, createdAt: -1 })
      .toArray();

    let totalIncome = 0;
    let totalExpense = 0;
    let incomeCount = 0;
    let expenseCount = 0;
    const incomeCatMap = new Map();
    const expenseCatMap = new Map();

    for (const tx of transactions) {
      const amt = Number(tx.amount) || 0;
      const cat = String(tx.categoryName || "সাধারণ").trim();
      if (tx.type === "income") {
        totalIncome += amt;
        incomeCount += 1;
        const prev = incomeCatMap.get(cat) || { categoryName: cat, amount: 0, count: 0 };
        prev.amount += amt;
        prev.count += 1;
        incomeCatMap.set(cat, prev);
      } else if (tx.type === "expense") {
        totalExpense += amt;
        expenseCount += 1;
        const prev = expenseCatMap.get(cat) || { categoryName: cat, amount: 0, count: 0 };
        prev.amount += amt;
        prev.count += 1;
        expenseCatMap.set(cat, prev);
      }
    }

    const incomeByCategory = Array.from(incomeCatMap.values()).sort((a, b) => b.amount - a.amount);
    const expenseByCategory = Array.from(expenseCatMap.values()).sort((a, b) => b.amount - a.amount);

    return res.json({
      success: true,
      month,
      summary: {
        totalIncome,
        totalExpense,
        netBalance: totalIncome - totalExpense,
        incomeCount,
        expenseCount,
        totalCount: transactions.length,
      },
      incomeByCategory,
      expenseByCategory,
      transactions: transactions.map((tx) => ({ ...tx, _id: String(tx._id) })),
    });
  } catch (err) {
    console.error("getMonthlyReport error:", err);
    return res.status(500).json({
      success: false,
      message: "মাসিক আর্থিক রিপোর্ট লোড করতে সমস্যা হয়েছে।",
    });
  }
}

// Helper: build query matching all finance transactions linked to a given user profile
function buildUserFinanceQuery({ userId, email, teacherId, studentId }) {
  const orConditions = [];
  if (userId) {
    orConditions.push({ recipientUserId: String(userId) });
  }
  if (email) {
    const cleanEmail = String(email).toLowerCase().trim();
    orConditions.push({ recipientEmail: cleanEmail });
    orConditions.push({
      recipientEmail: { $regex: `^${escapeRegex(cleanEmail)}$`, $options: "i" },
    });
  }
  if (teacherId) {
    orConditions.push({ teacherId: String(teacherId).trim() });
  }
  if (studentId) {
    orConditions.push({ studentId: String(studentId).trim() });
  }
  return orConditions;
}

// Authenticated Teacher / Student own Finance History (GET /api/finance/my-history)
async function getMyFinanceHistory(req, res) {
  try {
    const actorId = req.user?.id ? String(req.user.id) : "";
    const actorEmail = req.user?.email ? String(req.user.email).toLowerCase().trim() : "";
    const actorRole = String(req.user?.role || "student").toLowerCase();

    const usersCol = getUsersCollection();
    const userOr = [];
    if (actorId && ObjectId.isValid(actorId)) userOr.push({ _id: new ObjectId(actorId) });
    if (actorEmail) userOr.push({ email: actorEmail });

    const userDoc =
      userOr.length > 0
        ? await usersCol.findOne(
            { $or: userOr },
            { projection: { password: 0, passwordHash: 0 } }
          )
        : null;

    const resolvedId = userDoc ? String(userDoc._id) : actorId;
    const resolvedEmail = userDoc?.email ? String(userDoc.email).toLowerCase().trim() : actorEmail;
    const resolvedRole = String(userDoc?.role || actorRole).toLowerCase();
    const teacherId = userDoc?.teacherId || "";
    const studentId = userDoc?.studentId || "";

    const orConditions = buildUserFinanceQuery({
      userId: resolvedId,
      email: resolvedEmail,
      teacherId,
      studentId,
    });

    let transactions = [];
    if (orConditions.length > 0) {
      const txCol = getTransactionsCollection();
      const baseQuery =
        resolvedRole === "admin" || resolvedRole === "super_admin"
          ? { $and: [{ $or: orConditions }, { type: "expense" }] }
          : { $or: orConditions };
      transactions = await txCol
        .find(baseQuery)
        .sort({ date: -1, createdAt: -1 })
        .toArray();
    }

    // For students: also include any approved enrollments with paidAmount not yet present in finance_transactions
    if (resolvedRole === "student" && (resolvedId || resolvedEmail)) {
      try {
        const enrollOr = [];
        if (resolvedId) enrollOr.push({ userId: resolvedId });
        if (resolvedEmail) enrollOr.push({ userEmail: resolvedEmail });
        const paidEnrollments = await getCourseEnrollmentsCollection()
          .find(
            { $or: enrollOr, paidAmount: { $gt: 0 } },
            { projection: { passwordHash: 0 } }
          )
          .sort({ appliedAt: -1 })
          .toArray();

        const existingEnrollmentIds = new Set(
          transactions.map((t) => String(t.enrollmentId || "")).filter(Boolean)
        );
        const existingTxns = new Set(
          transactions.map((t) => String(t.transactionId || t.reference || "").toLowerCase()).filter(Boolean)
        );

        for (const enr of paidEnrollments) {
          const enrIdStr = String(enr._id);
          const txnLower = String(enr.transactionId || "").toLowerCase();
          if (existingEnrollmentIds.has(enrIdStr) || (txnLower && existingTxns.has(txnLower))) {
            continue;
          }
          transactions.push({
            _id: `enr-${enrIdStr}`,
            voucherNo: enr.status === "approved" ? `ENR-${enr.studentId || "STD"}` : "অপেক্ষমাণ",
            type: "income",
            categoryName: "কোর্স ভর্তি ফি (Course Enrollment)",
            amount: Number(enr.paidAmount) || 0,
            currency: enr.currency || "BDT",
            date: enr.paymentDate || (enr.appliedAt ? new Date(enr.appliedAt).toISOString().split("T")[0] : ""),
            paymentMethod: enr.paymentMethod || "ম্যানুয়াল পেমেন্ট",
            reference: enr.transactionId || "",
            transactionId: enr.transactionId || "",
            senderNumber: enr.senderNumber || "",
            courseTitle: enr.courseTitle || "",
            status: enr.status || "pending",
            note: `${enr.courseTitle || "কোর্স"} — ভর্তি আবেদন (${enr.status === "approved" ? "অনুমোদিত" : enr.status === "rejected" ? "বাতিল" : "অনুমোদনের অপেক্ষায়"})`,
            createdAt: enr.appliedAt || new Date(),
          });
        }
      } catch (enrErr) {
        console.warn("Student enrollment finance merge warning:", enrErr?.message || enrErr);
      }
    }

    let totalIncome = 0;
    let totalExpense = 0;
    for (const tx of transactions) {
      const amt = Number(tx.amount) || 0;
      if (tx.type === "income") totalIncome += amt;
      else if (tx.type === "expense") totalExpense += amt;
    }

    return res.json({
      success: true,
      role: resolvedRole,
      user: userDoc
        ? {
            _id: String(userDoc._id),
            name: userDoc.name,
            email: userDoc.email,
            role: resolvedRole,
            teacherId: teacherId || null,
            studentId: studentId || null,
            department: userDoc.department || "",
          }
        : null,
      summary: {
        totalIncome,
        totalExpense,
        totalAmount:
          resolvedRole === "teacher" ||
          resolvedRole === "admin" ||
          resolvedRole === "super_admin"
            ? totalExpense
            : totalIncome,
        count: transactions.length,
      },
      transactions: transactions.map((tx) => ({ ...tx, _id: String(tx._id) })),
    });
  } catch (err) {
    console.error("getMyFinanceHistory error:", err);
    return res.status(500).json({
      success: false,
      message: "আর্থিক ইতিহাস লোড করতে সমস্যা হয়েছে।",
      transactions: [],
    });
  }
}

// Admin lookup of a specific Teacher or Student's Finance History (GET /api/finance/user-history/:userId)
async function getUserFinanceHistory(req, res) {
  try {
    const rawId = decodeURIComponent(String(req.params?.userId || "")).trim();
    const qEmail = String(req.query?.email || "").toLowerCase().trim();
    const qTeacherId = String(req.query?.teacherId || "").trim();
    const qStudentId = String(req.query?.studentId || "").trim();

    const usersCol = getUsersCollection();
    const findUserOr = [];
    if (rawId && rawId !== "lookup") {
      if (ObjectId.isValid(rawId)) findUserOr.push({ _id: new ObjectId(rawId) });
      if (rawId.includes("@")) findUserOr.push({ email: rawId.toLowerCase() });
      findUserOr.push({ teacherId: rawId });
      findUserOr.push({ studentId: rawId });
    }
    if (qEmail) findUserOr.push({ email: qEmail });
    if (qTeacherId) findUserOr.push({ teacherId: qTeacherId });
    if (qStudentId) findUserOr.push({ studentId: qStudentId });

    const userDoc =
      findUserOr.length > 0
        ? await usersCol.findOne(
            { $or: findUserOr },
            { projection: { password: 0, passwordHash: 0 } }
          )
        : null;

    const resolvedId = userDoc ? String(userDoc._id) : rawId !== "lookup" ? rawId : "";
    const resolvedEmail = userDoc?.email ? String(userDoc.email).toLowerCase().trim() : qEmail;
    const resolvedTeacherId = userDoc?.teacherId || qTeacherId;
    const resolvedStudentId = userDoc?.studentId || qStudentId;

    const orConditions = buildUserFinanceQuery({
      userId: resolvedId,
      email: resolvedEmail,
      teacherId: resolvedTeacherId,
      studentId: resolvedStudentId,
    });

    let transactions = [];
    if (orConditions.length > 0) {
      transactions = await getTransactionsCollection()
        .find({ $or: orConditions })
        .sort({ date: -1, createdAt: -1 })
        .toArray();
    }

    let totalIncome = 0;
    let totalExpense = 0;
    for (const tx of transactions) {
      const amt = Number(tx.amount) || 0;
      if (tx.type === "income") totalIncome += amt;
      else if (tx.type === "expense") totalExpense += amt;
    }

    return res.json({
      success: true,
      user: userDoc
        ? {
            _id: String(userDoc._id),
            name: userDoc.name,
            email: userDoc.email,
            role: userDoc.role,
            teacherId: userDoc.teacherId || null,
            studentId: userDoc.studentId || null,
            paymentDetails: userDoc.paymentDetails || null,
          }
        : null,
      summary: {
        totalIncome,
        totalExpense,
        count: transactions.length,
      },
      transactions: transactions.map((tx) => ({ ...tx, _id: String(tx._id) })),
    });
  } catch (err) {
    console.error("getUserFinanceHistory error:", err);
    return res.status(500).json({
      success: false,
      message: "ব্যবহারকারীর আর্থিক ইতিহাস লোড করতে সমস্যা হয়েছে।",
      transactions: [],
    });
  }
}

// Helper: Parse numeric expected monthly fee from enrollment or default
function parseNumericFee(rawFee, fallback = 2000) {
  const num = Number(rawFee);
  if (!Number.isNaN(num) && num > 0) return num;
  const match = String(rawFee || "").replace(/,/g, "").match(/(\d+(?:\.\d+)?)/);
  if (match) {
    const parsed = Number(match[1]);
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
  }
  return fallback;
}

const BN_MONTH_SHORT = [
  "জানু",
  "ফেব্রু",
  "মার্চ",
  "এপ্রিল",
  "মে",
  "জুন",
  "জুলাই",
  "আগস্ট",
  "সেপ্টে",
  "অক্টো",
  "নভে",
  "ডিসে",
];

function getRecentMonths(targetMonth, count = 6) {
  const [yStr, mStr] = String(targetMonth || getCurrentMonthKey()).split("-");
  const baseYear = Number(yStr) || new Date().getFullYear();
  const baseMonthIdx = Math.max(0, Math.min(11, (Number(mStr) || 1) - 1));
  const list = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(baseYear, baseMonthIdx - i, 1);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const key = `${y}-${String(m).padStart(2, "0")}`;
    list.push({
      month: key,
      label: `${BN_MONTH_SHORT[m - 1]} ${String(y).slice(-2)}`,
    });
  }
  return list;
}

// Monthly Student Fee Status & Real-Time 6-Month Bar Chart Data (GET /api/finance/student-fee-status?month=YYYY-MM)
async function getStudentFeeStatus(req, res) {
  try {
    const rawMonth = String(req.query?.month || "").trim();
    const month = /^\d{4}-\d{2}$/.test(rawMonth) ? rawMonth : getCurrentMonthKey();

    const usersCol = getUsersCollection();
    const enrollmentsCol = getCourseEnrollmentsCollection();
    const txCol = getTransactionsCollection();

    const recentMonths = getRecentMonths(month, 6);
    const recentMonthSet = new Set(recentMonths.map((m) => m.month));

    const [studentUsers, approvedEnrollments, allIncomeTxs] = await Promise.all([
      usersCol
        .find(
          { role: "student", status: { $nin: ["inactive", "suspended"] } },
          { projection: { password: 0, passwordHash: 0 } }
        )
        .sort({ studentId: 1, name: 1 })
        .toArray(),
      enrollmentsCol
        .find({ status: "approved" }, { projection: { passwordHash: 0 } })
        .sort({ approvedAt: -1 })
        .toArray(),
      txCol
        .find({ type: "income" })
        .sort({ date: -1, createdAt: -1 })
        .toArray(),
    ]);

    // Build unified active student registry (keyed by lowercase email or _id)
    const studentMap = new Map();
    for (const u of studentUsers) {
      const emailKey = String(u.email || "").toLowerCase().trim();
      const key = emailKey || String(u._id);
      const primaryCourseObj =
        Array.isArray(u.enrolledCourses) && u.enrolledCourses.length > 0
          ? u.enrolledCourses[0]
          : null;
      const primaryCourse = primaryCourseObj?.courseTitle || "";
      const primaryCourseSlug = primaryCourseObj?.courseSlug || "";
      const cleanGuardian = String(u.guardianEmail || "").toLowerCase().trim();
      studentMap.set(key, {
        studentUserId: String(u._id),
        studentId: u.studentId || "",
        name: u.name || emailKey,
        email: emailKey,
        studentEmail: String(u.studentEmail || emailKey).toLowerCase().trim(),
        guardianEmail: cleanGuardian || emailKey,
        rawGuardianEmail: cleanGuardian,
        hasGuardianEmail: Boolean(cleanGuardian),
        guardianEmailRouting: u.guardianEmailRouting || "both",
        phone: u.whatsapp || u.phone || "",
        courseTitle: primaryCourse || "নির্ধারিত কোর্স",
        courseSlug: primaryCourseSlug,
        expectedFee: parseNumericFee(u.monthlyFee, 2000),
        currency: "BDT",
      });
    }

    for (const enr of approvedEnrollments) {
      const emailKey = String(enr.userEmail || "").toLowerCase().trim();
      const key = emailKey || String(enr.userId || enr._id);
      const expected = parseNumericFee(enr.paidAmount || enr.fee, 2000);
      const enrGuardian = String(enr.guardianEmail || "").toLowerCase().trim();
      if (studentMap.has(key)) {
        const cur = studentMap.get(key);
        if (!cur.studentId && enr.studentId) cur.studentId = enr.studentId;
        if (!cur.phone && (enr.whatsapp || enr.phone)) cur.phone = enr.whatsapp || enr.phone;
        if (!cur.hasGuardianEmail && enrGuardian) {
          cur.guardianEmail = enrGuardian;
          cur.rawGuardianEmail = enrGuardian;
          cur.hasGuardianEmail = true;
        }
        if (enr.courseTitle) cur.courseTitle = enr.courseTitle;
        if (enr.courseSlug) cur.courseSlug = enr.courseSlug;
        if (expected > 0) cur.expectedFee = expected;
        if (enr.currency) cur.currency = enr.currency;
      } else {
        studentMap.set(key, {
          studentUserId: String(enr.userId || ""),
          studentId: enr.studentId || "",
          name: enr.userName || emailKey,
          email: emailKey,
          studentEmail: String(enr.studentEmail || emailKey).toLowerCase().trim(),
          guardianEmail: enrGuardian || emailKey,
          rawGuardianEmail: enrGuardian,
          hasGuardianEmail: Boolean(enrGuardian),
          guardianEmailRouting: enr.guardianEmailRouting || "both",
          phone: enr.whatsapp || enr.phone || "",
          courseTitle: enr.courseTitle || "কোর্স",
          courseSlug: enr.courseSlug || "",
          expectedFee: expected,
          currency: enr.currency || "BDT",
        });
      }
    }

    const activeStudents = Array.from(studentMap.values());

    // Helper: match income transactions to a student for a specific month
    const matchStudentMonthPayments = (student, targetMonth) => {
      const sEmail = String(student.email || "").toLowerCase();
      const sId = String(student.studentId || "").trim();
      const sUid = String(student.studentUserId || "").trim();
      let paid = 0;
      let latestTx = null;

      for (const tx of allIncomeTxs) {
        const txMonth =
          tx.salaryMonth && /^\d{4}-\d{2}$/.test(tx.salaryMonth)
            ? tx.salaryMonth
            : String(tx.date || "").slice(0, 7);
        if (txMonth !== targetMonth) continue;

        const matchesUid = sUid && String(tx.recipientUserId || "") === sUid;
        const matchesEmail =
          sEmail && String(tx.recipientEmail || "").toLowerCase().trim() === sEmail;
        const matchesSid = sId && String(tx.studentId || "").trim() === sId;

        if (matchesUid || matchesEmail || matchesSid) {
          paid += Number(tx.amount) || 0;
          if (!latestTx) latestTx = tx;
        }
      }

      return { paid, latestTx };
    };

    // Selected month detailed breakdown
    let paidCount = 0;
    let unpaidCount = 0;
    let totalCollected = 0;
    let totalDue = 0;

    const students = activeStudents.map((st) => {
      const { paid, latestTx } = matchStudentMonthPayments(st, month);
      const isPaid = paid > 0;
      const dueAmount = isPaid ? Math.max(0, st.expectedFee - paid) : st.expectedFee;

      if (isPaid) {
        paidCount += 1;
        totalCollected += paid;
      } else {
        unpaidCount += 1;
        totalDue += st.expectedFee;
      }

      return {
        ...st,
        paidAmount: paid,
        dueAmount,
        status: isPaid ? "paid" : "unpaid",
        lastPaymentDate: latestTx?.date || null,
        paymentMethod: latestTx?.paymentMethod || "",
        voucherNo: latestTx?.voucherNo || "",
      };
    });

    // Sort: unpaid first so admins immediately see who needs follow-up, then by studentId
    students.sort((a, b) => {
      if (a.status !== b.status) return a.status === "unpaid" ? -1 : 1;
      return String(a.studentId || "").localeCompare(String(b.studentId || ""));
    });

    // Build 6-month real-time bar chart trend
    const monthlyTrend = recentMonths.map((mObj) => {
      let mPaidCount = 0;
      let mUnpaidCount = 0;
      let mCollected = 0;
      let mDue = 0;

      for (const st of activeStudents) {
        const { paid } = matchStudentMonthPayments(st, mObj.month);
        if (paid > 0) {
          mPaidCount += 1;
          mCollected += paid;
        } else {
          mUnpaidCount += 1;
          mDue += st.expectedFee;
        }
      }

      // Also include unlinked general tuition income in chart if higher
      let rawMonthIncome = 0;
      if (recentMonthSet.has(mObj.month)) {
        for (const tx of allIncomeTxs) {
          const txMonth =
            tx.salaryMonth && /^\d{4}-\d{2}$/.test(tx.salaryMonth)
              ? tx.salaryMonth
              : String(tx.date || "").slice(0, 7);
          if (txMonth === mObj.month) {
            rawMonthIncome += Number(tx.amount) || 0;
          }
        }
      }

      return {
        month: mObj.month,
        label: mObj.label,
        collected: Math.max(mCollected, rawMonthIncome),
        due: mDue,
        paidCount: mPaidCount,
        unpaidCount: mUnpaidCount,
      };
    });

    const totalStudents = students.length;
    const collectionRate =
      totalStudents > 0 ? Math.round((paidCount / totalStudents) * 100) : 0;

    return res.json({
      success: true,
      month,
      summary: {
        totalStudents,
        paidCount,
        unpaidCount,
        totalCollected,
        totalDue,
        collectionRate,
      },
      students,
      monthlyTrend,
    });
  } catch (err) {
    console.error("getStudentFeeStatus error:", err);
    return res.status(500).json({
      success: false,
      message: "শিক্ষার্থীদের মাসিক ফি তথ্য লোড করতে সমস্যা হয়েছে।",
      students: [],
      monthlyTrend: [],
    });
  }
}

// Send Guardian Fee Reminder Email — Single or Bulk (POST /api/finance/remind-guardian)
async function remindGuardian(req, res) {
  try {
    const body = req.body || {};
    const month = String(body.month || getCurrentMonthKey()).trim();

    let list = [];
    if (Array.isArray(body.recipients) && body.recipients.length > 0) {
      list = body.recipients.slice(0, 50);
    } else if (body.guardianEmail || body.email) {
      list = [
        {
          guardianEmail: body.guardianEmail || body.email,
          studentName: body.studentName || body.name || "শিক্ষার্থী",
          studentId: body.studentId || "",
          courseTitle: body.courseTitle || "",
          dueAmount: Number(body.dueAmount || body.expectedFee || 0),
          currency: body.currency || "BDT",
        },
      ];
    }

    if (list.length === 0) {
      return res.status(400).json({
        success: false,
        message: "গার্ডিয়ানের বৈধ ইমেইল ঠিকানা পাওয়া যায়নি।",
      });
    }

    let sentCount = 0;
    const failedList = [];

    for (const item of list) {
      const toEmail = String(item.guardianEmail || item.email || "").trim();
      if (!toEmail || !toEmail.includes("@")) {
        failedList.push({ name: item.studentName || "Unknown", reason: "অবৈধ ইমেইল" });
        continue;
      }
      try {
        await sendGuardianFeeReminderEmail({
          toEmail,
          studentName: item.studentName || item.name || "শিক্ষার্থী",
          studentId: item.studentId || "",
          courseTitle: item.courseTitle || "",
          monthLabel: month,
          dueAmount: Number(item.dueAmount || item.expectedFee || 0),
          currency: item.currency || "BDT",
        });
        sentCount += 1;
      } catch (mailErr) {
        failedList.push({
          name: item.studentName || toEmail,
          email: toEmail,
          reason: mailErr?.message || "মেইল পাঠানো যায়নি",
        });
      }
    }

    await recordAuditLog({
      actor: req.user,
      action: "GUARDIAN_FEE_REMINDER_SENT",
      target: { type: "finance_reminder", id: month, name: `Month ${month}` },
      details: { sentCount, failedCount: failedList.length },
      ip: req.ip,
    }).catch(() => {});

    if (sentCount === 0) {
      return res.status(502).json({
        success: false,
        sentCount: 0,
        failedCount: failedList.length,
        failedList,
        message:
          failedList[0]?.reason ||
          "গার্ডিয়ানের ইমেইলে রিমাইন্ডার পাঠানো সম্ভব হয়নি। SMTP কনফিগারেশন যাচাই করুন।",
      });
    }

    return res.json({
      success: true,
      sentCount,
      failedCount: failedList.length,
      failedList,
      message:
        list.length === 1
          ? `${list[0].studentName || "শিক্ষার্থী"}-এর গার্ডিয়ানের ইমেইলে ফি অনুস্মারক পাঠানো হয়েছে!`
          : `${sentCount} জন শিক্ষার্থীর গার্ডিয়ানের ইমেইলে ফি অনুস্মারক পাঠানো হয়েছে!`,
    });
  } catch (err) {
    console.error("remindGuardian error:", err);
    return res.status(500).json({
      success: false,
      message: "গার্ডিয়ান রিমাইন্ডার ইমেইল পাঠাতে ত্রুটি হয়েছে।",
    });
  }
}

// Custom Due/Information Bulk & Individual Dispatcher — Email + In-App Notice (POST /api/finance/dispatch-student-message)
async function dispatchStudentMessage(req, res) {
  try {
    const body = req.body || {};
    const recipients = Array.isArray(body.recipients) ? body.recipients.slice(0, 100) : [];
    const subjectTemplate = String(body.subject || "").trim();
    const messageTemplate = String(body.messageTemplate || body.message || "").trim();
    const month = String(body.month || getCurrentMonthKey()).trim();
    const priority = body.priority === "urgent" ? "urgent" : "normal";
    const sendEmail = body.sendEmail !== false;
    const sendNotice = body.sendNotice !== false;

    if (recipients.length === 0) {
      return res.status(400).json({
        success: false,
        message: "অন্তত একজন শিক্ষার্থী নির্বাচন করুন।",
      });
    }
    if (!subjectTemplate) {
      return res.status(400).json({
        success: false,
        message: "বার্তা/নোটিশের বিষয় (Subject) আবশ্যক।",
      });
    }
    if (!messageTemplate) {
      return res.status(400).json({
        success: false,
        message: "বার্তার মূল বিবরণ লিখুন।",
      });
    }
    if (!sendEmail && !sendNotice) {
      return res.status(400).json({
        success: false,
        message: "ইমেইল অথবা ইন-অ্যাপ নোটিশ—অন্তত একটি মাধ্যম নির্বাচন করুন।",
      });
    }

    const formatTemplate = (tpl, st) => {
      const currency = String(st.currency || "BDT").toUpperCase();
      const dueNum = Number(st.dueAmount ?? st.expectedFee ?? 0);
      const formattedDue =
        currency === "USD"
          ? `$${dueNum.toLocaleString("en-US")}`
          : `৳${dueNum.toLocaleString("bn-BD")}`;

      return String(tpl || "")
        .replace(/\{studentName\}/gi, st.studentName || st.name || "শিক্ষার্থী")
        .replace(/\{studentId\}/gi, st.studentId || "—")
        .replace(/\{dueAmount\}/gi, formattedDue)
        .replace(/\{month\}/gi, month)
        .replace(/\{courseTitle\}/gi, st.courseTitle || "নির্ধারিত কোর্স");
    };

    const noticesCol = getNoticesCollection();
    const now = new Date();
    const year = now.getFullYear();
    const prefix = BRANDING.shortEn ? BRANDING.shortEn.slice(0, 2).toUpperCase() : "QN";
    let baseNoticeCount = sendNotice ? await noticesCol.countDocuments() : 0;

    let emailSentCount = 0;
    let noticeCreatedCount = 0;
    const failedList = [];

    for (const item of recipients) {
      const studentName = String(item.studentName || item.name || "শিক্ষার্থী").trim();
      const studentId = String(item.studentId || "").trim();
      const studentUserId = String(item.studentUserId || item.userId || "").trim();
      const studentEmail = String(item.studentEmail || item.email || "").trim().toLowerCase();
      const guardianEmail = String(item.rawGuardianEmail || item.guardianEmail || "")
        .trim()
        .toLowerCase();
      const routing = item.guardianEmailRouting || "both";
      const courseTitle = String(item.courseTitle || "").trim();
      const dueAmount = Number(item.dueAmount ?? item.expectedFee ?? 0);
      const currency = String(item.currency || "BDT").toUpperCase();

      const resolvedSubject = formatTemplate(subjectTemplate, {
        ...item,
        studentName,
        studentId,
        courseTitle,
        dueAmount,
        currency,
      });
      const resolvedBody = formatTemplate(messageTemplate, {
        ...item,
        studentName,
        studentId,
        courseTitle,
        dueAmount,
        currency,
      });

      if (sendEmail) {
        const { toEmail, ccEmails } = resolveStudentEmailRecipients({
          studentEmail,
          guardianEmail,
          routing,
        });

        if (!toEmail) {
          failedList.push({ name: studentName, reason: "বৈধ ইমেইল পাওয়া যায়নি" });
        } else {
          try {
            await sendCustomStudentNoticeEmail({
              toEmail,
              ccEmails,
              subject: resolvedSubject,
              bodyText: resolvedBody,
              studentName,
              studentId,
              courseTitle,
              monthLabel: month,
              dueAmount,
              currency,
              priority,
            });
            emailSentCount += 1;
          } catch (mailErr) {
            failedList.push({
              name: studentName,
              email: toEmail,
              reason: mailErr?.message || "ইমেইল পাঠানো যায়নি",
            });
          }
        }
      }

      if (sendNotice && (studentUserId || studentEmail)) {
        baseNoticeCount += 1;
        const seq = String(baseNoticeCount).padStart(3, "0");
        const memoNo = `${prefix}/${year}/ব্যক্তিগত-${seq}`;
        const publisherIdentity = {
          userId: String(req.user?.id || req.user?.email || ""),
          name: String(req.user?.name || "প্রশাসন"),
          email: String(req.user?.email || "").toLowerCase(),
          role: String(req.user?.role || "admin").toLowerCase(),
          readAt: now,
        };

        await noticesCol.insertOne({
          memoNo,
          title: resolvedSubject,
          subject: resolvedSubject,
          description: resolvedBody,
          targetAudience: "individual",
          targetUserIds: studentUserId ? [studentUserId] : [],
          targetUserEmails: studentEmail ? [studentEmail] : [],
          targetStudentSummary: `${studentName}${studentId ? ` (${studentId})` : ""}`,
          dispatchChannel: sendEmail ? "email_and_notice" : "in_app",
          priority,
          attachmentUrl: "",
          publishedBy: req.user?.name || req.user?.email || "প্রশাসন",
          publishedByEmail: req.user?.email || "",
          signatoryName: "",
          signatoryTitle: "",
          readBy: [publisherIdentity],
          acknowledgements: [],
          createdAt: now,
          updatedAt: now,
        });
        noticeCreatedCount += 1;
      }
    }

    await recordAuditLog({
      actor: req.user,
      action: "CUSTOM_STUDENT_DISPATCH",
      target: { type: "student_dispatch", id: month, name: subjectTemplate },
      details: {
        recipientCount: recipients.length,
        sendEmail,
        sendNotice,
        emailSentCount,
        emailFailedCount: failedList.length,
        noticeCreatedCount,
      },
      ip: req.ip,
    }).catch(() => {});

    const statusSummaryParts = [];
    if (sendEmail) statusSummaryParts.push(`${emailSentCount}টি ইমেইল`);
    if (sendNotice) statusSummaryParts.push(`${noticeCreatedCount}টি ইন-অ্যাপ নোটিশ`);

    return res.json({
      success: true,
      emailSentCount,
      emailFailedCount: failedList.length,
      noticeCreatedCount,
      failedList,
      message: `${statusSummaryParts.join(" এবং ")} সফলভাবে পাঠানো হয়েছে!`,
    });
  } catch (err) {
    console.error("dispatchStudentMessage error:", err);
    return res.status(500).json({
      success: false,
      message: "কাস্টম বার্তা ও নোটিশ পাঠাতে সমস্যা হয়েছে।",
    });
  }
}

// Delete Transaction
async function deleteTransaction(req, res) {
  try {
    const { id } = req.params;
    const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    await getTransactionsCollection().deleteOne(filter);
    res.json({ success: true, message: "লেনদেন মুছে ফেলা হয়েছে।" });
  } catch (err) {
    console.error("deleteTransaction error:", err);
    res.status(500).json({ success: false, message: "সার্ভার এরর", error: err.message });
  }
}

module.exports = {
  getCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  lookupTeacher,
  getTransactions,
  createTransaction,
  getMonthlyReport,
  getMyFinanceHistory,
  getUserFinanceHistory,
  getStudentFeeStatus,
  remindGuardian,
  dispatchStudentMessage,
  deleteTransaction,
};
