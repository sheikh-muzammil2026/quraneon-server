const express = require("express");
const router = express.Router();
const {
  getUsersCollection,
  getEmailOtpsCollection,
  getEmailVerificationsCollection,
  getCourseEnrollmentsCollection,
  getTeacherApplicationsCollection,
  initEmailOtpsTTLIndex,
} = require("../config/db");
const { hashPassword, verifyPassword } = require("../utils/auth");
const { validateEmailSyntax, verifyEmailWithMx } = require("../utils/emailVerify");
const { generateSixDigitOtp, hashOtpCode, verifyOtpHash } = require("../utils/otp");
const {
  sendOtpEmail,
  sendPasswordResetEmail,
  sendRegisterOtpEmail,
} = require("../utils/mailer");
const { ObjectId } = require("mongodb");

/**
 * POST /api/auth/register
 * Registers user into MongoDB 'users' collection with hashed password
 */
router.post("/register", async (req, res) => {
  try {
    const { name, email, password, role, image, otp, otpCode, phone, country } = req.body || {};
    const suppliedOtp = otp || otpCode || "";

    if (!name || !email || !password) {
      return res.status(400).json({
        success: false,
        message: "নাম, ইমেইল এবং পাসওয়ার্ড আবশ্যক।",
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        success: false,
        message: "পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।",
      });
    }

    const usersCollection = getUsersCollection();
    const normalizedEmail = email.toLowerCase().trim();

    // Check duplicate email
    const existingUser = await usersCollection.findOne({ email: normalizedEmail });
    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: "এই ইমেইল দিয়ে ইতিমধ্যে একটি অ্যাকাউন্ট তৈরি করা আছে।",
      });
    }

    // Verify 6-digit registration OTP when supplied
    let emailVerified = false;
    if (suppliedOtp && String(suppliedOtp).trim()) {
      await initEmailOtpsTTLIndex();
      const otpsCol = getEmailOtpsCollection();
      const otpRecord = await otpsCol.findOne({ email: normalizedEmail, purpose: "register" });
      if (!otpRecord || (otpRecord.expiresAt && new Date(otpRecord.expiresAt) < new Date())) {
        return res.status(400).json({
          success: false,
          message: "ওটিপি কোডের মেয়াদ শেষ হয়ে গেছে। নতুন কোড পাঠান।",
        });
      }
      if (!verifyOtpHash(normalizedEmail, String(suppliedOtp).trim(), "register", otpRecord.otpHash)) {
        return res.status(400).json({
          success: false,
          message: "ভুল ভেরিফিকেশন কোড। অনুগ্রহ করে সঠিক ৬ ডিজিটের কোড দিন।",
        });
      }
      await otpsCol.deleteOne({ _id: otpRecord._id });
      emailVerified = true;
    }

    // Hash password & insert into 'users' collection
    const hashedPassword = hashPassword(password);
    const newUser = {
      name: name.trim(),
      email: normalizedEmail,
      password: hashedPassword,
      role: role || "student",
      status: "active",
      emailVerified,
      phone: phone ? String(phone).trim() : "",
      country: country ? String(country).trim() : "",
      image: image ? String(image).trim() : null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const result = await usersCollection.insertOne(newUser);

    return res.status(201).json({
      success: true,
      message: "নিবন্ধন সফলভাবে সম্পন্ন হয়েছে!",
      user: {
        id: result.insertedId,
        name: newUser.name,
        email: newUser.email,
        role: newUser.role,
        image: newUser.image,
      },
    });
  } catch (error) {
    console.error("Registration error:", error);
    return res.status(500).json({
      success: false,
      message: "নিবন্ধন সম্পন্ন করতে ব্যর্থ হয়েছে। দয়া করে আবার চেষ্টা করুন।",
      error: error.message,
    });
  }
});

/**
 * POST /api/auth/login
 * Authenticates user from MongoDB 'users' collection
 */
