const { ObjectId } = require("mongodb");
const {
  getTeacherApplicationsCollection,
  getUsersCollection,
  getEmailOtpsCollection,
  initEmailOtpsTTLIndex,
  getDB,
} = require("../config/db");
const { recordAuditLog } = require("../services/auditLog.service");
const { hashPassword } = require("../utils/auth");
const { verifyEmailWithMx } = require("../utils/emailVerify");
const { generateSixDigitOtp, hashOtpCode, verifyOtpHash } = require("../utils/otp");
const {
  sendTeacherApplicationOtpEmail,
  sendTeacherWelcomeEmail,
} = require("../utils/mailer");
const {
  getCloudinaryConfig,
  uploadToCloudinary,
  destroyFromCloudinary,
} = require("../utils/cloudinary");
const { invalidateAuthUserCache } = require("../middleware/auth.middleware");

const TEACHER_APP_OTP_PURPOSE = "teacher_application";

const MAX_CV_BYTES = 5 * 1024 * 1024; // 5MB
const MAX_CV_DATA_URI_LENGTH = 7.5 * 1024 * 1024; // ~5MB binary in base64

const ALLOWED_CV_MIME_PREFIXES = [
  "data:application/pdf;base64,",
  "data:application/msword;base64,",
  "data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,",
  "data:application/octet-stream;base64,",
];

function sanitizeCvBaseName(name) {
  const extMatch = String(name || "").match(/\.(pdf|docx?)$/i);
  const ext = extMatch ? extMatch[0].toLowerCase() : ".pdf";
  const base = String(name || "teacher-cv")
    .replace(/\.(pdf|docx?)$/i, "")
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 48);
  return `${base || "teacher_cv"}_${Date.now()}${ext}`;
}

// 0. Upload Teacher CV (PDF / DOC / DOCX) to Cloudinary raw storage (Public)
async function uploadTeacherCv(req, res) {
  try {
    const { fileData, fileName, fileSize, folder } = req.body || {};

    if (!fileData || typeof fileData !== "string") {
      return res.status(400).json({
        success: false,
        message: "অনুগ্রহ করে একটি সিভি (.pdf, .doc, .docx) ফাইল নির্বাচন করুন।",
      });
    }

    const hasAllowedMime = ALLOWED_CV_MIME_PREFIXES.some((prefix) => fileData.startsWith(prefix));
    const hasAllowedExt = /\.(pdf|docx?)$/i.test(String(fileName || ""));

    if (!hasAllowedMime && !hasAllowedExt) {
      return res.status(400).json({
        success: false,
        message: "শুধুমাত্র পিডিএফ (.pdf) অথবা ওয়ার্ড (.doc, .docx) ফাইল আপলোড করা যাবে।",
      });
    }

    if (
      fileData.length > MAX_CV_DATA_URI_LENGTH ||
      (typeof fileSize === "number" && fileSize > MAX_CV_BYTES)
    ) {
      return res.status(400).json({
        success: false,
        message: "সিভি ফাইলের আকার সর্বোচ্চ ৫ মেগাবাইটের মধ্যে হতে হবে।",
      });
    }

    if (!getCloudinaryConfig().isConfigured) {
      return res.status(503).json({
        success: false,
        message: "Cloudinary কনফিগারেশন পাওয়া যায়নি। সার্ভারের .env ফাইল পরীক্ষা করুন।",
      });
    }

    const cleanPublicId = sanitizeCvBaseName(fileName);
    const uploaded = await uploadToCloudinary({
      file: fileData,
      folder: folder || "imadrasah/teacher-cvs",
      resourceType: "raw",
      publicId: cleanPublicId,
    });

    return res.status(200).json({
      success: true,
      url: uploaded.url,
      publicId: uploaded.publicId,
      fileName: fileName || cleanPublicId,
      fileSize: uploaded.bytes || fileSize || null,
    });
  } catch (error) {
    console.error("Teacher CV upload error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "সিভি ফাইল আপলোড করতে সমস্যা হয়েছে।",
    });
  }
}

