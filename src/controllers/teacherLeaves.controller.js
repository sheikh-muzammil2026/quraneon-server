const { ObjectId } = require("mongodb");
const { getTeacherLeavesCollection } = require("../config/db");
const { getActiveLeavePolicy } = require("./leavePolicy.controller");

const toBengaliDigits = (value) => {
  const digits = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
  return String(value ?? "").replace(/\d/g, (d) => digits[Number(d)]);
};

/**
 * Get teacher leaves with role-based and status filters
 */
exports.getLeaves = async (req, res) => {
  try {
    const userRole = req.headers["x-user-role"] || req.user?.role;
    const userEmail = req.headers["x-user-email"] || req.user?.email;
    const userId = req.headers["x-user-id"] || req.user?.id;

    const { status, teacherEmail, teacherId } = req.query;
    const query = {};

    if (userRole === "teacher") {
      query.$or = [
        { teacherEmail: (userEmail || "").toLowerCase() },
        { teacherId: userId || "" },
      ];
    } else if (teacherEmail) {
      query.teacherEmail = teacherEmail.toLowerCase().trim();
    } else if (teacherId) {
      query.teacherId = teacherId.trim();
    }

    if (status && status !== "all") {
      query.status = status;
    }

    const collection = getTeacherLeavesCollection();
    const leaves = await collection.find(query).sort({ createdAt: -1 }).toArray();

    let totalPending = 0;
    let totalApproved = 0;
    let totalRejected = 0;
    let totalEmergency = 0;

    leaves.forEach((l) => {
      if (l.status === "pending") totalPending += 1;
      else if (l.status === "approved") totalApproved += 1;
      else if (l.status === "rejected") totalRejected += 1;
      if (l.isEmergency) totalEmergency += 1;
    });

    res.json({
      success: true,
      count: leaves.length,
      leaves,
      stats: {
        total: leaves.length,
        pending: totalPending,
        approved: totalApproved,
        rejected: totalRejected,
        emergency: totalEmergency,
      },
    });
  } catch (error) {
    console.error("Express getLeaves error:", error);
    res.status(500).json({
      success: false,
      message: "ছুটির আবেদন তালিকা লোড করতে সমস্যা হয়েছে।",
      error: error.message,
    });
  }
};

/**
 * Submit teacher leave application with 7-day advance notice rule
 */