router.post("/login", async (req, res) => {
  try {
    const { email, password } = req.body || {};

    if (!email || !password) {
      return res.status(400).json({
        success: false,
        message: "দয়া করে ইমেইল ও পাসওয়ার্ড প্রদান করুন।",
      });
    }

    const emailCheck = validateEmailSyntax(email);
    if (!emailCheck.isValid) {
      return res.status(400).json({
        success: false,
        message:
          emailCheck.message ||
          "অনুগ্রহ করে একটি সঠিক ও বৈধ ইমেইল ঠিকানা দিন।",
      });
    }

    const usersCollection = getUsersCollection();
    const normalizedEmail = emailCheck.normalized;

    const user = await usersCollection.findOne({ email: normalizedEmail });
    if (!user) {
      // Check if applicant has a pending enrollment or teacher application awaiting Admin approval
      const [pendingEnrollment, pendingTeacherApp] = await Promise.all([
        getCourseEnrollmentsCollection()
          .findOne({ userEmail: normalizedEmail, status: "pending" })
          .catch(() => null),
        getTeacherApplicationsCollection()
          .findOne({ email: normalizedEmail, status: "pending" })
          .catch(() => null),
      ]);

      if (pendingTeacherApp) {
        return res.status(403).json({
          success: false,
          code: "PENDING_TEACHER_APPROVAL",
          message:
            "আপনার শিক্ষকতার আবেদনটি বর্তমানে অ্যাডমিনের পর্যালোচনা ও অনুমোদনের অপেক্ষায় রয়েছে। অনুমোদন সম্পন্ন হলে আপনি এই ইমেইল ও পাসওয়ার্ড দিয়ে লগইন করতে পারবেন।",
        });
      }

      if (pendingEnrollment) {
        return res.status(403).json({
          success: false,
          code: "PENDING_ENROLLMENT_APPROVAL",
          message:
            "আপনার কোর্সে ভর্তি আবেদনটি বর্তমানে অ্যাডমিনের অনুমোদনের অপেক্ষায় রয়েছে। অনুমোদন সম্পন্ন হলে আপনি এই ইমেইল ও পাসওয়ার্ড দিয়ে লগইন করতে পারবেন।",
        });
      }

      return res.status(401).json({
        success: false,
        message: "ভুল ইমেইল বা পাসওয়ার্ড। দয়া করে আবার চেষ্টা করুন।",
      });
    }

    const userStatus = String(user.status || "active").toLowerCase();
    if (userStatus === "pending") {
      return res.status(403).json({
        success: false,
        code: "PENDING_APPROVAL",
        message:
          "আপনার অ্যাকাউন্টটি বর্তমানে অ্যাডমিনের অনুমোদনের অপেক্ষায় রয়েছে। অনুমোদন সম্পন্ন হলে আপনি লগইন করতে পারবেন।",
      });
    }
    if (userStatus === "suspended" || userStatus === "inactive") {
      return res.status(403).json({
        success: false,
        code: "ACCOUNT_INACTIVE",
        message:
          "আপনার অ্যাকাউন্টটি বর্তমানে নিষ্ক্রিয় বা স্থগিত রয়েছে। অনুগ্রহ করে প্রশাসনের সাথে যোগাযোগ করুন।",
      });
    }

    if (!verifyPassword(password, user.password)) {
      return res.status(401).json({
        success: false,
        message: "ভুল ইমেইল বা পাসওয়ার্ড। দয়া করে আবার চেষ্টা করুন।",
      });
    }

    return res.status(200).json({
      success: true,
      message: "লগইন সফল হয়েছে!",
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role || "student",
        studentId: user.studentId || null,
        teacherId: user.teacherId || null,
        image: user.image || null,
      },
    });
  } catch (error) {
    console.error("Login error:", error);
    return res.status(500).json({
      success: false,
      message: "লগইন করতে ব্যর্থ হয়েছে। সার্ভার এরর।",
      error: error.message,
    });
  }
});

// Role verification endpoint
router.get("/me/:email", async (req, res) => {
  try {
    const usersCollection = getUsersCollection();
    const { email } = req.params;
    const user = await usersCollection.findOne({ email: email.toLowerCase().trim() });
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }
    res.json({
      success: true,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role || "student",
        studentId: user.studentId || null,
        teacherId: user.teacherId || null,
        image: user.image || null,
      },
    });
  } catch (error) {
    console.error("Error fetching user:", error);
    res.status(500).json({ success: false, message: "Internal Server Error" });
  }
});

function sanitizePaymentDetails(raw) {
  if (!raw || typeof raw !== "object") return null;
  const bank = raw.bank && typeof raw.bank === "object" ? raw.bank : {};
  const mfs = raw.mfs && typeof raw.mfs === "object" ? raw.mfs : {};
  return {
    bank: {
      bankName: String(bank.bankName || "").trim(),
      branchName: String(bank.branchName || "").trim(),
      accountHolderName: String(bank.accountHolderName || "").trim(),
      accountNumber: String(bank.accountNumber || "").trim(),
      routingNumber: String(bank.routingNumber || "").trim(),
    },
    mfs: {
      bkash: String(mfs.bkash || "").trim(),
      bkashType: String(mfs.bkashType || "Personal").trim(),
      nagad: String(mfs.nagad || "").trim(),
      rocket: String(mfs.rocket || "").trim(),
    },
    otherGateway: String(raw.otherGateway || "").trim(),
    updatedAt: new Date().toISOString(),
  };
}