// Upload Teacher Profile Photo to Cloudinary (Public)
async function uploadTeacherPhoto(req, res) {
  try {
    const { fileData, fileName, fileSize, folder } = req.body || {};

    if (!fileData || typeof fileData !== "string") {
      return res.status(400).json({
        success: false,
        message: "অনুগ্রহ করে একটি ছবি (.jpg, .jpeg, .png, .webp) নির্বাচন করুন।",
      });
    }

    if (!getCloudinaryConfig().isConfigured) {
      return res.status(503).json({
        success: false,
        message: "Cloudinary কনফিগারেশন পাওয়া যায়নি। সার্ভারের .env ফাইল পরীক্ষা করুন।",
      });
    }

    const cleanPublicId = `photo_${Date.now()}`;
    const uploaded = await uploadToCloudinary({
      file: fileData,
      folder: folder || "imadrasah/teacher-photos",
      resourceType: "image",
      publicId: cleanPublicId,
    });

    return res.status(200).json({
      success: true,
      url: uploaded.url,
      publicId: uploaded.publicId,
      fileName: fileName || cleanPublicId,
      fileSize: uploaded.bytes || fileSize || null,
    });
  } catch (error) {
    console.error("Teacher photo upload error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "প্রোফাইল ছবি আপলোড করতে সমস্যা হয়েছে।",
    });
  }
}

// Upload Teacher Certificate / Ijazah Document (Public)
async function uploadTeacherCertificate(req, res) {
  try {
    const { fileData, fileName, fileSize, folder } = req.body || {};

    if (!fileData || typeof fileData !== "string") {
      return res.status(400).json({
        success: false,
        message: "অনুগ্রহ করে একটি সনদপত্র বা ইজাযত ফাইল (.pdf, .jpg, .png) নির্বাচন করুন।",
      });
    }

    if (!getCloudinaryConfig().isConfigured) {
      return res.status(503).json({
        success: false,
        message: "Cloudinary কনফিগারেশন পাওয়া যায়নি। সার্ভারের .env ফাইল পরীক্ষা করুন।",
      });
    }

    const isPdf =
      fileData.startsWith("data:application/pdf;base64,") ||
      String(fileName).toLowerCase().endsWith(".pdf");

    const cleanPublicId = `cert_${Date.now()}${isPdf ? ".pdf" : ""}`;
    const uploaded = await uploadToCloudinary({
      file: fileData,
      folder: folder || "imadrasah/teacher-certificates",
      resourceType: isPdf ? "raw" : "image",
      accessMode: isPdf ? "public" : undefined,
      publicId: cleanPublicId,
    });

    return res.status(200).json({
      success: true,
      url: uploaded.url,
      publicId: uploaded.publicId,
      fileName: fileName || cleanPublicId,
      fileSize: uploaded.bytes || fileSize || null,
      resourceType: isPdf ? "raw" : "image",
    });
  } catch (error) {
    console.error("Teacher certificate upload error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "সনদপত্র আপলোড করতে সমস্যা হয়েছে।",
    });
  }
}

/**
 * Generate sequential unique Teacher ID starting from "0203"
 * "02" = Teacher prefix code.
 * Sequence starts at 03 ("0203"), then 04 ("0204"), 05 ("0205")...
 */
async function generateNextTeacherId() {
  const usersCollection = getUsersCollection();
  const applicationsCollection = getTeacherApplicationsCollection();

  const [usersWithTid, appsWithTid] = await Promise.all([
    usersCollection
      .find({ teacherId: { $exists: true, $ne: null } }, { projection: { teacherId: 1 } })
      .toArray()
      .catch(() => []),
    applicationsCollection
      .find({ teacherId: { $exists: true, $ne: null } }, { projection: { teacherId: 1 } })
      .toArray()
      .catch(() => []),
  ]);

  let maxSequence = 2; // Default baseline before 03 is 2

  const allTeacherIds = [...usersWithTid, ...appsWithTid].map((doc) =>
    String(doc.teacherId || "").trim()
  );

  for (const tid of allTeacherIds) {
    if (tid.startsWith("02")) {
      const suffix = tid.slice(2);
      const parsedNum = parseInt(suffix, 10);
      if (!isNaN(parsedNum) && parsedNum > maxSequence) {
        maxSequence = parsedNum;
      }
    }
  }

  const nextSeq = maxSequence + 1;
  const formattedSuffix = nextSeq < 10 ? `0${nextSeq}` : `${nextSeq}`;
  return `02${formattedSuffix}`;
}