exports.submitLeave = async (req, res) => {
  try {
    const {
      leaveType = "personal",
      startDate,
      endDate,
      isEmergency = false,
      emergencyReason = "",
      reason = "",
      substituteTeacher = "",
      teacherId,
      teacherName,
      teacherEmail,
    } = req.body;

    const callerEmail = req.headers["x-user-email"] || req.user?.email || "";
    const callerName = req.headers["x-user-name"] || req.user?.name || "সম্মানিত শিক্ষক";
    const callerId = req.headers["x-user-id"] || req.user?.id || "0203";

    const resolvedEmail = String(teacherEmail || callerEmail).trim().toLowerCase();
    const resolvedName = String(teacherName || callerName).trim();
    const resolvedId = String(teacherId || callerId).trim();

    if (!resolvedEmail) {
      return res.status(400).json({ success: false, message: "শিক্ষকের ইমেইল আবশ্যক।" });
    }

    if (!startDate || !endDate) {
      return res.status(400).json({ success: false, message: "ছুটি শুরুর তারিখ এবং সমাপ্তির তারিখ নির্বাচন করুন।" });
    }

    const start = new Date(startDate);
    const end = new Date(endDate);

    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
      return res.status(400).json({ success: false, message: "প্রদত্ত তারিখ সঠিক নয়।" });
    }

    if (end < start) {
      return res.status(400).json({ success: false, message: "ছুটি সমাপ্তির তারিখ শুরুর তারিখের পূর্ববর্তী হতে পারে না।" });
    }

    // Dynamic advance notice & emergency policy check from DB
    const leavePolicy = await getActiveLeavePolicy();
    const advanceNoticeDays = Number(leavePolicy?.limits?.advanceNoticeDays ?? 7);
    const allowEmergencyLeave = leavePolicy?.limits?.allowEmergencyLeave !== false;

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const startCompare = new Date(startDate);
    startCompare.setHours(0, 0, 0, 0);

    const diffDays = Math.round((startCompare.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

    if (isEmergency && !allowEmergencyLeave) {
      return res.status(400).json({
        success: false,
        message: "বর্তমান প্রাতিষ্ঠানিক নীতিমালা অনুযায়ী জরুরি ছুটির আবেদন সাময়িকভাবে বন্ধ রয়েছে। অনুগ্রহ করে প্রশাসনের সাথে যোগাযোগ করুন।",
      });
    }

    if (!isEmergency && advanceNoticeDays > 0 && diffDays < advanceNoticeDays) {
      const noticeDaysBn = toBengaliDigits(advanceNoticeDays);
      return res.status(400).json({
        success: false,
        message: allowEmergencyLeave
          ? `সাধারণ ছুটির জন্য কমপক্ষে ${noticeDaysBn} দিন পূর্বে আবেদন করা আবশ্যক। জরুরি পরিস্থিতিতে 'জরুরি ছুটি' অপশনটি নির্বাচন করে সঠিক কারণ উল্লেখ করুন।`
          : `সাধারণ ছুটির জন্য কমপক্ষে ${noticeDaysBn} দিন পূর্বে আবেদন করা আবশ্যক।`,
      });
    }

    if (isEmergency && !emergencyReason.trim() && !reason.trim()) {
      return res.status(400).json({
        success: false,
        message: "জরুরি ছুটির ক্ষেত্রে উপযুক্ত কারণ ও ব্যাখ্যা উল্লেখ করা আবশ্যক।",
      });
    }

    if (!reason.trim()) {
      return res.status(400).json({ success: false, message: "ছুটির সুনির্দিষ্ট কারণ উল্লেখ করুন।" });
    }

    const daysCount = Math.max(
      1,
      Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1
    );

    const collection = getTeacherLeavesCollection();
    const leaveDoc = {
      teacherId: resolvedId,
      teacherName: resolvedName,
      teacherEmail: resolvedEmail,
      leaveType,
      startDate,
      endDate,
      daysCount,
      totalDays: daysCount,
      appliedDaysInAdvance: diffDays,
      requiredNoticeDays: advanceNoticeDays,
      isEmergency: Boolean(isEmergency),
      emergencyReason: isEmergency ? String(emergencyReason || reason).trim() : "",
      reason: String(reason).trim(),
      substituteTeacher: String(substituteTeacher || "").trim(),
      status: "pending",
      adminRemarks: "",
      reviewedBy: null,
      reviewedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const result = await collection.insertOne(leaveDoc);
    res.json({
      success: true,
      message: "ছুটির আবেদন সফলভাবে জমা হয়েছে।",
      leave: { ...leaveDoc, _id: result.insertedId },
    });
  } catch (error) {
    console.error("Express submitLeave error:", error);
    res.status(500).json({
      success: false,
      message: "ছুটির আবেদন জমা দিতে সমস্যা হয়েছে।",
      error: error.message,
    });
  }
};

/**
 * Review leave (Approve/Reject) by Admin
 */
exports.reviewLeave = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, adminRemarks = "" } = req.body;

    const callerRole = req.headers["x-user-role"] || req.user?.role;
    const callerName = req.headers["x-user-name"] || req.user?.name || "Admin";

    if (callerRole && callerRole !== "admin" && callerRole !== "super_admin") {
      return res.status(403).json({
        success: false,
        message: "অননুমোদিত অনুরোধ। শুধুমাত্র অ্যাডমিন সিদ্ধান্ত দিতে পারেন।",
      });
    }

    let filter = {};
    try {
      filter = { _id: new ObjectId(id) };
    } catch {
      filter = { _id: id };
    }

    const collection = getTeacherLeavesCollection();
    const existing = await collection.findOne(filter);
    if (!existing) {
      return res.status(404).json({ success: false, message: "ছুটির আবেদনটি পাওয়া যায়নি।" });
    }

    const updateFields = {
      status,
      adminRemarks: String(adminRemarks).trim(),
      reviewedBy: callerName,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    };

    await collection.updateOne(filter, { $set: updateFields });

    res.json({
      success: true,
      message: status === "approved" ? "ছুটির আবেদনটি অনুমোদিত হয়েছে।" : "ছুটির আবেদনটি প্রত্যাখ্যান করা হয়েছে।",
      leave: { ...existing, ...updateFields },
    });
  } catch (error) {
    console.error("Express reviewLeave error:", error);
    res.status(500).json({
      success: false,
      message: "ছুটির আবেদন আপডেট করতে ব্যর্থ হয়েছে।",
      error: error.message,
    });
  }
};