// Profile endpoints
router.get("/profile", async (req, res) => {
  try {
    const usersCollection = getUsersCollection();
    const { email } = req.query;
    if (!email) {
      return res.status(400).json({ success: false, message: "Email required" });
    }
    const user = await usersCollection.findOne(
      { email: email.toLowerCase().trim() },
      { projection: { password: 0 } }
    );
    if (!user) {
      return res.status(404).json({ success: false, message: "User not found" });
    }
    return res.json({
      success: true,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role || "student",
        studentId: user.studentId || null,
        teacherId: user.teacherId || null,
        image: user.image || null,
        phone: user.phone || "",
        bio: user.bio || "",
        designation: user.designation || "",
        address: user.address || "",
        gender: user.gender || "",
        guardianEmail: user.guardianEmail || "",
        guardianEmailRouting: user.guardianEmailRouting || "both",
        paymentDetails: user.paymentDetails || null,
        createdAt: user.createdAt,
      },
    });
  } catch (error) {
    console.error("GET /profile error:", error);
    res.status(500).json({ success: false, message: error.message });
  }
});

router.put("/profile", async (req, res) => {
  try {
    const usersCollection = getUsersCollection();
    const {
      email,
      name,
      phone,
      bio,
      designation,
      address,
      gender,
      image,
      paymentDetails,
      guardianEmail,
      guardianEmailRouting,
    } = req.body || {};
    if (!email) {
      return res.status(400).json({ success: false, message: "Email required" });
    }
    const normalizedEmail = email.toLowerCase().trim();
    const updateFields = { updatedAt: new Date() };
    if (name !== undefined) updateFields.name = String(name).trim();
    if (phone !== undefined) updateFields.phone = String(phone).trim();
    if (bio !== undefined) updateFields.bio = String(bio).trim();
    if (designation !== undefined) updateFields.designation = String(designation).trim();
    if (address !== undefined) updateFields.address = String(address).trim();
    if (gender !== undefined) updateFields.gender = String(gender).trim();
    if (image !== undefined) updateFields.image = image ? String(image).trim() : null;
    if (guardianEmail !== undefined) {
      const cleanG = String(guardianEmail || "").trim().toLowerCase();
      if (cleanG) {
        const gCheck = validateEmailSyntax(cleanG);
        if (!gCheck.isValid) {
          return res.status(400).json({
            success: false,
            message: gCheck.message || "অভিভাবকের ইমেইল ঠিকানাটি সঠিক নয়।",
          });
        }
        updateFields.guardianEmail = gCheck.normalized;
      } else {
        updateFields.guardianEmail = "";
      }
    }
    if (
      guardianEmailRouting !== undefined &&
      ["both", "guardian_only", "student_only"].includes(String(guardianEmailRouting).trim())
    ) {
      updateFields.guardianEmailRouting = String(guardianEmailRouting).trim();
    }
    if (paymentDetails !== undefined) {
      updateFields.paymentDetails = sanitizePaymentDetails(paymentDetails);
    }

    await usersCollection.updateOne({ email: normalizedEmail }, { $set: updateFields });
    const updated = await usersCollection.findOne(
      { email: normalizedEmail },
      { projection: { password: 0 } }
    );
    return res.json({
      success: true,
      message: "Profile updated successfully",
      user: {
        id: updated._id,
        name: updated.name,
        email: updated.email,
        role: updated.role || "student",
        studentId: updated.studentId || null,
        teacherId: updated.teacherId || null,
        image: updated.image || null,
        phone: updated.phone || "",
        bio: updated.bio || "",
        designation: updated.designation || "",
        address: updated.address || "",
        gender: updated.gender || "",
        guardianEmail: updated.guardianEmail || "",
        guardianEmailRouting: updated.guardianEmailRouting || "both",
        paymentDetails: updated.paymentDetails || null,
      },
    });
  } catch (error) {
    console.error("PUT /profile error:", error);
    res.status(500).json({ success: false, message: error.message });
  }
});

