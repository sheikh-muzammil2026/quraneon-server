const { ObjectId } = require("mongodb");
const {
  getCourseEnrollmentsCollection,
  getUsersCollection,
  getEmailOtpsCollection,
  getFinanceTransactionsCollection,
  initEmailOtpsTTLIndex,
} = require("../config/db");
const { recordAuditLog } = require("../services/auditLog.service");
const { hashPassword } = require("../utils/auth");
const { verifyEmailWithMx, validateEmailSyntax } = require("../utils/emailVerify");
const { generateSixDigitOtp, hashOtpCode, verifyOtpHash } = require("../utils/otp");
const {
  sendEnrollmentOtpEmail,
  resolveStudentEmailRecipients,
  sendFeeVoucherReceiptEmail,
  sendStudentWelcomeEmail,
} = require("../utils/mailer");
const { getTeacherScopedStudents } = require("../utils/teacherScope");
const { invalidateAuthUserCache } = require("../middleware/auth.middleware");

const ENROLLMENT_OTP_PURPOSE = "course_enrollment";

// 0. Send 6-digit OTP for guest course enrollment email verification
async function sendEnrollmentOtp(req, res) {
  try {
    const { email, userEmail, userName, courseTitle, courseId, courseSlug } = req.body || {};
    const targetEmail = email || userEmail || "";
    if (!targetEmail) {
      return res.status(400).json({ success: false, message: "ইমেইল ঠিকানা আবশ্যক।" });
    }

    const emailCheck = await verifyEmailWithMx(targetEmail);
    if (!emailCheck.isValid) {
      return res.status(400).json({
        success: false,
        message: emailCheck.message || "অনুগ্রহ করে একটি সঠিক ও বৈধ ইমেইল ঠিকানা দিন।",
      });
    }

    const normalizedEmail = emailCheck.normalized;

    // Prevent sending OTP if already pending/approved for the exact same course
    const courseMatch = [];
    if (courseId) courseMatch.push({ courseId: String(courseId).trim() });
    if (courseSlug) courseMatch.push({ courseSlug: String(courseSlug).trim() });
    if (courseMatch.length > 0) {
      const existing = await getCourseEnrollmentsCollection().findOne({
        userEmail: normalizedEmail,
        $or: courseMatch,
        status: { $in: ["pending", "approved"] },
      });
      if (existing) {
        return res.status(400).json({
          success: false,
          status: existing.status,
          enrollment: { ...existing, passwordHash: undefined, _id: String(existing._id) },
          message:
            existing.status === "approved"
              ? "আপনি ইতোমধ্যে এই কোর্সে ভর্তি রয়েছেন।"
              : "এই কোর্সে আপনার একটি আবেদন ইতোমধ্যেই প্রক্রিয়াধীন রয়েছে।",
        });
      }
    }

    await initEmailOtpsTTLIndex();
    const otpsCollection = getEmailOtpsCollection();

    const recent = await otpsCollection.findOne({
      email: normalizedEmail,
      purpose: ENROLLMENT_OTP_PURPOSE,
    });
    if (recent && recent.lastSentAt && Date.now() - new Date(recent.lastSentAt).getTime() < 45000) {
      const retryAfterSeconds = Math.ceil((45000 - (Date.now() - new Date(recent.lastSentAt).getTime())) / 1000);
      return res.status(429).json({
        success: false,
        retryAfterSeconds,
        message: "অনুগ্রহ করে পুনরায় কোড পাঠানোর আগে কিছুক্ষণ অপেক্ষা করুন।",
      });
    }

    const otp = generateSixDigitOtp();
    const otpHash = hashOtpCode(normalizedEmail, otp, ENROLLMENT_OTP_PURPOSE);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 10 * 60 * 1000);

    await otpsCollection.updateOne(
      { email: normalizedEmail, purpose: ENROLLMENT_OTP_PURPOSE },
      {
        $set: {
          email: normalizedEmail,
          purpose: ENROLLMENT_OTP_PURPOSE,
          otpHash,
          attempts: 0,
          expiresAt,
          lastSentAt: now,
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true }
    );

    const mailRes = await sendEnrollmentOtpEmail({
      toEmail: normalizedEmail,
      otp,
      userName: userName || "",
      courseTitle: courseTitle || "",
    });

    return res.json({
      success: true,
      message: "আপনার ইমেইলে ৬ ডিজিটের ভেরিফিকেশন কোড পাঠানো হয়েছে।",
      messageId: mailRes?.messageId || null,
    });
  } catch (error) {
    console.error("sendEnrollmentOtp error:", error);
    const status = error?.code === "SMTP_NOT_CONFIGURED" ? 503 : 500;
    return res.status(status).json({
      success: false,
      message:
        error?.code === "SMTP_NOT_CONFIGURED"
          ? error.message
          : "ইমেইলে ভেরিফিকেশন কোড পাঠানো সম্ভব হয়নি। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।",
    });
  }
}

/**
 * Generate sequential unique Student ID starting from "0401"
 * "04" = Student prefix code.
 * Sequence starts at 01 ("0401"), then 02 ("0402"), 03 ("0403")...
 */
