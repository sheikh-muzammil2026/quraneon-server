const { ObjectId } = require("mongodb");
const {
  getUsersCollection,
  getCoursesCollection,
  getEnrolledCollection,
  getEbooksCollection,
  getCourseEnrollmentsCollection,
  getTeacherApplicationsCollection,
  getTeacherStudentAssignmentsCollection,
  getContactPermissionsCollection,
} = require("../config/db");
const { recordAuditLog, getAuditLogs } = require("../services/auditLog.service");
const { getCloudinaryConfig, uploadToCloudinary } = require("../utils/cloudinary");
const { validateEmailSyntax } = require("../utils/emailVerify");
const { invalidateAuthUserCache } = require("../middleware/auth.middleware");
const {
  ONLINE_THRESHOLD_MS,
  isUserOnline,
  getAttendanceMetricsForUser,
  getAttendanceMetricsBatch,
  getInstituteAttendanceSummary,
} = require("../utils/attendanceMetrics");

const ALLOWED_AVATAR_MIMES = [
  "data:image/jpeg;base64,",
  "data:image/jpg;base64,",
  "data:image/png;base64,",
  "data:image/webp;base64,",
];
const MAX_AVATAR_BYTES = 5 * 1024 * 1024; // 5MB
const MAX_AVATAR_DATA_URI_LENGTH = 7.5 * 1024 * 1024;