router.post("/change-password", async (req, res) => {
  try {
    const usersCollection = getUsersCollection();
    const { email, currentPassword, newPassword } = req.body || {};
    if (!email || !currentPassword || !newPassword) {
      return res.status(400).json({ success: false, message: "সকল তথ্য আবশ্যক।" });
    }
    const normalizedEmail = email.toLowerCase().trim();
    const user = await usersCollection.findOne({ email: normalizedEmail });
    if (!user) {
      return res.status(404).json({ success: false, message: "ব্যবহারকারী পাওয়া যায়নি।" });
    }
    if (!verifyPassword(currentPassword, user.password)) {
      return res.status(400).json({ success: false, message: "বর্তমান পাসওয়ার্ডটি সঠিক নয়।" });
    }
    const hashed = hashPassword(newPassword);
    await usersCollection.updateOne(
      { email: normalizedEmail },
      { $set: { password: hashed, updatedAt: new Date() } }
    );
    return res.json({ success: true, message: "পাসওয়ার্ড সফলভাবে পরিবর্তন করা হয়েছে!" });
  } catch (error) {
    console.error("POST /change-password error:", error);
    res.status(500).json({ success: false, message: error.message });
  }
});

// Send 6-digit registration OTP
router.post("/send-register-otp", async (req, res) => {
  try {
    const { email, name } = req.body || {};
    if (!email) {
      return res.status(400).json({ success: false, message: "ইমেইল ঠিকানা আবশ্যক।" });
    }
    const emailCheck = await verifyEmailWithMx(email);
    if (!emailCheck.isValid) {
      return res.status(400).json({
        success: false,
        message: emailCheck.message || "অনুগ্রহ করে একটি সঠিক ও বৈধ ইমেইল ঠিকানা দিন।",
      });
    }

    const normalizedEmail = emailCheck.normalized;
    const usersCollection = getUsersCollection();
    const existing = await usersCollection.findOne({ email: normalizedEmail });
    if (existing) {
      return res.status(409).json({
        success: false,
        message: "এই ইমেইল দিয়ে ইতিমধ্যে একটি অ্যাকাউন্ট তৈরি করা আছে। অনুগ্রহ করে লগইন করুন।",
      });
    }

    await initEmailOtpsTTLIndex();
    const otpsCol = getEmailOtpsCollection();
    const otp = generateSixDigitOtp();
    const otpHash = hashOtpCode(normalizedEmail, otp, "register");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 10 * 60 * 1000);

    await otpsCol.updateOne(
      { email: normalizedEmail, purpose: "register" },
      {
        $set: { email: normalizedEmail, purpose: "register", otpHash, expiresAt, lastSentAt: now, updatedAt: now },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true }
    );

    const mailRes = await sendRegisterOtpEmail({ toEmail: normalizedEmail, otp, userName: name || "" });
    return res.json({
      success: true,
      message: "আপনার ইমেইলে ৬ ডিজিটের ভেরিফিকেশন কোড পাঠানো হয়েছে।",
      messageId: mailRes?.messageId || null,
    });
  } catch (error) {
    console.error("POST /send-register-otp error:", error);
    const status = error?.code === "SMTP_NOT_CONFIGURED" ? 503 : 500;
    return res.status(status).json({
      success: false,
      message:
        error?.code === "SMTP_NOT_CONFIGURED"
          ? error.message
          : "ইমেইলে ওটিপি পাঠানো সম্ভব হয়নি। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।",
    });
  }
});

// Forgot password — sends 6-digit reset OTP
router.post("/forgot-password", async (req, res) => {
  try {
    const { email } = req.body || {};
    if (!email) {
      return res.status(400).json({ success: false, message: "ইমেইল ঠিকানা প্রদান করুন।" });
    }
    const normalizedEmail = String(email).toLowerCase().trim();
    const usersCollection = getUsersCollection();
    const user = await usersCollection.findOne({ email: normalizedEmail });

    if (!user) {
      return res.status(404).json({
        success: false,
        message: "এই ইমেইল ঠিকানায় কোনো অ্যাকাউন্ট পাওয়া যায়নি।",
      });
    }

    await initEmailOtpsTTLIndex();
    const otpsCol = getEmailOtpsCollection();
    const otp = generateSixDigitOtp();
    const otpHash = hashOtpCode(normalizedEmail, otp, "password_reset");
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 15 * 60 * 1000);

    await otpsCol.updateOne(
      { email: normalizedEmail, purpose: "password_reset" },
      {
        $set: { email: normalizedEmail, purpose: "password_reset", otpHash, expiresAt, lastSentAt: now, updatedAt: now },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true }
    );

    const mailRes = await sendPasswordResetEmail({
      toEmail: normalizedEmail,
      otp,
      userName: user.name || "",
    });

    return res.json({
      success: true,
      message: "আপনার ইমেইলে ৬ ডিজিটের পাসওয়ার্ড রিসেট কোড পাঠানো হয়েছে।",
      messageId: mailRes?.messageId || null,
    });
  } catch (error) {
    console.error("POST /forgot-password error:", error);
    const status = error?.code === "SMTP_NOT_CONFIGURED" ? 503 : 500;
    return res.status(status).json({
      success: false,
      message:
        error?.code === "SMTP_NOT_CONFIGURED"
          ? error.message
          : "ইমেইলে রিসেট কোড পাঠানো সম্ভব হয়নি। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।",
    });
  }
});