async function generateNextStudentId() {
  const usersCollection = getUsersCollection();
  const enrollmentsCollection = getCourseEnrollmentsCollection();

  const [usersWithSid, enrollmentsWithSid] = await Promise.all([
    usersCollection
      .find({ studentId: { $exists: true, $ne: null } }, { projection: { studentId: 1 } })
      .toArray()
      .catch(() => []),
    enrollmentsCollection
      .find({ studentId: { $exists: true, $ne: null } }, { projection: { studentId: 1 } })
      .toArray()
      .catch(() => []),
  ]);

  let maxSequence = 0; // Baseline before 01 is 0

  const allStudentIds = [...usersWithSid, ...enrollmentsWithSid].map((doc) =>
    String(doc.studentId || "").trim()
  );

  for (const sid of allStudentIds) {
    if (sid.startsWith("04")) {
      const suffix = sid.slice(2);
      const parsedNum = parseInt(suffix, 10);
      if (!isNaN(parsedNum) && parsedNum > maxSequence) {
        maxSequence = parsedNum;
      }
    }
  }

  const nextSeq = maxSequence + 1;
  const formattedSuffix = nextSeq < 10 ? `0${nextSeq}` : `${nextSeq}`;
  return `04${formattedSuffix}`;
}

// 1. Submit course enrollment request (Logged-in Student or Guest)
async function submitEnrollment(req, res) {
  try {
    const enrollmentsCollection = getCourseEnrollmentsCollection();
    const {
      userId,
      userName,
      userEmail,
      studentEmail,
      guardianEmail,
      guardianEmailRouting,
      courseId,
      courseSlug,
      courseTitle,
      phone,
      fatherName,
      country,
      whatsapp,
      nationality,
      dateOfBirth,
      languagesUnderstood,
      preferredSchedule,
      preferredDays,
      otp,
      otpCode,
      password,
      paymentMethod,
      senderNumber,
      transactionId,
      paidAmount,
      currency,
      paymentDate,
      fee,
    } = req.body || {};

    const suppliedOtp = String(otp || otpCode || "").trim();
    const cleanName = String(userName || "").trim();
    const cleanCourseId = courseId ? String(courseId).trim() : "";
    const cleanCourseSlug = courseSlug ? String(courseSlug).trim() : cleanCourseId;
    const cleanPaymentMethod = String(paymentMethod || "").trim();
    const cleanSenderNumber = String(senderNumber || "").trim();
    const cleanTransactionId = String(transactionId || "").trim();
    const parsedPaidAmount = Number(paidAmount);
    const numericPaidAmount =
      Number.isFinite(parsedPaidAmount) && parsedPaidAmount > 0 ? parsedPaidAmount : 0;
    const cleanCurrency = String(currency || "USD").trim().toUpperCase() || "USD";

    // Payment submission is optional during course booking.
    const hasPaymentInfo = Boolean(
      cleanSenderNumber || cleanTransactionId || numericPaidAmount > 0
    );
    const cleanPaymentDate = hasPaymentInfo
      ? paymentDate && String(paymentDate).trim()
        ? String(paymentDate).trim()
        : new Date().toISOString().split("T")[0]
      : "";
    const resolvedPaymentStatus = hasPaymentInfo ? "pending" : "unpaid";

    if (hasPaymentInfo && (!cleanTransactionId || numericPaidAmount <= 0)) {
      return res.status(400).json({
        success: false,
        message:
          "পেমেন্ট তথ্য যুক্ত করলে অনুগ্রহ করে সঠিক ট্রানজেকশন আইডি এবং প্রদত্ত টাকার পরিমাণ পূরণ করুন, অথবা পেমেন্ট অংশ খালি রেখে আবেদন করুন।",
      });
    }

    if (!cleanName) {
      return res.status(400).json({
        success: false,
        message: "শিক্ষার্থীর পূর্ণ নাম আবশ্যক।",
      });
    }

    if (!userEmail || (!cleanCourseSlug && !cleanCourseId)) {
      return res.status(400).json({
        success: false,
        message: "শিক্ষার্থীর বৈধ ইমেইল ও কোর্সের তথ্য আবশ্যক।",
      });
    }

    const emailCheck = await verifyEmailWithMx(userEmail);
    if (!emailCheck.isValid) {
      return res.status(400).json({
        success: false,
        message: emailCheck.message || "অনুগ্রহ করে একটি সঠিক ও বৈধ জিমেইল/ইমেইল ঠিকানা দিন।",
      });
    }

    const email = emailCheck.normalized;

    let cleanGuardianEmail = "";
    if (guardianEmail && String(guardianEmail).trim()) {
      const gCheck = validateEmailSyntax(guardianEmail);
      if (!gCheck.isValid) {
        return res.status(400).json({
          success: false,
          message: gCheck.message || "অভিভাবকের ইমেইল ঠিকানাটি সঠিক নয়।",
        });
      }
      cleanGuardianEmail = gCheck.normalized;
    }

    const cleanRouting = ["both", "guardian_only", "student_only"].includes(
      String(guardianEmailRouting || "").trim()
    )
      ? String(guardianEmailRouting).trim()
      : "both";

    // Check if active pending or approved enrollment exists (by courseId OR courseSlug)
    const courseMatchConditions = [];
    if (cleanCourseId) courseMatchConditions.push({ courseId: cleanCourseId });
    if (cleanCourseSlug) courseMatchConditions.push({ courseSlug: cleanCourseSlug });

    const existing = await enrollmentsCollection.findOne({
      userEmail: email,
      $or: courseMatchConditions,
      status: { $in: ["pending", "approved"] },
    });

    if (existing) {
      if (existing.status === "approved") {
        return res.status(400).json({
          success: false,
          message: "আপনি ইতোমধ্যে এই কোর্সে ভর্তি রয়েছেন।",
          status: "approved",
          enrollment: existing,
        });
      }
      return res.status(400).json({
        success: false,
        message: "এই কোর্সে আপনার একটি আবেদন ইতোমধ্যেই প্রক্রিয়াধীন রয়েছে।",
        status: "pending",
        enrollment: existing,
      });
    }

    const cleanUserId = userId ? String(userId).trim() : "";

    // Enforce unique Transaction ID only when a Transaction ID is actually submitted
    if (cleanTransactionId) {
      const escapedTxn = cleanTransactionId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const txnRegex = { $regex: `^${escapedTxn}$`, $options: "i" };
      const [dupEnrollmentTxn, dupFinanceTxn] = await Promise.all([
        enrollmentsCollection.findOne({
          transactionId: txnRegex,
          status: { $ne: "rejected" },
        }),
        getFinanceTransactionsCollection()
          .findOne({
            $or: [{ transactionId: txnRegex }, { reference: txnRegex }],
          })
          .catch(() => null),
      ]);

      if (dupEnrollmentTxn || dupFinanceTxn) {
        return res.status(409).json({
          success: false,
          message:
            "এই ট্রানজেকশন আইডি (Transaction ID) ইতোমধ্যেই ব্যবহৃত হয়েছে। অনুগ্রহ করে সঠিক ও ইউনিক ট্রানজেকশন আইডি দিন।",
        });
      }
    }

    // Check whether user account already exists; require password (min 6 chars) for new student account creation
    const usersCollection = getUsersCollection();
    const existingAccount = await usersCollection.findOne({ email });
    const rawPassword = typeof password === "string" ? password : "";
    let passwordHash = null;

    if (rawPassword) {
      if (rawPassword.length < 6) {
        return res.status(400).json({
          success: false,
          message: "অ্যাকাউন্টের পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।",
        });
      }
      passwordHash = hashPassword(rawPassword);
    } else if (!existingAccount && !cleanUserId) {
      return res.status(400).json({
        success: false,
        message: "শিক্ষার্থী অ্যাকাউন্ট তৈরির জন্য কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড প্রদান করুন।",
      });
    }

    // Verify OTP for unauthenticated guest submissions (or when supplied)
    let verificationMethod = cleanUserId ? "authenticated_session" : "guest_email_otp";
    let isEmailVerified = Boolean(cleanUserId && existingAccount?.emailVerified);

    if (suppliedOtp) {
      await initEmailOtpsTTLIndex();
      const otpsCol = getEmailOtpsCollection();
      const otpRecord = await otpsCol.findOne({
        email,
        purpose: ENROLLMENT_OTP_PURPOSE,
      });

      if (!otpRecord || (otpRecord.expiresAt && new Date(otpRecord.expiresAt) < new Date())) {
        return res.status(400).json({
          success: false,
          message: "ভেরিফিকেশন কোডের মেয়াদ শেষ হয়ে গেছে। অনুগ্রহ করে নতুন কোড পাঠান।",
        });
      }

      if (!verifyOtpHash(email, suppliedOtp, ENROLLMENT_OTP_PURPOSE, otpRecord.otpHash)) {
        await otpsCol.updateOne({ _id: otpRecord._id }, { $inc: { attempts: 1 } });
        return res.status(400).json({
          success: false,
          message: "ভুল ভেরিফিকেশন কোড। অনুগ্রহ করে সঠিক ৬ ডিজিটের কোড দিন।",
        });
      }

      await otpsCol.deleteOne({ _id: otpRecord._id });
      verificationMethod = "guest_email_otp";
      isEmailVerified = true;
    } else if (!isEmailVerified) {
      return res.status(400).json({
        success: false,
        requiresOtp: true,
        message: "অনুগ্রহ করে আপনার ইমেইলে পাঠানো ৬ ডিজিটের ভেরিফিকেশন কোড প্রদান করুন।",
      });
    }

    // Provision or update a pending student user account on application submission
    // so the applicant exists with status: "pending" and cannot access dashboards before approval.
    let linkedPendingUserId = cleanUserId || (existingAccount ? String(existingAccount._id) : "");
    const nowTs = new Date();

    if (!existingAccount && passwordHash) {
      const pendingStudentUser = {
        name: cleanName,
        email,
        studentEmail: String(studentEmail || email).trim().toLowerCase(),
        guardianEmail: cleanGuardianEmail,
        guardianEmailRouting: cleanRouting,
        password: passwordHash,
        role: "student",
        status: "pending",
        phone: String(whatsapp || phone || "").trim(),
        whatsapp: String(whatsapp || phone || "").trim(),
        fatherName: fatherName ? String(fatherName).trim() : "",
        country: country ? String(country).trim() : "বাংলাদেশ",
        nationality: nationality ? String(nationality).trim() : "বাংলাদেশী",
        dateOfBirth: dateOfBirth || "",
        languagesUnderstood: languagesUnderstood ? String(languagesUnderstood).trim() : "বাংলা",
        enrolledCourses: [],
        emailVerified: isEmailVerified,
        authProvider: "credentials",
        createdAt: nowTs,
        updatedAt: nowTs,
      };
      const insertedPending = await usersCollection.insertOne(pendingStudentUser);
      linkedPendingUserId = String(insertedPending.insertedId);
      invalidateAuthUserCache(email);
    } else if (
      existingAccount &&
      ["pending", "inactive"].includes(String(existingAccount.status || "").toLowerCase())
    ) {
      const pendingPatch = {
        name: cleanName || existingAccount.name,
        status: "pending",
        emailVerified: isEmailVerified || Boolean(existingAccount.emailVerified),
        updatedAt: nowTs,
      };
      if (passwordHash) pendingPatch.password = passwordHash;
      if (whatsapp || phone) {
        pendingPatch.phone = String(whatsapp || phone).trim();
        pendingPatch.whatsapp = String(whatsapp || phone).trim();
      }
      if (fatherName) pendingPatch.fatherName = String(fatherName).trim();
      if (country) pendingPatch.country = String(country).trim();
      if (nationality) pendingPatch.nationality = String(nationality).trim();
      if (dateOfBirth) pendingPatch.dateOfBirth = dateOfBirth;
      if (languagesUnderstood) pendingPatch.languagesUnderstood = String(languagesUnderstood).trim();
      if (cleanGuardianEmail) pendingPatch.guardianEmail = cleanGuardianEmail;
      if (cleanRouting) pendingPatch.guardianEmailRouting = cleanRouting;

      await usersCollection.updateOne({ _id: existingAccount._id }, { $set: pendingPatch });
      linkedPendingUserId = String(existingAccount._id);
      invalidateAuthUserCache(email);
      invalidateAuthUserCache(linkedPendingUserId);
    }

    const enrollmentDoc = {
      userId: linkedPendingUserId,
      isGuest: !cleanUserId,
      userName: cleanName,
      userEmail: email,
      studentEmail: String(studentEmail || email).trim().toLowerCase(),
      guardianEmail: cleanGuardianEmail,
      guardianEmailRouting: cleanRouting,
      emailVerified: isEmailVerified,
      emailVerifiedByMx: true,
      verificationMethod,
      verifiedAt: isEmailVerified ? new Date() : null,
      phone: String(whatsapp || phone || "").trim(),
      courseId: cleanCourseId || cleanCourseSlug,
      courseSlug: cleanCourseSlug,
      courseTitle: courseTitle ? String(courseTitle).trim() : cleanCourseSlug,
      fatherName: fatherName ? String(fatherName).trim() : "",
      country: country ? String(country).trim() : "বাংলাদেশ",
      whatsapp: String(whatsapp || phone || "").trim(),
      nationality: nationality ? String(nationality).trim() : "বাংলাদেশী",
      dateOfBirth: dateOfBirth || "",
      languagesUnderstood: languagesUnderstood ? String(languagesUnderstood).trim() : "বাংলা",
      preferredSchedule: preferredSchedule ? String(preferredSchedule).trim() : "",
      preferredDays: preferredDays ? String(preferredDays).trim() : "",
      paymentStatus: resolvedPaymentStatus,
      paymentMethod: hasPaymentInfo ? cleanPaymentMethod || "The City Bank Limited" : "",
      senderNumber: hasPaymentInfo ? cleanSenderNumber : "",
      transactionId: hasPaymentInfo ? cleanTransactionId : "",
      paidAmount: numericPaidAmount,
      currency: cleanCurrency,
      paymentDate: cleanPaymentDate,
      fee: fee ? String(fee).trim() : numericPaidAmount > 0 ? `${cleanCurrency} ${numericPaidAmount}` : "",
      ...(passwordHash ? { passwordHash } : {}),
      status: "pending",
      adminFeedback: "",
      appliedAt: new Date(),
      updatedAt: new Date(),
    };

    const result = await enrollmentsCollection.insertOne(enrollmentDoc);
    const safeEnrollment = { ...enrollmentDoc, _id: result.insertedId.toString() };
    delete safeEnrollment.passwordHash;

    res.status(201).json({
      success: true,
      message: hasPaymentInfo
        ? "পেমেন্ট ও ভর্তি আবেদন সফলভাবে জমা হয়েছে! অ্যাডমিন অনুমোদন করার পর আপনি আপনার ইমেইল ও পাসওয়ার্ড দিয়ে লগইন করতে পারবেন।"
        : "আপনার কোর্স বুকিং ও ভর্তি আবেদন সফলভাবে জমা হয়েছে! অ্যাডমিন অনুমোদন করার পর আপনি আপনার ইমেইল ও পাসওয়ার্ড দিয়ে লগইন করতে পারবেন।",
      enrollmentId: result.insertedId.toString(),
      enrollment: safeEnrollment,
    });
  } catch (error) {
    console.error("Error submitting course enrollment:", error);
    res.status(500).json({
      success: false,
      message: "আবেদন জমা দিতে সমস্যা হয়েছে।",
    });
  }
}