// Get overview stats for Admin Dashboard & Public stats
async function getDashboardStats(req, res) {
  try {
    const usersCollection = getUsersCollection();
    const coursesCollection = getCoursesCollection();
    const enrolledCollection = getEnrolledCollection();
    const ebooksCollection = getEbooksCollection();
    const courseEnrollmentsCollection = getCourseEnrollmentsCollection ? getCourseEnrollmentsCollection() : null;
    const teacherApplicationsCollection = getTeacherApplicationsCollection ? getTeacherApplicationsCollection() : null;

    const [
      totalStudents,
      totalTeachers,
      totalCourses,
      totalEnrolled,
      totalEbooks,
      totalAdmins,
      totalSuperAdmins,
      pendingEnrollments,
      pendingApps,
      onlineUsersCount,
      attendanceSummary,
    ] = await Promise.all([
      usersCollection.countDocuments({ role: "student", status: { $ne: "pending" } }).catch(() => 0),
      usersCollection.countDocuments({ role: "teacher", status: { $ne: "pending" } }).catch(() => 0),
      coursesCollection
        .countDocuments({
          $or: [
            { status: "approved", isPublished: true },
            { status: { $exists: false }, isPublished: { $ne: false } },
          ],
        })
        .catch(() => 0),
      (courseEnrollmentsCollection
        ? courseEnrollmentsCollection.countDocuments({ status: "approved" })
        : enrolledCollection.countDocuments()
      ).catch(() => 0),
      ebooksCollection.countDocuments().catch(() => 0),
      usersCollection.countDocuments({ role: "admin" }).catch(() => 0),
      usersCollection.countDocuments({ role: "super_admin" }).catch(() => 0),
      (courseEnrollmentsCollection
        ? courseEnrollmentsCollection.countDocuments({ status: "pending" })
        : Promise.resolve(0)
      ).catch(() => 0),
      (teacherApplicationsCollection
        ? teacherApplicationsCollection.countDocuments({ status: "pending" })
        : Promise.resolve(0)
      ).catch(() => 0),
      usersCollection
        .countDocuments({
          status: { $nin: ["inactive", "suspended", "pending"] },
          lastActiveAt: { $gte: new Date(Date.now() - ONLINE_THRESHOLD_MS) },
        })
        .catch(() => 0),
      getInstituteAttendanceSummary().catch(() => ({
        teacherApprovedLeaveDays: 0,
        teacherMissedClasses: 0,
        studentApprovedLeaveDays: 0,
        studentMissedClasses: 0,
        totalApprovedLeaveDays: 0,
        totalMissedClasses: 0,
      })),
    ]);

    res.json({
      success: true,
      stats: {
        registeredStudents: totalStudents || 0,
        runningCourses: totalCourses || 0,
        experiencedTeachers: totalTeachers || 0,
        certifiedStudents: 0,
        totalEnrolled: totalEnrolled || 0,
        totalEbooks: totalEbooks || 0,
        totalAdmins: totalAdmins || 0,
        totalSuperAdmins: totalSuperAdmins || 0,
        pendingEnrollments: pendingEnrollments || 0,
        pendingTeacherApplications: pendingApps || 0,
        onlineUsersCount: onlineUsersCount || 0,
        totalApprovedLeaveDays: attendanceSummary.totalApprovedLeaveDays || 0,
        totalMissedClasses: attendanceSummary.totalMissedClasses || 0,
        teacherApprovedLeaveDays: attendanceSummary.teacherApprovedLeaveDays || 0,
        teacherMissedClasses: attendanceSummary.teacherMissedClasses || 0,
        studentApprovedLeaveDays: attendanceSummary.studentApprovedLeaveDays || 0,
        studentMissedClasses: attendanceSummary.studentMissedClasses || 0,
      },
    });
  } catch (error) {
    console.error("Error fetching stats:", error);
    res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// Get public active faculty list (no auth required — safe public fields only)
async function getPublicFaculty(req, res) {
  try {
    const usersCollection = getUsersCollection();
    const teachers = await usersCollection
      .find(
        {
          role: "teacher",
          status: { $nin: ["inactive", "suspended", "pending"] },
        },
        {
          projection: {
            name: 1,
            image: 1,
            designation: 1,
            bio: 1,
            qualification: 1,
            teacherId: 1,
            country: 1,
          },
        }
      )
      .sort({ createdAt: 1 })
      .toArray();

    return res.json({
      success: true,
      faculty: teachers.map((t) => ({ ...t, _id: String(t._id), id: String(t._id) })),
    });
  } catch (error) {
    console.error("Error fetching public faculty:", error);
    return res.status(500).json({ success: false, faculty: [] });
  }
}

// Get all users (Admin)
async function getAllUsers(req, res) {
  try {
    const usersCollection = getUsersCollection();
    const { role, search, includeInactive } = req.query;
    const query = {};
    if (role && role !== "all") query.role = role;
    if ((role === "student" || role === "teacher") && includeInactive !== "true") {
      query.status = { $nin: ["inactive", "suspended", "pending"] };
    }
    if (search) {
      query.$or = [
        { name: { $regex: search, $options: "i" } },
        { email: { $regex: search, $options: "i" } },
        { studentId: { $regex: search, $options: "i" } },
      ];
    }
    const users = await usersCollection
      .find(query, { projection: { password: 0, passwordHash: 0 } })
      .toArray();

    const metricsMap = await getAttendanceMetricsBatch(users);
    const enrichedUsers = users.map((u) => {
      const uid = String(u._id);
      return {
        ...u,
        isOnline: isUserOnline(u.lastActiveAt),
        attendanceMetrics: metricsMap.get(uid) || {
          approvedLeaveDays: 0,
          approvedLeaveCount: 0,
          missedClasses: 0,
          presentClasses: 0,
          lateClasses: 0,
        },
      };
    });

    res.json(enrichedUsers);
  } catch (error) {
    console.error("Error fetching users:", error);
    res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// Get single full user profile merged with enrollments & teacher-student assignments
async function getUserById(req, res) {
  try {
    const { id } = req.params;
    if (!id) {
      return res.status(400).json({ success: false, message: "ব্যবহারকারী আইডি আবশ্যক।" });
    }

    const usersCollection = getUsersCollection();
    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    const user = await usersCollection.findOne(query, {
      projection: { password: 0, passwordHash: 0 },
    });

    if (!user) {
      return res.status(404).json({ success: false, message: "শিক্ষার্থীর তথ্য পাওয়া যায়নি।" });
    }

    const userIdStr = String(user._id);
    const userEmail = user.email ? String(user.email).toLowerCase().trim() : "";

    // Role-based access control: Admin/Super Admin (full), Self (own), Teacher (assigned/enrolled students only)
    const actorRole = String(req.user?.role || "").toLowerCase();
    const isAdminActor = actorRole === "admin" || actorRole === "super_admin";
    const isSelf = req.user?.id && String(req.user.id) === userIdStr;

    if (!isAdminActor && !isSelf) {
      if (actorRole !== "teacher" || String(user.role || "").toLowerCase() !== "student") {
        return res.status(403).json({
          success: false,
          message: "এই শিক্ষার্থীর বিস্তারিত তথ্য দেখার অনুমতি আপনার নেই।",
        });
      }

      const teacherIdStr = req.user?.id ? String(req.user.id) : "";
      const teacherEmail = req.user?.email ? String(req.user.email).toLowerCase().trim() : "";
      const teacherMatchOr = [];
      if (teacherIdStr) teacherMatchOr.push({ teacherId: teacherIdStr });
      if (teacherEmail) {
        teacherMatchOr.push({ teacherEmail });
        teacherMatchOr.push({
          teacherEmail: {
            $regex: `^${teacherEmail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
            $options: "i",
          },
        });
      }

      let hasAccess = false;
      if (teacherMatchOr.length > 0) {
        const assignCol = getTeacherStudentAssignmentsCollection();
        const assignedDoc = await assignCol
          .findOne({
            status: { $ne: "deleted" },
            studentIds: userIdStr,
            $or: teacherMatchOr,
          })
          .catch(() => null);
        if (assignedDoc) {
          hasAccess = true;
        }
      }

      // Also allow teacher access if the student has an approved active enrollment
      if (!hasAccess) {
        const enrollCol = getCourseEnrollmentsCollection();
        const studentEnrollOr = [{ userId: userIdStr }];
        if (ObjectId.isValid(userIdStr)) {
          studentEnrollOr.push({ userId: new ObjectId(userIdStr) });
        }
        if (userEmail) {
          studentEnrollOr.push({ userEmail });
        }
        const enrolledDoc = await enrollCol
          .findOne({ status: "approved", $or: studentEnrollOr })
          .catch(() => null);
        if (enrolledDoc) {
          hasAccess = true;
        }
      }

      if (!hasAccess) {
        return res.status(403).json({
          success: false,
          message: "এই শিক্ষার্থী আপনার নির্ধারিত তালিকায় নেই।",
        });
      }
    }

    const enrollmentsCollection = getCourseEnrollmentsCollection();
    const enrollOr = [{ userId: userIdStr }];
    if (ObjectId.isValid(userIdStr)) {
      enrollOr.push({ userId: new ObjectId(userIdStr) });
    }
    if (userEmail) {
      enrollOr.push({ userEmail });
      enrollOr.push({
        userEmail: {
          $regex: `^${userEmail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
          $options: "i",
        },
      });
    }

    const rawEnrollments = await enrollmentsCollection
      .find({ $or: enrollOr })
      .sort({ appliedAt: -1, createdAt: -1 })
      .toArray();

    const enrollments = rawEnrollments.map((doc) => ({ ...doc, _id: String(doc._id) }));

    let assignments = [];
    try {
      const assignCol = getTeacherStudentAssignmentsCollection();
      const rawAssign = await assignCol
        .find({ status: { $ne: "deleted" }, studentIds: userIdStr })
        .sort({ createdAt: -1 })
        .toArray();
      assignments = rawAssign.map((doc) => ({ ...doc, _id: String(doc._id) }));
    } catch {
      assignments = [];
    }

    const attendanceMetrics = await getAttendanceMetricsForUser(user);

    return res.json({
      success: true,
      user: {
        ...user,
        _id: userIdStr,
        isOnline: isUserOnline(user.lastActiveAt),
        attendanceMetrics,
      },
      enrollments,
      assignments,
      attendanceMetrics,
    });
  } catch (error) {
    console.error("GET /api/users/users/:id error:", error);
    return res.status(500).json({ success: false, message: "প্রোফাইল লোড করতে ত্রুটি হয়েছে।" });
  }
}

// Update user role (Admin / Super Admin)
async function updateUserRole(req, res) {
  try {
    const usersCollection = getUsersCollection();
    const { id } = req.params;
    const { role } = req.body;
    const validRoles = ["super_admin", "admin", "teacher", "student"];

    if (!validRoles.includes(role)) {
      return res.status(400).json({ success: false, message: "অকার্যকর রোল নির্দেশ করা হয়েছে।" });
    }

    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    const targetUser = await usersCollection.findOne(query);

    if (!targetUser) {
      return res.status(404).json({ success: false, message: "ব্যবহারকারী পাওয়া যায়নি।" });
    }

    // Role Escalation Protection: Only super_admin can assign or modify a super_admin
    const currentActorRole = req.user?.role || "admin";
    if ((role === "super_admin" || targetUser.role === "super_admin") && currentActorRole !== "super_admin") {
      return res.status(403).json({
        success: false,
        message: "কেবলমাত্র সুপার অ্যাডমিন এই রোলটি পরিবর্তন করতে পারেন।",
      });
    }

    const result = await usersCollection.updateOne(query, {
      $set: { role, updatedAt: new Date() },
    });
    invalidateAuthUserCache(id);
    if (targetUser?.email) invalidateAuthUserCache(targetUser.email);

    // Record audit log
    await recordAuditLog({
      actor: req.user,
      action: "USER_ROLE_UPDATED",
      target: {
        type: "user",
        id: targetUser._id.toString(),
        name: targetUser.name,
      },
      details: {
        previousRole: targetUser.role,
        newRole: role,
        userEmail: targetUser.email,
      },
      ip: req.ip,
    });

    res.json({ success: true, message: `রোল সফলভাবে ${role} এ আপডেট করা হয়েছে।`, result });
  } catch (error) {
    console.error("Error updating user role:", error);
    res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// Toggle user status between "active" and "suspended" (Admin / Super Admin)
async function toggleUserStatus(req, res) {
  try {
    const usersCollection = getUsersCollection();
    const { id } = req.params;
    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    const targetUser = await usersCollection.findOne(query);

    if (!targetUser) {
      return res.status(404).json({ success: false, message: "ব্যবহারকারী পাওয়া যায়নি।" });
    }

    // Cannot suspend yourself
    if (req.user?.id && targetUser._id.toString() === req.user.id.toString()) {
      return res.status(400).json({ success: false, message: "আপনি নিজের অ্যাকাউন্ট স্থগিত করতে পারবেন না।" });
    }

    // Non-superadmin cannot suspend a superadmin
    if (targetUser.role === "super_admin" && req.user?.role !== "super_admin") {
      return res.status(403).json({ success: false, message: "সুপার অ্যাডমিন অ্যাকাউন্ট স্থগিত করার অনুমতি নেই।" });
    }

    const currentStatus = String(targetUser.status || "active").toLowerCase();
    const requested = typeof req.body?.status === "string" ? req.body.status.toLowerCase().trim() : "";
    const newStatus = ["active", "inactive", "suspended"].includes(requested)
      ? requested
      : currentStatus === "active"
        ? targetUser.role === "student"
          ? "inactive"
          : "suspended"
        : "active";

    await usersCollection.updateOne(query, {
      $set: { status: newStatus, updatedAt: new Date() },
    });
    invalidateAuthUserCache(id);
    if (targetUser?.email) invalidateAuthUserCache(targetUser.email);

    // Record audit log
    await recordAuditLog({
      actor: req.user,
      action: "USER_STATUS_UPDATED",
      target: {
        type: "user",
        id: targetUser._id.toString(),
        name: targetUser.name,
      },
      details: {
        previousStatus: currentStatus,
        newStatus,
        userEmail: targetUser.email,
      },
      ip: req.ip,
    });

    const statusLabelBn =
      newStatus === "active" ? "সক্রিয়" : newStatus === "inactive" ? "নিষ্ক্রিয়" : "স্থগিত";

    res.json({
      success: true,
      message: `ব্যবহারকারী অ্যাকাউন্ট সফলভাবে ${statusLabelBn} করা হয়েছে।`,
      status: newStatus,
    });
  } catch (error) {
    console.error("Error toggling user status:", error);
    res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// Permanently delete a user from MongoDB users collection (Admin / Super Admin)
async function deleteUser(req, res) {
  try {
    const usersCollection = getUsersCollection();
    const { id } = req.params;

    if (!id) {
      return res.status(400).json({ success: false, message: "ব্যবহারকারী আইডি আবশ্যক।" });
    }

    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    const targetUser = await usersCollection.findOne(query);

    if (!targetUser) {
      return res.status(404).json({ success: false, message: "ব্যবহারকারী পাওয়া যায়নি।" });
    }

    // Self-deletion protection: Active Admin / Super Admin cannot delete their own account
    const actorId = req.user?.id ? String(req.user.id) : "";
    const actorEmail = (req.user?.email || "").toLowerCase().trim();
    const targetId = targetUser._id ? targetUser._id.toString() : String(targetUser.id || "");
    const targetEmail = (targetUser.email || "").toLowerCase().trim();

    if ((actorId && actorId === targetId) || (actorEmail && targetEmail && actorEmail === targetEmail)) {
      return res.status(400).json({
        success: false,
        message: "আপনি নিজের অ্যাকাউন্ট স্থায়ীভাবে মুছে ফেলতে পারবেন না।",
      });
    }

    // Role hierarchy protection
    const actorRole = (req.user?.role || "admin").toLowerCase();
    const targetRole = (targetUser.role || "student").toLowerCase();

    if (targetRole === "super_admin") {
      return res.status(403).json({
        success: false,
        message: "সুপার অ্যাডমিন অ্যাকাউন্ট মুছে ফেলার অনুমতি নেই।",
      });
    }

    if (targetRole === "admin" && actorRole !== "super_admin") {
      return res.status(403).json({
        success: false,
        message: "অ্যাডমিন অ্যাকাউন্ট মুছে ফেলতে কেবলমাত্র সুপার অ্যাডমিনের অনুমতি প্রয়োজন।",
      });
    }

    const result = await usersCollection.deleteOne({ _id: targetUser._id });
    if (result.deletedCount === 0) {
      return res.status(404).json({ success: false, message: "ব্যবহারকারী মুছে ফেলা সম্ভব হয়নি।" });
    }
    invalidateAuthUserCache(String(targetUser._id));
    if (targetUser.email) invalidateAuthUserCache(targetUser.email);

    const cleanup = {
      deletedApplications: 0,
      deletedAssignments: 0,
      deletedContactPermissions: 0,
    };

    const escapedEmail = targetEmail
      ? targetEmail.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      : "";

    // Clean up stale contact_permissions for the deleted user
    try {
      const permRes = await getContactPermissionsCollection().deleteMany({
        $or: [{ userAId: targetId }, { userBId: targetId }],
      });
      cleanup.deletedContactPermissions = permRes?.deletedCount || 0;
    } catch (err) {
      console.warn("Contact permissions cleanup warning:", err?.message || err);
    }

    // Teacher-specific permanent cleanup (applications + batch/1-to-1 assignments)
    if (targetRole === "teacher") {
      try {
        const appOr = [];
        if (targetEmail) {
          appOr.push({ email: targetEmail });
          appOr.push({ email: { $regex: `^${escapedEmail}$`, $options: "i" } });
        }
        if (targetUser.teacherId) {
          appOr.push({ teacherId: String(targetUser.teacherId).trim() });
        }
        if (appOr.length > 0) {
          const appRes = await getTeacherApplicationsCollection().deleteMany({ $or: appOr });
          cleanup.deletedApplications = appRes?.deletedCount || 0;
        }
      } catch (err) {
        console.warn("Teacher application cleanup warning:", err?.message || err);
      }

      try {
        const assignOr = [{ teacherId: targetId }];
        if (targetUser.teacherId) {
          assignOr.push({ teacherId: String(targetUser.teacherId).trim() });
        }
        if (targetEmail) {
          assignOr.push({ teacherEmail: targetEmail });
          assignOr.push({ teacherEmail: { $regex: `^${escapedEmail}$`, $options: "i" } });
        }
        const assignRes = await getTeacherStudentAssignmentsCollection().deleteMany({
          $or: assignOr,
        });
        cleanup.deletedAssignments = assignRes?.deletedCount || 0;
      } catch (err) {
        console.warn("Teacher assignment cleanup warning:", err?.message || err);
      }
    }

    await recordAuditLog({
      actor: req.user,
      action: targetRole === "teacher" ? "TEACHER_DELETED" : "USER_DELETED",
      target: {
        type: "user",
        id: targetId,
        name: targetUser.name || targetEmail,
      },
      details: {
        deletedEmail: targetUser.email,
        deletedRole: targetUser.role,
        teacherId: targetUser.teacherId || null,
        cleanup,
      },
      ip: req.ip,
    }).catch(() => {});

    return res.json({
      success: true,
      message:
        targetRole === "teacher"
          ? `শিক্ষক "${targetUser.name || targetUser.email}" এবং সংশ্লিষ্ট সকল ব্যাচ ও আবেদন তথ্য স্থায়ীভাবে মুছে ফেলা হয়েছে।`
          : `ব্যবহারকারী "${targetUser.name || targetUser.email}" এর অ্যাকাউন্ট স্থায়ীভাবে মুছে ফেলা হয়েছে।`,
      deletedUserId: targetId,
      cleanup,
    });
  } catch (error) {
    console.error("Error deleting user:", error);
    return res.status(500).json({
      success: false,
      message: "ব্যবহারকারী মুছে ফেলতে অভ্যন্তরীণ সার্ভার ত্রুটি হয়েছে।",
    });
  }
}

// Get Audit Logs (Super Admin only)
async function fetchAuditLogs(req, res) {
  try {
    const { limit, skip, action, actorEmail } = req.query;
    const data = await getAuditLogs({ limit, skip, action, actorEmail });
    res.json(data);
  } catch (error) {
    console.error("Error fetching audit logs:", error);
    res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// Upload User Avatar to Cloudinary (Public / Authenticated - No admin gate)
async function uploadUserAvatar(req, res) {
  try {
    const { fileData, fileName, fileSize } = req.body || {};

    if (!fileData || typeof fileData !== "string") {
      return res.status(400).json({
        success: false,
        message: "অনুগ্রহ করে একটি ছবি (.jpg, .jpeg, .png, .webp) নির্বাচন করুন।",
      });
    }

    const isValidMime = ALLOWED_AVATAR_MIMES.some((mime) => fileData.startsWith(mime));
    if (!isValidMime) {
      return res.status(400).json({
        success: false,
        message: "শুধুমাত্র .jpg, .jpeg, .png অথবা .webp ফরম্যাটের ছবি আপলোড করা যাবে।",
      });
    }

    if (
      fileData.length > MAX_AVATAR_DATA_URI_LENGTH ||
      (typeof fileSize === "number" && fileSize > MAX_AVATAR_BYTES)
    ) {
      return res.status(400).json({
        success: false,
        message: "ছবির আকার সর্বোচ্চ ৫ মেগাবাইটের মধ্যে হতে হবে।",
      });
    }

    if (!getCloudinaryConfig().isConfigured) {
      return res.status(503).json({
        success: false,
        message: "Cloudinary কনফিগারেশন পাওয়া যায়নি। সার্ভারের .env ফাইল পরীক্ষা করুন।",
      });
    }

    const cleanPublicId = `avatar_${Date.now()}`;
    const uploaded = await uploadToCloudinary({
      file: fileData,
      folder: "imadrasah/avatars",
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
    console.error("Avatar upload error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "প্রোফাইল ছবি আপলোড করতে সমস্যা হয়েছে।",
    });
  }
}

// Admin: Update student contact, guardian email & billing metadata (PATCH /api/users/users/:id/contact)
async function updateUserContact(req, res) {
  try {
    const { id } = req.params;
    if (!id) {
      return res.status(400).json({ success: false, message: "ব্যবহারকারী আইডি আবশ্যক।" });
    }

    const usersCollection = getUsersCollection();
    const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    const existing = await usersCollection.findOne(filter, {
      projection: { password: 0, passwordHash: 0 },
    });

    if (!existing) {
      return res.status(404).json({ success: false, message: "শিক্ষার্থী খুঁজে পাওয়া যায়নি।" });
    }

    const {
      guardianEmail,
      guardianEmailRouting,
      studentEmail,
      phone,
      whatsapp,
      fatherName,
      monthlyFee,
    } = req.body || {};

    const updateFields = { updatedAt: new Date() };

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

    if (studentEmail !== undefined) {
      const cleanS = String(studentEmail || "").trim().toLowerCase();
      if (cleanS) {
        const sCheck = validateEmailSyntax(cleanS);
        if (!sCheck.isValid) {
          return res.status(400).json({
            success: false,
            message: sCheck.message || "শিক্ষার্থীর ইমেইল ঠিকানাটি সঠিক নয়।",
          });
        }
        updateFields.studentEmail = sCheck.normalized;
      } else {
        updateFields.studentEmail = "";
      }
    }

    if (
      guardianEmailRouting !== undefined &&
      ["both", "guardian_only", "student_only"].includes(String(guardianEmailRouting).trim())
    ) {
      updateFields.guardianEmailRouting = String(guardianEmailRouting).trim();
    }

    if (phone !== undefined) updateFields.phone = String(phone || "").trim();
    if (whatsapp !== undefined) updateFields.whatsapp = String(whatsapp || "").trim();
    if (fatherName !== undefined) updateFields.fatherName = String(fatherName || "").trim();
    if (monthlyFee !== undefined && monthlyFee !== "") {
      const parsedFee = Number(monthlyFee);
      if (Number.isFinite(parsedFee) && parsedFee >= 0) {
        updateFields.monthlyFee = parsedFee;
      }
    }

    await usersCollection.updateOne(filter, { $set: updateFields });
    invalidateAuthUserCache(id);
    if (existing?.email) invalidateAuthUserCache(existing.email);

    // Also keep linked enrollments synced with latest guardianEmail for reporting consistency
    if (updateFields.guardianEmail !== undefined || updateFields.guardianEmailRouting !== undefined) {
      const enrollPatch = {};
      if (updateFields.guardianEmail !== undefined) {
        enrollPatch.guardianEmail = updateFields.guardianEmail;
      }
      if (updateFields.guardianEmailRouting !== undefined) {
        enrollPatch.guardianEmailRouting = updateFields.guardianEmailRouting;
      }
      await getCourseEnrollmentsCollection()
        .updateMany(
          {
            $or: [
              { userId: String(existing._id) },
              ...(existing.email ? [{ userEmail: String(existing.email).toLowerCase().trim() }] : []),
            ],
          },
          { $set: enrollPatch }
        )
        .catch(() => {});
    }

    const updated = await usersCollection.findOne(filter, {
      projection: { password: 0, passwordHash: 0 },
    });

    await recordAuditLog({
      actor: req.user,
      action: "STUDENT_CONTACT_UPDATED",
      target: { type: "user", id: String(existing._id), name: existing.name || existing.email },
      details: {
        guardianEmail: updateFields.guardianEmail,
        guardianEmailRouting: updateFields.guardianEmailRouting,
      },
      ip: req.ip,
    }).catch(() => {});

    return res.json({
      success: true,
      message: "শিক্ষার্থীর অভিভাবক ইমেইল ও যোগাযোগের তথ্য সফলভাবে হালনাগাদ হয়েছে!",
      user: { ...updated, _id: String(updated._id), id: String(updated._id) },
    });
  } catch (error) {
    console.error("updateUserContact error:", error);
    return res.status(500).json({
      success: false,
      message: "যোগাযোগের তথ্য হালনাগাদ করতে সমস্যা হয়েছে।",
    });
  }
}

// Lightweight online presence endpoint (GET /api/users/online-status)
async function getOnlineStatus(req, res) {
  try {
    const usersCollection = getUsersCollection();
    const cutoff = new Date(Date.now() - ONLINE_THRESHOLD_MS);
    const activeDocs = await usersCollection
      .find(
        {
          status: { $nin: ["inactive", "suspended", "pending"] },
          lastActiveAt: { $gte: cutoff },
        },
        { projection: { _id: 1, email: 1, lastActiveAt: 1 } }
      )
      .toArray();

    const onlineUserIds = activeDocs.map((u) => String(u._id));
    const onlineEmails = activeDocs
      .map((u) => String(u.email || "").toLowerCase().trim())
      .filter(Boolean);

    return res.json({
      success: true,
      onlineCount: onlineUserIds.length,
      onlineUserIds,
      onlineEmails,
    });
  } catch (error) {
    console.error("GET /api/users/online-status error:", error);
    return res.status(500).json({ success: false, onlineUserIds: [], onlineEmails: [] });
  }
}

// Update Teacher Category & Hourly Rate (Admin / Super Admin)
async function updateTeacherCompensation(req, res) {
  try {
    const { id } = req.params;
    const { teacherCategory, hourlyRate, rateCurrency } = req.body || {};
    const usersCollection = getUsersCollection();
    const filter = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };

    const existing = await usersCollection.findOne(filter);
    if (!existing) {
      return res.status(404).json({ success: false, message: "শিক্ষক পাওয়া যায়নি।" });
    }

    const updateFields = { updatedAt: new Date() };
    if (teacherCategory !== undefined) {
      updateFields.teacherCategory = String(teacherCategory || "").trim();
    }
    if (hourlyRate !== undefined) {
      const parsed = Number(hourlyRate);
      if (Number.isNaN(parsed) || parsed < 0) {
        return res.status(400).json({ success: false, message: "সঠিক ঘণ্টাপ্রতি বেতন হার প্রদান করুন।" });
      }
      updateFields.hourlyRate = parsed;
    }
    if (rateCurrency !== undefined) {
      updateFields.rateCurrency = String(rateCurrency || "BDT").toUpperCase().trim() || "BDT";
    }

    await usersCollection.updateOne(filter, { $set: updateFields });
    const updated = await usersCollection.findOne(filter, {
      projection: { password: 0, passwordHash: 0 },
    });

    await recordAuditLog({
      actor: req.user,
      action: "TEACHER_COMPENSATION_UPDATED",
      target: {
        type: "user",
        id: String(existing._id),
        name: existing.name || existing.email,
      },
      details: {
        teacherCategory: updated?.teacherCategory,
        hourlyRate: updated?.hourlyRate,
        rateCurrency: updated?.rateCurrency,
      },
      ip: req.ip,
    }).catch(() => {});

    return res.json({
      success: true,
      message: "শিক্ষকের ক্যাটাগরি ও ঘণ্টাপ্রতি বেতন হার হালনাগাদ হয়েছে।",
      user: { ...updated, _id: String(updated._id), id: String(updated._id) },
    });
  } catch (error) {
    console.error("updateTeacherCompensation error:", error);
    return res.status(500).json({ success: false, message: "বেতন হার হালনাগাদ করতে সমস্যা হয়েছে।" });
  }
}

module.exports = {
  getDashboardStats,
  getPublicFaculty,
  getOnlineStatus,
  getAllUsers,
  getUserById,
  updateUserRole,
  toggleUserStatus,
  updateUserContact,
  updateTeacherCompensation,
  deleteUser,
  fetchAuditLogs,
  uploadUserAvatar,
};