// Reset password using 6-digit OTP
router.post("/reset-password-otp", async (req, res) => {
  try {
    const { email, otp, newPassword } = req.body || {};
    if (!email || !otp || !newPassword) {
      return res.status(400).json({ success: false, message: "ইমেইল, ওটিপি কোড এবং নতুন পাসওয়ার্ড আবশ্যক।" });
    }
    if (String(newPassword).length < 6) {
      return res.status(400).json({ success: false, message: "নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষরের হতে হবে।" });
    }

    const normalizedEmail = String(email).toLowerCase().trim();
    const otpsCol = getEmailOtpsCollection();
    const record = await otpsCol.findOne({ email: normalizedEmail, purpose: "password_reset" });
    if (!record || (record.expiresAt && new Date(record.expiresAt) < new Date())) {
      return res.status(400).json({
        success: false,
        message: "ওটিপি কোডের মেয়াদ শেষ হয়ে গেছে। পুনরায় কোড পাঠান।",
      });
    }

    if (!verifyOtpHash(normalizedEmail, String(otp).trim(), "password_reset", record.otpHash)) {
      return res.status(400).json({ success: false, message: "ভুল ওটিপি কোড।" });
    }

    const usersCollection = getUsersCollection();
    await usersCollection.updateOne(
      { email: normalizedEmail },
      { $set: { password: hashPassword(String(newPassword)), updatedAt: new Date() } }
    );
    await otpsCol.deleteOne({ _id: record._id });

    return res.json({
      success: true,
      message: "পাসওয়ার্ড সফলভাবে রিসেট হয়েছে। এখন নতুন পাসওয়ার্ড দিয়ে লগইন করুন।",
    });
  } catch (error) {
    console.error("POST /reset-password-otp error:", error);
    return res.status(500).json({ success: false, message: "পাসওয়ার্ড রিসেট করতে সমস্যা হয়েছে।" });
  }
});

// Request email change OTP
router.post("/request-email-change", async (req, res) => {
  try {
    const { currentEmail, newEmail, userId } = req.body || {};
    if (!currentEmail || !newEmail) {
      return res.status(400).json({ success: false, message: "বর্তমান এবং নতুন ইমেইল আবশ্যক।" });
    }

    const emailCheck = await verifyEmailWithMx(newEmail);
    if (!emailCheck.isValid) {
      return res.status(400).json({ success: false, message: emailCheck.message || "নতুন ইমেইলটি সঠিক নয়।" });
    }

    const normalizedCurrent = String(currentEmail).toLowerCase().trim();
    const normalizedNew = emailCheck.normalized;

    const usersCol = getUsersCollection();
    const user = await usersCol.findOne({ email: normalizedCurrent });
    if (!user) {
      return res.status(404).json({ success: false, message: "ব্যবহারকারী পাওয়া যায়নি।" });
    }

    const existsNew = await usersCol.findOne({ email: normalizedNew });
    if (existsNew) {
      return res.status(409).json({ success: false, message: "এই নতুন ইমেইলটি ইতোমধ্যেই ব্যবহৃত হচ্ছে।" });
    }

    const otp = generateSixDigitOtp();
    const verificationsCol = getEmailVerificationsCollection();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 15 * 60 * 1000);

    await verificationsCol.updateOne(
      { userId: String(user._id) },
      {
        $set: {
          userId: String(userId || user._id),
          currentEmail: normalizedCurrent,
          newEmail: normalizedNew,
          otp,
          expiresAt,
          updatedAt: now,
        },
        $setOnInsert: { createdAt: now },
      },
      { upsert: true }
    );

    const mailRes = await sendOtpEmail({ toEmail: normalizedNew, otp, userName: user.name || "" });
    return res.json({
      success: true,
      message: "নতুন ইমেইল ঠিকানায় ৬ ডিজিটের ভেরিফিকেশন কোড পাঠানো হয়েছে।",
      messageId: mailRes?.messageId || null,
    });
  } catch (error) {
    console.error("POST /request-email-change error:", error);
    const status = error?.code === "SMTP_NOT_CONFIGURED" ? 503 : 500;
    return res.status(status).json({
      success: false,
      message:
        error?.code === "SMTP_NOT_CONFIGURED"
          ? error.message
          : "নতুন ইমেইলে ভেরিফিকেশন কোড পাঠানো সম্ভব হয়নি। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।",
    });
  }
});