// 2. Get enrollments with filters (Student: by email / Admin: all / Teacher: activeStudentsOnly)
async function getAllEnrollments(req, res) {
  try {
    const enrollmentsCollection = getCourseEnrollmentsCollection();
    const { userEmail, courseSlug, courseId, status, search, activeStudentsOnly } = req.query;

    const query = {};
    if (userEmail) query.userEmail = userEmail.toLowerCase().trim();
    if (courseId && courseSlug) {
      query.$or = [{ courseId: courseId.trim() }, { courseSlug: courseSlug.trim() }];
    } else if (courseId) {
      query.courseId = courseId.trim();
    } else if (courseSlug) {
      query.courseSlug = courseSlug.trim();
    }
    if (status) query.status = status;

    // Strict server-side isolation: teachers can ONLY view enrollments of their assigned students
    const callerRole = String(req.user?.role || "").toLowerCase();
    if (callerRole === "teacher") {
      const { studentIdStrings, studentEmails } = await getTeacherScopedStudents(req.user);
      if (studentIdStrings.length === 0 && studentEmails.length === 0) {
        return res.json({ success: true, count: 0, enrollments: [] });
      }
      const scopeOr = [];
      if (studentIdStrings.length > 0) {
        scopeOr.push({ userId: { $in: studentIdStrings } });
      }
      if (studentEmails.length > 0) {
        scopeOr.push({ userEmail: { $in: studentEmails } });
        scopeOr.push({ studentEmail: { $in: studentEmails } });
      }
      if (query.$or) {
        query.$and = [{ $or: query.$or }, { $or: scopeOr }];
        delete query.$or;
      } else {
        query.$or = scopeOr;
      }
    }

    if (search) {
      const searchOr = [
        { userName: { $regex: search, $options: "i" } },
        { userEmail: { $regex: search, $options: "i" } },
        { courseTitle: { $regex: search, $options: "i" } },
        { studentId: { $regex: search, $options: "i" } },
        { country: { $regex: search, $options: "i" } },
      ];
      if (query.$and) {
        query.$and.push({ $or: searchOr });
      } else if (query.$or) {
        query.$and = [{ $or: query.$or }, { $or: searchOr }];
        delete query.$or;
      } else {
        query.$or = searchOr;
      }
    }

    let enrollments = await enrollmentsCollection
      .find(query, { projection: { passwordHash: 0 } })
      .sort({ appliedAt: -1 })
      .toArray();

    if (activeStudentsOnly === "true" && enrollments.length > 0) {
      const usersCol = getUsersCollection();
      const inactiveUsers = await usersCol
        .find({ status: { $in: ["inactive", "suspended"] } }, { projection: { _id: 1, email: 1 } })
        .toArray();
      const inactiveIdSet = new Set(inactiveUsers.map((u) => String(u._id)));
      const inactiveEmailSet = new Set(
        inactiveUsers.map((u) => String(u.email || "").toLowerCase().trim()).filter(Boolean)
      );
      enrollments = enrollments.filter((enr) => {
        const uid = enr.userId ? String(enr.userId) : "";
        const email = String(enr.userEmail || "").toLowerCase().trim();
        return !inactiveIdSet.has(uid) && !inactiveEmailSet.has(email);
      });
    }

    res.json({
      success: true,
      count: enrollments.length,
      enrollments: enrollments.map((e) => ({ ...e, _id: String(e._id) })),
    });
  } catch (error) {
    console.error("Error fetching course enrollments:", error);
    res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// 3. Get single enrollment (enriched with linked user profile)
async function getEnrollmentById(req, res) {
  try {
    const enrollmentsCollection = getCourseEnrollmentsCollection();
    const { id } = req.params;

    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    const enrollment = await enrollmentsCollection.findOne(query, {
      projection: { passwordHash: 0 },
    });

    if (!enrollment) {
      return res.status(404).json({ success: false, message: "ভর্তি আবেদনটি খুঁজে পাওয়া যায়নি।" });
    }

    // Prevent teachers from fetching details of unassigned students by ID
    if (String(req.user?.role || "").toLowerCase() === "teacher") {
      const { studentIdStrings, studentEmails } = await getTeacherScopedStudents(req.user);
      const enrUid = enrollment.userId ? String(enrollment.userId) : "";
      const enrEmail = String(enrollment.userEmail || enrollment.studentEmail || "").toLowerCase().trim();
      const allowed =
        (enrUid && studentIdStrings.includes(enrUid)) ||
        (enrEmail && studentEmails.includes(enrEmail));
      if (!allowed) {
        return res.status(403).json({
          success: false,
          message: "এই শিক্ষার্থীর তথ্য দেখার অনুমতি আপনার নেই।",
        });
      }
    }

    let linkedUser = null;
    try {
      const usersCol = getUsersCollection();
      const userOr = [];
      if (enrollment.userId && ObjectId.isValid(enrollment.userId)) {
        userOr.push({ _id: new ObjectId(enrollment.userId) });
      }
      if (enrollment.userEmail) {
        userOr.push({ email: String(enrollment.userEmail).toLowerCase().trim() });
      }
      if (userOr.length > 0) {
        const found = await usersCol.findOne(
          { $or: userOr },
          { projection: { password: 0, passwordHash: 0 } }
        );
        if (found) linkedUser = { ...found, _id: String(found._id) };
      }
    } catch {
      linkedUser = null;
    }

    res.json({
      success: true,
      enrollment: { ...enrollment, _id: String(enrollment._id) },
      user: linkedUser,
    });
  } catch (error) {
    console.error("Error fetching enrollment:", error);
    res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// 4. Approve enrollment: Generate 0401+ Student ID if not already assigned, add to user enrolledCourses
async function approveEnrollment(req, res) {
  try {
    const enrollmentsCollection = getCourseEnrollmentsCollection();
    const usersCollection = getUsersCollection();
    const { id } = req.params;

    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    // Must include passwordHash here so newly approved student accounts receive their submitted password
    const enrollment = await enrollmentsCollection.findOne(query);

    if (!enrollment) {
      return res.status(404).json({ success: false, message: "আবেদনটি খুঁজে পাওয়া যায়নি।" });
    }

    const userEmail = enrollment.userEmail.toLowerCase().trim();
    const existingUser = await usersCollection.findOne({ email: userEmail });

    // Check if user already has studentId
    let studentId = existingUser?.studentId || enrollment.studentId;
    if (!studentId) {
      // Generate next 0401+ sequential ID
      studentId = await generateNextStudentId();
    }

    // 1. Update enrollment document (and remove stored passwordHash once activated)
    const numericPaidPreview = Number(enrollment.paidAmount) || 0;
    await enrollmentsCollection.updateOne(query, {
      $set: {
        status: "approved",
        studentId,
        paymentStatus: numericPaidPreview > 0 ? "paid" : enrollment.paymentStatus || "unpaid",
        approvedAt: new Date(),
        updatedAt: new Date(),
      },
      $unset: { passwordHash: "" },
    });

    // 2. Grant course access & auto-create / activate student user record
    const courseAccessItem = {
      courseSlug: enrollment.courseSlug,
      courseTitle: enrollment.courseTitle,
      enrolledAt: new Date(),
    };

    let resolvedUserId = existingUser ? String(existingUser._id) : "";

    if (existingUser) {
      const profilePatch = {
        studentId,
        role:
          existingUser.role === "admin" ||
          existingUser.role === "super_admin" ||
          existingUser.role === "teacher"
            ? existingUser.role
            : "student",
        status: existingUser.status === "suspended" ? "suspended" : "active",
        emailVerified: true,
        updatedAt: new Date(),
      };
      const existingStatusLower = String(existingUser.status || "").toLowerCase();
      if (
        enrollment.passwordHash &&
        (!existingUser.password || existingStatusLower === "pending" || existingStatusLower === "inactive")
      ) {
        profilePatch.password = enrollment.passwordHash;
      }
      if (enrollment.phone && !existingUser.phone) profilePatch.phone = enrollment.phone;
      if (enrollment.whatsapp && !existingUser.whatsapp) profilePatch.whatsapp = enrollment.whatsapp;
      if (enrollment.fatherName && !existingUser.fatherName) profilePatch.fatherName = enrollment.fatherName;
      if (enrollment.country && !existingUser.country) profilePatch.country = enrollment.country;
      if (enrollment.nationality && !existingUser.nationality) profilePatch.nationality = enrollment.nationality;
      if (enrollment.dateOfBirth && !existingUser.dateOfBirth) profilePatch.dateOfBirth = enrollment.dateOfBirth;
      if (enrollment.languagesUnderstood && !existingUser.languagesUnderstood) {
        profilePatch.languagesUnderstood = enrollment.languagesUnderstood;
      }
      if (enrollment.guardianEmail) {
        profilePatch.guardianEmail = String(enrollment.guardianEmail).trim().toLowerCase();
      }
      if (enrollment.guardianEmailRouting) {
        profilePatch.guardianEmailRouting = enrollment.guardianEmailRouting;
      }
      if (!existingUser.studentEmail) {
        profilePatch.studentEmail = userEmail;
      }

      await usersCollection.updateOne(
        { _id: existingUser._id },
        {
          $set: profilePatch,
          $addToSet: {
            enrolledCourses: courseAccessItem,
          },
        }
      );
    } else {
      const newStudentDoc = {
        name: enrollment.userName,
        email: userEmail,
        studentEmail: String(enrollment.studentEmail || userEmail).trim().toLowerCase(),
        guardianEmail: String(enrollment.guardianEmail || "").trim().toLowerCase(),
        guardianEmailRouting: enrollment.guardianEmailRouting || "both",
        ...(enrollment.passwordHash ? { password: enrollment.passwordHash } : {}),
        role: "student",
        status: "active",
        studentId,
        phone: enrollment.phone || "",
        whatsapp: enrollment.whatsapp || enrollment.phone || "",
        fatherName: enrollment.fatherName || "",
        country: enrollment.country || "",
        nationality: enrollment.nationality || "",
        dateOfBirth: enrollment.dateOfBirth || "",
        languagesUnderstood: enrollment.languagesUnderstood || "",
        enrolledCourses: [courseAccessItem],
        emailVerified: true,
        authProvider: "credentials",
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const insertedUser = await usersCollection.insertOne(newStudentDoc);
      resolvedUserId = String(insertedUser.insertedId);
    }

    // Back-link userId onto enrollment doc if it was created on approval
    if (resolvedUserId && String(enrollment.userId || "") !== resolvedUserId) {
      await enrollmentsCollection.updateOne(query, {
        $set: { userId: resolvedUserId },
      });
    }

    // Invalidate auth cache so newly activated student can log in immediately
    invalidateAuthUserCache(userEmail);
    if (resolvedUserId) invalidateAuthUserCache(resolvedUserId);

    // 2b. Auto-record linked income transaction in finance_transactions (idempotent)
    const numericPaid = Number(enrollment.paidAmount) || 0;
    let recordedVoucherNo = "";
    if (numericPaid > 0) {
      try {
        const txCol = getFinanceTransactionsCollection();
        const enrollmentIdStr = String(enrollment._id);
        const alreadyRecorded = await txCol.findOne({
          $or: [
            { enrollmentId: enrollmentIdStr },
            ...(enrollment.transactionId ? [{ transactionId: enrollment.transactionId }] : []),
          ],
        });

        if (alreadyRecorded) {
          recordedVoucherNo = alreadyRecorded.voucherNo || "";
        } else {
          const txCount = await txCol.countDocuments();
          const year = new Date().getFullYear();
          const seqStr = String(txCount + 1).padStart(4, "0");
          const voucherNo = `VCH-${year}-${seqStr}`;
          recordedVoucherNo = voucherNo;

          await txCol.insertOne({
            voucherNo,
            type: "income",
            categoryId: "",
            categoryName: "কোর্স ভর্তি ফি (Course Enrollment)",
            amount: numericPaid,
            currency: enrollment.currency || "BDT",
            date: enrollment.paymentDate || new Date().toISOString().split("T")[0],
            paymentMethod: enrollment.paymentMethod || "ব্যাংক ট্রান্সফার",
            reference: enrollment.transactionId || "",
            transactionId: enrollment.transactionId || "",
            senderNumber: enrollment.senderNumber || "",
            receivedFrom: enrollment.userName || "",
            paidTo: "",
            recipientUserId: resolvedUserId,
            recipientRole: "student",
            recipientEmail: userEmail,
            studentId,
            courseTitle: enrollment.courseTitle || "",
            enrollmentId: enrollmentIdStr,
            note: `${enrollment.courseTitle || "কোর্স"} — ভর্তি ফি (শিক্ষার্থী আইডি: ${studentId})`,
            createdBy: req.user?.name || req.user?.email || "অ্যাডমিন",
            createdAt: new Date(),
            updatedAt: new Date(),
          });
        }
      } catch (txErr) {
        console.error("Auto-recording enrollment finance transaction warning:", txErr);
      }

      // Non-blocking automated HTML email receipt to Guardian (and Student per routing)
      const resolvedGuardian = String(
        enrollment.guardianEmail || existingUser?.guardianEmail || ""
      ).trim().toLowerCase();
      const resolvedRouting =
        enrollment.guardianEmailRouting || existingUser?.guardianEmailRouting || "both";
      const { toEmail, ccEmails } = resolveStudentEmailRecipients({
        studentEmail: userEmail,
        guardianEmail: resolvedGuardian,
        routing: resolvedRouting,
      });

      if (toEmail) {
        setImmediate(() => {
          sendFeeVoucherReceiptEmail({
            toEmail,
            ccEmails,
            studentName: enrollment.userName || "শিক্ষার্থী",
            studentId,
            voucherNo: recordedVoucherNo || `ENR-${studentId}`,
            amount: numericPaid,
            currency: enrollment.currency || "BDT",
            date: enrollment.paymentDate || new Date().toISOString().split("T")[0],
            paymentMethod: enrollment.paymentMethod || "ব্যাংক ট্রান্সফার",
            categoryName: "কোর্স ভর্তি ফি (অনুমোদিত)",
            courseTitle: enrollment.courseTitle || "",
            statusLabel: "ভর্তি ও পেমেন্ট অনুমোদিত",
            note: `শিক্ষার্থী আইডি: ${studentId}`,
          }).catch((mailErr) => {
            console.warn("Non-blocking enrollment approval receipt email failed:", mailErr?.message || mailErr);
          });
        });
      }
    }

    // 2c. Non-blocking automated Welcome Email to the approved student (CC guardian if different)
    const guardianForWelcome = String(
      enrollment.guardianEmail || existingUser?.guardianEmail || ""
    )
      .trim()
      .toLowerCase();
    const welcomeCc =
      guardianForWelcome && guardianForWelcome !== userEmail ? [guardianForWelcome] : [];
    setImmediate(() => {
      sendStudentWelcomeEmail({
        toEmail: userEmail,
        ccEmails: welcomeCc,
        studentName: enrollment.userName || existingUser?.name || "Student",
        studentId,
        courseTitle: enrollment.courseTitle || enrollment.courseSlug || "Course",
        paymentStatus: numericPaid > 0 ? "paid" : enrollment.paymentStatus || "unpaid",
      }).catch((mailErr) => {
        console.warn("Non-blocking student welcome email failed:", mailErr?.message || mailErr);
      });
    });

    // 3. Record audit log
    await recordAuditLog({
      actor: req.user,
      action: "COURSE_ENROLLMENT_APPROVED",
      target: {
        type: "course_enrollment",
        id: enrollment._id.toString(),
        name: `${enrollment.userName} - ${enrollment.courseTitle}`,
      },
      details: {
        studentId,
        courseSlug: enrollment.courseSlug,
        userEmail: enrollment.userEmail,
      },
      ip: req.ip,
    });

    res.json({
      success: true,
      message: `কোর্সে ভর্তি আবেদন সফলভাবে অনুমোদিত হয়েছে। শিক্ষার্থী আইডি: ${studentId}`,
      studentId,
      status: "approved",
    });
  } catch (error) {
    console.error("Error approving course enrollment:", error);
    res.status(500).json({ success: false, message: "অনুমোদনে সমস্যা হয়েছে।" });
  }
}

// 5. Reject enrollment with adminFeedback note
async function rejectEnrollment(req, res) {
  try {
    const enrollmentsCollection = getCourseEnrollmentsCollection();
    const { id } = req.params;
    const { adminFeedback } = req.body;

    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    const feedbackNote =
      adminFeedback && adminFeedback.trim()
        ? adminFeedback.trim()
        : "আবেদন পর্যালোচনায় তথ্যের ঘাটতি থাকায় এই মুহূর্তে আবেদনটি গ্রহণ করা সম্ভব হয়নি। অনুগ্রহ করে বিস্তারিত তথ্যসহ পুনরায় আবেদন করুন।";

    const result = await enrollmentsCollection.updateOne(query, {
      $set: {
        status: "rejected",
        adminFeedback: feedbackNote,
        rejectedAt: new Date(),
        updatedAt: new Date(),
      },
    });

    if (result.matchedCount === 0) {
      return res.status(404).json({ success: false, message: "আবেদনটি খুঁজে পাওয়া যায়নি।" });
    }

    // Record audit log
    await recordAuditLog({
      actor: req.user,
      action: "COURSE_ENROLLMENT_REJECTED",
      target: {
        type: "course_enrollment",
        id: id,
      },
      details: {
        reason: feedbackNote,
      },
      ip: req.ip,
    });

    res.json({
      success: true,
      message: "ভর্তি আবেদন বাতিল করা হয়েছে এবং শিক্ষার্থীকে কারণ জানানো হয়েছে।",
      status: "rejected",
      adminFeedback: feedbackNote,
    });
  } catch (error) {
    console.error("Error rejecting course enrollment:", error);
    res.status(500).json({ success: false, message: "বাতিল করতে সমস্যা হয়েছে।" });
  }
}

// 6. Delete enrollment
async function deleteEnrollment(req, res) {
  try {
    const enrollmentsCollection = getCourseEnrollmentsCollection();
    const { id } = req.params;

    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    const result = await enrollmentsCollection.deleteOne(query);

    if (result.deletedCount === 0) {
      return res.status(404).json({ success: false, message: "আবেদনটি পাওয়া যায়নি।" });
    }

    res.json({ success: true, message: "আবেদন মুছে ফেলা হয়েছে।" });
  } catch (error) {
    console.error("Error deleting course enrollment:", error);
    res.status(500).json({ success: false, message: "মুছতে সমস্যা হয়েছে।" });
  }
}

// Unified PATCH /:id supporting { action: "approve" | "reject", adminFeedback }
async function patchEnrollment(req, res) {
  const action = String(req.body?.action || "").toLowerCase().trim();
  if (action === "approve") return approveEnrollment(req, res);
  if (action === "reject") return rejectEnrollment(req, res);
  return res.status(400).json({ success: false, message: "Invalid action" });
}

module.exports = {
  sendEnrollmentOtp,
  submitEnrollment,
  getAllEnrollments,
  getEnrollmentById,
  approveEnrollment,
  rejectEnrollment,
  patchEnrollment,
  deleteEnrollment,
  generateNextStudentId,
};