// 0b. Send 6-digit Email OTP for Teacher Application verification (Public)
async function sendTeacherApplicationOtp(req, res) {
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

    const [existingPendingApp, existingTeacherUser] = await Promise.all([
      getTeacherApplicationsCollection().findOne({
        email: normalizedEmail,
        status: "pending",
      }),
      getUsersCollection().findOne({
        email: normalizedEmail,
        role: "teacher",
        status: { $nin: ["pending", "inactive"] },
      }),
    ]);

    if (existingTeacherUser) {
      return res.status(409).json({
        success: false,
        message: "এই ইমেইল দিয়ে ইতোমধ্যে একজন শিক্ষক নিবন্ধিত রয়েছেন। অনুগ্রহ করে লগইন করুন।",
      });
    }

    if (existingPendingApp) {
      return res.status(409).json({
        success: false,
        message: "এই ইমেইল দিয়ে আপনার একটি শিক্ষক আবেদন ইতোমধ্যেই অ্যাডমিনের পর্যালোচনাধীন রয়েছে।",
      });
    }

    await initEmailOtpsTTLIndex();
    const otpsCol = getEmailOtpsCollection();
    const recent = await otpsCol.findOne({
      email: normalizedEmail,
      purpose: TEACHER_APP_OTP_PURPOSE,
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
    const otpHash = hashOtpCode(normalizedEmail, otp, TEACHER_APP_OTP_PURPOSE);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 10 * 60 * 1000);

    await otpsCol.updateOne(
      { email: normalizedEmail, purpose: TEACHER_APP_OTP_PURPOSE },
      {
        $set: {
          email: normalizedEmail,
          purpose: TEACHER_APP_OTP_PURPOSE,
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

    const mailRes = await sendTeacherApplicationOtpEmail({
      toEmail: normalizedEmail,
      otp,
      userName: name || "",
    });

    return res.json({
      success: true,
      message: "আপনার ইমেইলে ৬ ডিজিটের ভেরিফিকেশন কোড পাঠানো হয়েছে।",
      messageId: mailRes?.messageId || null,
    });
  } catch (error) {
    console.error("sendTeacherApplicationOtp error:", error);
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

// 1. Submit teacher application (Public — Requires verified Email OTP & Password)
async function submitApplication(req, res) {
  try {
    const applicationsCollection = getTeacherApplicationsCollection();
    const {
      name,
      fatherName,
      dateOfBirth,
      countryCode,
      phone,
      phoneNumber,
      email,
      password,
      otp,
      otpCode,
      nationality,
      countryOfResidence,
      countryOther,
      idType,
      idNumber,
      nidOrBrn,
      qualification,
      fieldOfStudy,
      institutionAttended,
      languages,
      department,
      experience,
      address,
      photoUrl,
      photoType,
      photoPublicId,
      cvUrl,
      cvType,
      cvPublicId,
      cvFileName,
      cvFileSize,
      certificatesUrl,
      certificatesType,
      certificatesPublicId,
      certificatesFileName,
      bioOrCvLink,
      hoursAvailable,
      devices,
      internetQuality,
      environment,
      techSkills,
      specialSkills,
      multiculturalComfort,
    } = req.body;

    const fullPhone = String(phone || (countryCode && phoneNumber ? `${countryCode} ${phoneNumber}` : phoneNumber) || "").trim();

    if (!name || !fullPhone || !email || !qualification || !department) {
      return res.status(400).json({
        success: false,
        message: "অনুগ্রহ করে সকল আবশ্যক তথ্য (নাম, ফোন, ইমেইল, শিক্ষাগত যোগ্যতা ও বিভাগ) পূরণ করুন।",
      });
    }

    const emailCheck = await verifyEmailWithMx(email);
    if (!emailCheck.isValid) {
      return res.status(400).json({
        success: false,
        message: emailCheck.message || "অনুগ্রহ করে একটি সঠিক ও বৈধ ইমেইল ঠিকানা দিন।",
      });
    }
    const normalizedEmail = emailCheck.normalized;

    const existingPending = await applicationsCollection.findOne({
      email: normalizedEmail,
      status: "pending",
    });
    if (existingPending) {
      return res.status(409).json({
        success: false,
        message: "এই ইমেইল দিয়ে আপনার একটি আবেদন ইতোমধ্যেই অ্যাডমিনের পর্যালোচনাধীন রয়েছে।",
      });
    }

    // Validate password for automatic teacher account creation upon Admin approval
    const usersCollection = getUsersCollection();
    const existingAccount = await usersCollection.findOne({ email: normalizedEmail });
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
    } else if (!existingAccount) {
      return res.status(400).json({
        success: false,
        message: "শিক্ষক অ্যাকাউন্ট তৈরির জন্য কমপক্ষে ৬ অক্ষরের পাসওয়ার্ড প্রদান করুন।",
      });
    }

    // Enforce 6-digit Email OTP verification before saving application
    const suppliedOtp = String(otp || otpCode || "").trim();
    if (!suppliedOtp || suppliedOtp.length !== 6) {
      return res.status(400).json({
        success: false,
        requiresOtp: true,
        message: "আবেদন জমা দেওয়ার আগে অনুগ্রহ করে ইমেইলে পাঠানো ৬ ডিজিটের ভেরিফিকেশন কোড দিন।",
      });
    }

    await initEmailOtpsTTLIndex();
    const otpsCol = getEmailOtpsCollection();
    const otpRecord = await otpsCol.findOne({
      email: normalizedEmail,
      purpose: TEACHER_APP_OTP_PURPOSE,
    });

    if (!otpRecord || (otpRecord.expiresAt && new Date(otpRecord.expiresAt) < new Date())) {
      return res.status(400).json({
        success: false,
        message: "ভেরিফিকেশন কোডের মেয়াদ শেষ হয়ে গেছে। অনুগ্রহ করে নতুন কোড পাঠান।",
      });
    }

    if (!verifyOtpHash(normalizedEmail, suppliedOtp, TEACHER_APP_OTP_PURPOSE, otpRecord.otpHash)) {
      await otpsCol.updateOne({ _id: otpRecord._id }, { $inc: { attempts: 1 } });
      return res.status(400).json({
        success: false,
        message: "ভুল ভেরিফিকেশন কোড। অনুগ্রহ করে সঠিক ৬ ডিজিটের কোড দিন।",
      });
    }

    await otpsCol.deleteOne({ _id: otpRecord._id });

    const resolvedCvUrl = String(cvUrl || bioOrCvLink || "").trim();
    const isUploadedCv = cvType === "pdf" || cvType === "upload" || cvType === "file";
    const resolvedCvType = isUploadedCv ? "upload" : resolvedCvUrl ? "drive" : "drive";

    const resolvedCountry =
      (countryOfResidence === "other" || countryOfResidence === "অন্যান্য")
        ? String(countryOther || "").trim() || "অন্যান্য"
        : String(countryOfResidence || "").trim();

    // Provision or update a pending teacher account in `users` so the applicant
    // exists in pending state and cannot access dashboards until approved.
    let linkedUserId = existingAccount ? String(existingAccount._id) : "";
    const nowTs = new Date();

    if (!existingAccount && passwordHash) {
      const pendingTeacherUser = {
        name: name.trim(),
        email: normalizedEmail,
        password: passwordHash,
        role: "teacher",
        status: "pending",
        department: department.trim(),
        designation: department.trim() ? `শিক্ষক (${department.trim()})` : "শিক্ষক",
        phone: fullPhone,
        qualification: qualification.trim(),
        country: resolvedCountry,
        image: photoUrl ? photoUrl.trim() : null,
        emailVerified: true,
        authProvider: "credentials",
        createdAt: nowTs,
        updatedAt: nowTs,
      };
      const insertedPending = await usersCollection.insertOne(pendingTeacherUser);
      linkedUserId = String(insertedPending.insertedId);
      invalidateAuthUserCache(normalizedEmail);
    } else if (
      existingAccount &&
      ["pending", "inactive"].includes(String(existingAccount.status || "").toLowerCase())
    ) {
      const pendingPatch = {
        name: name.trim() || existingAccount.name,
        status: "pending",
        department: department.trim(),
        phone: fullPhone || existingAccount.phone || "",
        qualification: qualification.trim(),
        country: resolvedCountry || existingAccount.country || "",
        image: photoUrl ? photoUrl.trim() : existingAccount.image || null,
        emailVerified: true,
        updatedAt: nowTs,
      };
      if (passwordHash) pendingPatch.password = passwordHash;
      await usersCollection.updateOne({ _id: existingAccount._id }, { $set: pendingPatch });
      linkedUserId = String(existingAccount._id);
      invalidateAuthUserCache(normalizedEmail);
      invalidateAuthUserCache(linkedUserId);
    }

    const applicationDoc = {
      userId: linkedUserId,
      name: name.trim(),
      fatherName: fatherName ? fatherName.trim() : "",
      dateOfBirth: dateOfBirth || "",
      countryCode: countryCode ? countryCode.trim() : null,
      phone: fullPhone,
      phoneNumber: phoneNumber ? phoneNumber.trim() : fullPhone,
      email: normalizedEmail,
      emailVerified: true,
      verifiedAt: new Date(),
      ...(passwordHash ? { passwordHash } : {}),
      nationality: nationality ? nationality.trim() : "",
      countryOfResidence: resolvedCountry,
      countryOther: countryOther ? countryOther.trim() : null,
      idType: idType || "nid",
      idNumber: idNumber ? idNumber.trim() : nidOrBrn ? nidOrBrn.trim() : "",
      nidOrBrn: nidOrBrn ? nidOrBrn.trim() : idNumber ? idNumber.trim() : "",
      qualification: qualification.trim(),
      fieldOfStudy: fieldOfStudy ? fieldOfStudy.trim() : "",
      institutionAttended: institutionAttended ? institutionAttended.trim() : "",
      languages: languages ? languages.trim() : "বাংলা, ইংরেজি",
      department: department.trim(),
      experience: experience ? experience.trim() : "নতুন",
      address: address ? address.trim() : "",
      photoUrl: photoUrl ? photoUrl.trim() : "",
      photoType: photoType || (photoUrl ? "url" : ""),
      photoPublicId: photoPublicId ? String(photoPublicId).trim() : null,
      cvType: resolvedCvType,
      cvUrl: resolvedCvUrl,
      cvPublicId: isUploadedCv && cvPublicId ? String(cvPublicId).trim() : null,
      cvFileName: isUploadedCv && cvFileName ? String(cvFileName).trim() : null,
      cvFileSize: isUploadedCv && cvFileSize ? Number(cvFileSize) : null,
      bioOrCvLink: resolvedCvUrl,
      certificatesUrl: certificatesUrl ? certificatesUrl.trim() : "",
      certificatesType: certificatesType || (certificatesUrl ? "url" : ""),
      certificatesPublicId: certificatesPublicId ? String(certificatesPublicId).trim() : null,
      certificatesFileName: certificatesFileName ? String(certificatesFileName).trim() : null,
      questionnaire: {
        hoursAvailable: hoursAvailable || "১–২ ঘণ্টা",
        devices: Array.isArray(devices) ? devices : [],
        internetQuality: internetQuality || "ভালো",
        environment: environment || "হ্যাঁ, নিরিবিলি পরিবেশ রয়েছে।",
        techSkills: Array.isArray(techSkills) ? techSkills : [],
        specialSkills: Array.isArray(specialSkills) ? specialSkills : [],
        multiculturalComfort: multiculturalComfort || "হ্যাঁ",
      },
      status: "pending",
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const result = await applicationsCollection.insertOne(applicationDoc);
    const safeApplication = { ...applicationDoc, _id: String(result.insertedId) };
    delete safeApplication.passwordHash;

    res.status(201).json({
      success: true,
      message:
        "আপনার শিক্ষক আবেদনটি সফলভাবে গৃহীত হয়েছে। অ্যাডমিন অনুমোদন করার পর আপনি আপনার ইমেইল ও পাসওয়ার্ড দিয়ে শিক্ষক প্যানেলে লগইন করতে পারবেন।",
      applicationId: result.insertedId,
      application: safeApplication,
    });
  } catch (error) {
    console.error("Error submitting teacher application:", error);
    res.status(500).json({
      success: false,
      message: "আবেদন জমা দিতে সমস্যা হয়েছে। দয়া করে পুনরায় চেষ্টা করুন।",
    });
  }
}

// 2. Get all applications (Admin)
async function getAllApplications(req, res) {
  try {
    const applicationsCollection = getTeacherApplicationsCollection();
    const { status, department, search } = req.query;

    const query = {};
    if (status) query.status = status;
    if (department) query.department = department;
    if (search) {
      query.$or = [
        { name: { $regex: search, $options: "i" } },
        { email: { $regex: search, $options: "i" } },
        { phone: { $regex: search, $options: "i" } },
        { teacherId: { $regex: search, $options: "i" } },
      ];
    }

    const applications = await applicationsCollection
      .find(query, { projection: { passwordHash: 0 } })
      .sort({ createdAt: -1 })
      .toArray();

    res.json({
      success: true,
      count: applications.length,
      applications,
    });
  } catch (error) {
    console.error("Error fetching teacher applications:", error);
    res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// 3. Get single application by ID
async function getApplicationById(req, res) {
  try {
    const applicationsCollection = getTeacherApplicationsCollection();
    const { id } = req.params;

    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    const application = await applicationsCollection.findOne(query, {
      projection: { passwordHash: 0 },
    });

    if (!application) {
      return res.status(404).json({ success: false, message: "Application not found" });
    }

    res.json({ success: true, application });
  } catch (error) {
    console.error("Error fetching application details:", error);
    res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// 4. Approve application: Generate Teacher ID (0203+) and grant role: "teacher"
async function approveApplication(req, res) {
  try {
    const applicationsCollection = getTeacherApplicationsCollection();
    const usersCollection = getUsersCollection();
    const { id } = req.params;

    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    // Must include passwordHash here so newly approved teacher accounts receive their submitted password
    const application = await applicationsCollection.findOne(query);

    if (!application) {
      return res.status(404).json({ success: false, message: "আবেদনটি খুঁজে পাওয়া যায়নি।" });
    }

    // If already approved and has teacherId, return existing
    let teacherId = application.teacherId;
    if (!teacherId || application.status !== "approved") {
      teacherId = await generateNextTeacherId();
    }

    const {
      teacherCategory = "",
      hourlyRate = 0,
      rateCurrency = "BDT",
    } = req.body || {};
    const cleanCategoryFinal = String(teacherCategory || application.department || "General").trim();
    const numericHourlyRate = Number(hourlyRate);
    const resolvedHourlyRate =
      Number.isFinite(numericHourlyRate) && numericHourlyRate >= 0 ? numericHourlyRate : 0;
    const resolvedRateCurrency = String(rateCurrency || "BDT").toUpperCase().trim() || "BDT";

    // 1. Update Application status and remove stored passwordHash once activated
    await applicationsCollection.updateOne(query, {
      $set: {
        status: "approved",
        teacherId,
        teacherCategory: cleanCategoryFinal,
        hourlyRate: resolvedHourlyRate,
        rateCurrency: resolvedRateCurrency,
        approvedAt: new Date(),
        updatedAt: new Date(),
      },
      $unset: { passwordHash: "" },
    });

    // 2. Link or auto-create active teacher user in MongoDB users collection with passwordHash
    const userEmail = application.email.toLowerCase().trim();
    const existingUser = await usersCollection.findOne({ email: userEmail });

    let resolvedTeacherUserId = existingUser ? String(existingUser._id) : "";

    if (existingUser) {
      const existingStatusLower = String(existingUser.status || "").toLowerCase();
      const updatePatch = {
        role:
          existingUser.role === "admin" || existingUser.role === "super_admin"
            ? existingUser.role
            : "teacher",
        status: existingUser.status === "suspended" ? "suspended" : "active",
        teacherId,
        department: application.department,
        teacherCategory: cleanCategoryFinal,
        hourlyRate: resolvedHourlyRate,
        rateCurrency: resolvedRateCurrency,
        phone: application.phone || existingUser.phone,
        qualification: application.qualification,
        country: application.countryOfResidence || existingUser.country || "",
        image: application.photoUrl || existingUser.image || null,
        emailVerified: true,
        updatedAt: new Date(),
      };
      if (
        application.passwordHash &&
        (!existingUser.password || existingStatusLower === "pending" || existingStatusLower === "inactive")
      ) {
        updatePatch.password = application.passwordHash;
      }

      await usersCollection.updateOne({ _id: existingUser._id }, { $set: updatePatch });
    } else {
      const insertedTeacher = await usersCollection.insertOne({
        name: application.name,
        email: userEmail,
        ...(application.passwordHash ? { password: application.passwordHash } : {}),
        role: "teacher",
        status: "active",
        teacherId,
        department: application.department,
        teacherCategory: cleanCategoryFinal,
        hourlyRate: resolvedHourlyRate,
        rateCurrency: resolvedRateCurrency,
        designation: application.department ? `শিক্ষক (${application.department})` : "শিক্ষক",
        phone: application.phone || "",
        qualification: application.qualification || "",
        country: application.countryOfResidence || "",
        image: application.photoUrl || null,
        emailVerified: true,
        authProvider: "credentials",
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      resolvedTeacherUserId = String(insertedTeacher.insertedId);
    }

    if (resolvedTeacherUserId && String(application.userId || "") !== resolvedTeacherUserId) {
      await applicationsCollection.updateOne(query, {
        $set: { userId: resolvedTeacherUserId },
      });
    }

    // Invalidate auth cache so newly activated teacher can log in immediately
    invalidateAuthUserCache(userEmail);
    if (resolvedTeacherUserId) invalidateAuthUserCache(resolvedTeacherUserId);

    // 2b. Non-blocking automated Welcome Email to the approved teacher
    setImmediate(() => {
      sendTeacherWelcomeEmail({
        toEmail: userEmail,
        teacherName: application.name || "Instructor",
        teacherId,
        department: application.department || "",
      }).catch((mailErr) => {
        console.warn("Non-blocking teacher welcome email failed:", mailErr?.message || mailErr);
      });
    });

    // 3. Record audit log
    await recordAuditLog({
      actor: req.user,
      action: "TEACHER_APPLICATION_APPROVED",
      target: {
        type: "teacher_application",
        id: application._id.toString(),
        name: `${application.name} (${application.department})`,
      },
      details: {
        teacherId,
        email: application.email,
        phone: application.phone,
      },
      ip: req.ip,
    });

    res.json({
      success: true,
      message: `শিক্ষক আবেদন সফলভাবে অনুমোদিত হয়েছে। আইডি: ${teacherId}`,
      teacherId,
      status: "approved",
    });
  } catch (error) {
    console.error("Error approving teacher application:", error);
    res.status(500).json({ success: false, message: "আবেদন অনুমোদন করতে ত্রুটি হয়েছে।" });
  }
}

// 5. Reject application
async function rejectApplication(req, res) {
  try {
    const applicationsCollection = getTeacherApplicationsCollection();
    const { id } = req.params;
    const { rejectionReason, feedback } = req.body || {};
    const reason = rejectionReason || feedback || "অভিজ্ঞতা বা যোগ্যতার শর্ত পূরণ না হওয়ায়";

    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    const application = await applicationsCollection.findOne(query, {
      projection: { passwordHash: 0 },
    });

    if (!application) {
      return res.status(404).json({ success: false, message: "আবেদনটি খুঁজে পাওয়া যায়নি।" });
    }

    await applicationsCollection.updateOne(query, {
      $set: {
        status: "rejected",
        rejectionReason: reason,
        rejectedAt: new Date(),
        updatedAt: new Date(),
      },
    });

    // Record audit log
    await recordAuditLog({
      actor: req.user,
      action: "TEACHER_APPLICATION_REJECTED",
      target: {
        type: "teacher_application",
        id: application._id.toString(),
        name: application.name,
      },
      details: {
        reason,
        email: application.email,
      },
      ip: req.ip,
    });

    res.json({
      success: true,
      message: "শিক্ষক নিয়োগ আবেদনটি কারণসহ বাতিল করা হয়েছে।",
      status: "rejected",
      rejectionReason: reason,
    });
  } catch (error) {
    console.error("Error rejecting application:", error);
    res.status(500).json({ success: false, message: "আবেদন বাতিল করতে সমস্যা হয়েছে।" });
  }
}

// 6. Delete application
async function deleteApplication(req, res) {
  try {
    const applicationsCollection = getTeacherApplicationsCollection();
    const { id } = req.params;

    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    const existing = await applicationsCollection.findOne(query);

    if (!existing) {
      return res.status(404).json({ success: false, message: "আবেদনটি খুঁজে পাওয়া যায়নি।" });
    }

    if (existing.cvPublicId) {
      try {
        await destroyFromCloudinary(existing.cvPublicId, "raw");
      } catch (err) {
        console.warn("CV Cloudinary cleanup warning:", err?.message || err);
      }
    }

    await applicationsCollection.deleteOne(query);

    res.json({
      success: true,
      message: "শিক্ষক আবেদন সফলভাবে মুছে ফেলা হয়েছে।",
    });
  } catch (error) {
    console.error("Error deleting application:", error);
    res.status(500).json({ success: false, message: "আবেদন মুছতে সমস্যা হয়েছে।" });
  }
}

module.exports = {
  uploadTeacherCv,
  uploadTeacherPhoto,
  uploadTeacherCertificate,
  sendTeacherApplicationOtp,
  submitApplication,
  getAllApplications,
  getApplicationById,
  approveApplication,
  rejectApplication,
  deleteApplication,
  generateNextTeacherId,
};