// Verify email change OTP
router.post("/verify-email-change", async (req, res) => {
  try {
    const { currentEmail, newEmail, otp } = req.body || {};
    if (!currentEmail || !newEmail || !otp) {
      return res.status(400).json({ success: false, message: "সকল তথ্য আবশ্যক।" });
    }

    const normalizedCurrent = String(currentEmail).toLowerCase().trim();
    const normalizedNew = String(newEmail).toLowerCase().trim();

    const verificationsCol = getEmailVerificationsCollection();
    const record = await verificationsCol.findOne({
      currentEmail: normalizedCurrent,
      newEmail: normalizedNew,
      otp: String(otp).trim(),
    });

    if (!record || (record.expiresAt && new Date(record.expiresAt) < new Date())) {
      return res.status(400).json({ success: false, message: "ভুল অথবা মেয়াদোত্তীর্ণ ওটিপি কোড।" });
    }

    const usersCol = getUsersCollection();
    await usersCol.updateOne(
      { email: normalizedCurrent },
      { $set: { email: normalizedNew, emailVerified: true, updatedAt: new Date() } }
    );
    await verificationsCol.deleteOne({ _id: record._id });

    return res.json({
      success: true,
      message: "ইমেইল ঠিকানা সফলভাবে পরিবর্তিত হয়েছে!",
      newEmail: normalizedNew,
    });
  } catch (error) {
    console.error("POST /verify-email-change error:", error);
    return res.status(500).json({ success: false, message: "ইমেইল পরিবর্তন করতে সমস্যা হয়েছে।" });
  }
});

// OAuth / Better Auth session user sync into MongoDB `users`
router.post("/sync-session", async (req, res) => {
  try {
    const { email, name, image, provider } = req.body || {};
    if (!email) {
      return res.status(400).json({ success: false, message: "ইমেইল আবশ্যক।" });
    }
    const normalizedEmail = String(email).toLowerCase().trim();
    const usersCol = getUsersCollection();
    let user = await usersCol.findOne({ email: normalizedEmail });

    if (!user) {
      const newUser = {
        name: String(name || normalizedEmail.split("@")[0]).trim(),
        email: normalizedEmail,
        role: "student",
        status: "active",
        image: image || null,
        emailVerified: true,
        authProvider: provider || "google",
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      const insertRes = await usersCol.insertOne(newUser);
      user = { ...newUser, _id: insertRes.insertedId };
    } else {
      const patch = { emailVerified: true, updatedAt: new Date() };
      if (image && !user.image) patch.image = image;
      await usersCol.updateOne({ _id: user._id }, { $set: patch });
      user = { ...user, ...patch };
    }

    return res.json({
      success: true,
      user: {
        id: String(user._id),
        _id: String(user._id),
        name: user.name,
        email: user.email,
        role: user.role || "student",
        status: user.status || "active",
        studentId: user.studentId || null,
        teacherId: user.teacherId || null,
        image: user.image || null,
      },
    });
  } catch (error) {
    console.error("POST /sync-session error:", error);
    return res.status(500).json({ success: false, message: "সেশন সিঙ্ক করতে সমস্যা হয়েছে।" });
  }
});

// Verify email MX check
router.post("/verify-email", async (req, res) => {
  try {
    const { email } = req.body || {};
    const check = await verifyEmailWithMx(email || "");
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
    console.error("POST /verify-email error:", error);
    return res.status(500).json({ success: false, isValid: false, valid: false, message: "ইমেইল যাচাই করতে ত্রুটি হয়েছে।" });
  }
});

module.exports = router;
