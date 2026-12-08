/**
 * Teacher Workflows Controller
 * Handles class attendance recording, student progress roster, assignments & grading.
 */

const { ObjectId } = require("mongodb");
const {
  getAttendanceCollection,
  getAssignmentsCollection,
  getSubmissionsCollection,
  getCourseEnrollmentsCollection,
  getCoursesCollection,
  getTeacherAttendanceCollection,
} = require("../config/db");
const { recordAuditLog } = require("../services/auditLog.service");
const { getTeacherScopedStudents } = require("../utils/teacherScope");

/**
 * POST /api/teacher/attendance
 * Save or update daily class attendance for a course
 */
async function saveAttendance(req, res) {
  try {
    const {
      courseSlug,
      courseTitle,
      date,
      lessonTopic,
      records,
    } = req.body || {};

    if (!courseSlug || !date || !Array.isArray(records)) {
      return res.status(400).json({
        success: false,
        message: "কোর্স আইডি, ক্লাসের তারিখ এবং শিক্ষার্থীদের হাজিরা তালিকা আবশ্যক।",
      });
    }

    const attendanceCollection = getAttendanceCollection();
    const teacherId = req.user?.teacherId || req.user?.id || req.body.teacherId || "0202";
    const teacherName = req.user?.name || req.body.teacherName || "শিক্ষক";

    const formattedRecords = records.map((r) => ({
      studentId: String(r.studentId || "0401"),
      studentName: String(r.studentName || ""),
      studentEmail: String(r.studentEmail || "").toLowerCase().trim(),
      status: ["present", "absent", "late", "excused"].includes(r.status)
        ? r.status
        : "present",
      notes: r.notes || "",
    }));

    const attendanceDoc = {
      courseSlug,
      courseTitle: courseTitle || courseSlug,
      date,
      teacherId,
      teacherName,
      lessonTopic: lessonTopic ? lessonTopic.trim() : "দৈনিক পাঠ ও তিলাওয়াত মাশক",
      records: formattedRecords,
      totalCount: formattedRecords.length,
      presentCount: formattedRecords.filter((r) => r.status === "present").length,
      absentCount: formattedRecords.filter((r) => r.status === "absent").length,
      lateCount: formattedRecords.filter((r) => r.status === "late").length,
      updatedAt: new Date(),
    };

    // Upsert attendance for the same course and date
    const existing = await attendanceCollection.findOne({ courseSlug, date });

    if (existing) {
      await attendanceCollection.updateOne(
        { _id: existing._id },
        { $set: attendanceDoc }
      );
      attendanceDoc._id = existing._id;
    } else {
      attendanceDoc.createdAt = new Date();
      const insertResult = await attendanceCollection.insertOne(attendanceDoc);
      attendanceDoc._id = insertResult.insertedId;
    }

    // Optional audit log for teacher attendance entry
    await recordAuditLog({
      actor: req.user,
      action: existing ? "ATTENDANCE_UPDATED" : "ATTENDANCE_RECORDED",
      target: {
        type: "attendance",
        id: attendanceDoc._id.toString(),
        name: `${courseTitle || courseSlug} (${date})`,
      },
      details: {
        courseSlug,
        date,
        total: attendanceDoc.totalCount,
        present: attendanceDoc.presentCount,
      },
      ip: req.ip,
    });

    return res.status(200).json({
      success: true,
      message: "আজকের ক্লাসের হাজিরা সফলভাবে সংরক্ষিত হয়েছে!",
      record: attendanceDoc,
    });
  } catch (error) {
    console.error("Save attendance error:", error);
    return res.status(500).json({
      success: false,
      message: "হাজিরা সংরক্ষণ করতে অভ্যন্তরীণ সমস্যা হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * GET /api/teacher/attendance
 * Retrieve attendance logs scoped by teacher or course
 */
async function getAttendance(req, res) {
  try {
    const { courseSlug, date, studentEmail, limit = 50, skip = 0 } = req.query;
    const filter = {};

    if (courseSlug) filter.courseSlug = courseSlug;
    if (date) filter.date = date;
    if (studentEmail) filter["records.studentEmail"] = studentEmail.toLowerCase().trim();

    // If teacher role, strictly scope to this teacher's attendance records
    if (String(req.user?.role || "").toLowerCase() === "teacher") {
      const teacherMatch = [];
      if (req.user?.id) teacherMatch.push({ teacherId: String(req.user.id) });
      if (req.user?.teacherId) teacherMatch.push({ teacherId: String(req.user.teacherId) });
      if (req.user?.email) teacherMatch.push({ teacherEmail: String(req.user.email).toLowerCase().trim() });
      if (teacherMatch.length === 0) {
        return res.status(200).json({ success: true, count: 0, records: [] });
      }
      filter.$or = teacherMatch;
    }

    const attendanceCollection = getAttendanceCollection();
    const [total, records] = await Promise.all([
      attendanceCollection.countDocuments(filter).catch(() => 0),
      attendanceCollection
        .find(filter)
        .sort({ date: -1, createdAt: -1 })
        .skip(Number(skip))
        .limit(Number(limit))
        .toArray()
        .catch(() => []),
    ]);

    return res.status(200).json({
      success: true,
      count: total,
      records,
    });
  } catch (error) {
    console.error("Get attendance error:", error);
    return res.status(500).json({
      success: false,
      message: "হাজিরা রেকর্ড লোড করতে সমস্যা হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * GET /api/teacher/students
 * Retrieve enrolled students strictly scoped to the logged-in teacher's
 * assigned batches and One-to-One pairings (full list only for admin/super_admin).
 */
async function getTeacherStudents(req, res) {
  try {
    const enrollmentsCollection = getCourseEnrollmentsCollection();
    const role = String(req.user?.role || "").toLowerCase();

    if (role === "teacher") {
      const { studentIdStrings, studentEmails, students: assignedUsers, studentAssignmentMap } =
        await getTeacherScopedStudents(req.user);

      if (studentIdStrings.length === 0 && studentEmails.length === 0) {
        return res.status(200).json({
          success: true,
          count: 0,
          students: [],
        });
      }

      const matchOr = [];
      if (studentIdStrings.length > 0) {
        matchOr.push({ userId: { $in: studentIdStrings } });
      }
      if (studentEmails.length > 0) {
        matchOr.push({ userEmail: { $in: studentEmails } });
        matchOr.push({ studentEmail: { $in: studentEmails } });
      }

      const matchedEnrollments = await enrollmentsCollection
        .find({ status: "approved", $or: matchOr }, { projection: { passwordHash: 0 } })
        .sort({ approvedAt: -1, appliedAt: -1 })
        .toArray()
        .catch(() => []);

      const coveredUserIds = new Set();
      const coveredEmails = new Set();

      const scopedList = matchedEnrollments.map((s) => {
        const uid = s.userId ? String(s.userId) : "";
        const email = String(s.userEmail || s.studentEmail || "").toLowerCase().trim();
        if (uid) coveredUserIds.add(uid);
        if (email) coveredEmails.add(email);
        const userAssignments = (uid && studentAssignmentMap.get(uid)) || [];
        return {
          id: s._id.toString(),
          userId: uid,
          studentId: s.studentId || "—",
          studentName: s.userName || s.studentName || "শিক্ষার্থী",
          studentEmail: email,
          courseId: s.courseSlug || s.courseId || "",
          courseTitle:
            s.courseTitle ||
            userAssignments[0]?.courseTitle ||
            userAssignments[0]?.name ||
            "নির্ধারিত কোর্স",
          teacherName: s.teacherName || req.user?.name || "",
          enrolledAt: s.approvedAt || s.appliedAt || s.createdAt || "",
          progress: s.progress || 0,
          assignmentNames: userAssignments.map((a) => a.name).filter(Boolean),
        };
      });

      // Include any active assigned student who has no separate enrollment document
      for (const st of assignedUsers) {
        const uid = String(st._id);
        const email = String(st.email || "").toLowerCase().trim();
        if (coveredUserIds.has(uid) || (email && coveredEmails.has(email))) {
          continue;
        }
        const userAssignments = studentAssignmentMap.get(uid) || [];
        const primaryAssign = userAssignments[0] || null;
        scopedList.push({
          id: `assigned-${uid}`,
          userId: uid,
          studentId: st.studentId || "—",
          studentName: st.name || "শিক্ষার্থী",
          studentEmail: email,
          courseId: primaryAssign ? String(primaryAssign._id) : "",
          courseTitle:
            primaryAssign?.courseTitle ||
            primaryAssign?.name ||
            "নির্ধারিত কোর্স",
          teacherName: req.user?.name || "",
          enrolledAt: primaryAssign?.createdAt || st.createdAt || "",
          progress: 0,
          assignmentNames: userAssignments.map((a) => a.name).filter(Boolean),
        });
      }

      return res.status(200).json({
        success: true,
        count: scopedList.length,
        students: scopedList,
      });
    }

    // Admin / Super Admin view
    const students = await enrollmentsCollection
      .find({ status: "approved" }, { projection: { passwordHash: 0 } })
      .sort({ approvedAt: -1, appliedAt: -1 })
      .toArray()
      .catch(() => []);

    return res.status(200).json({
      success: true,
      count: students.length,
      students: students.map((s) => ({
        id: s._id.toString(),
        userId: s.userId ? String(s.userId) : "",
        studentId: s.studentId || "—",
        studentName: s.userName || s.studentName || "শিক্ষার্থী",
        studentEmail: s.userEmail || s.studentEmail || "",
        courseId: s.courseSlug || s.courseId || "",
        courseTitle: s.courseTitle || "",
        teacherName: s.teacherName || "",
        enrolledAt: s.approvedAt || s.appliedAt || s.createdAt || "",
        progress: s.progress || 0,
      })),
    });
  } catch (error) {
    console.error("Get teacher students error:", error);
    return res.status(500).json({
      success: false,
      message: "শিক্ষার্থী তালিকা লোড করতে ব্যর্থ হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * GET /api/teacher/assignments
 * Retrieve assignments for teacher courses
 */
async function getAssignments(req, res) {
  try {
    const { courseId } = req.query;
    const filter = {};
    if (courseId) filter.courseId = courseId;

    const assignmentsCollection = getAssignmentsCollection();
    const assignments = await assignmentsCollection
      .find(filter)
      .sort({ createdAt: -1 })
      .toArray()
      .catch(() => []);

    return res.status(200).json({
      success: true,
      count: assignments.length,
      assignments,
    });
  } catch (error) {
    console.error("Get assignments error:", error);
    return res.status(500).json({
      success: false,
      message: "অ্যাসাইনমেন্ট লোড করতে ব্যর্থ হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * POST /api/teacher/assignments
 * Create a new assignment
 */
async function createAssignment(req, res) {
  try {
    const { courseId, courseTitle, title, dueDate, totalMarks, instructions } = req.body || {};

    if (!courseId || !title) {
      return res.status(400).json({
        success: false,
        message: "কোর্স আইডি এবং অ্যাসাইনমেন্টের শিরোনাম আবশ্যক।",
      });
    }

    const assignmentsCollection = getAssignmentsCollection();
    const newAssignment = {
      courseId,
      courseTitle: courseTitle || courseId,
      title: title.trim(),
      dueDate: dueDate || null,
      totalMarks: Number(totalMarks) || 20,
      instructions: instructions ? instructions.trim() : "",
      teacherId: req.user?.teacherId || req.user?.id || "teacher-1",
      teacherName: req.user?.name || "শিক্ষক",
      createdAt: new Date(),
    };

    const result = await assignmentsCollection.insertOne(newAssignment);
    newAssignment._id = result.insertedId;

    return res.status(201).json({
      success: true,
      message: "নতুন অ্যাসাইনমেন্ট সফলভাবে তৈরি হয়েছে!",
      assignment: newAssignment,
    });
  } catch (error) {
    console.error("Create assignment error:", error);
    return res.status(500).json({
      success: false,
      message: "অ্যাসাইনমেন্ট তৈরি করতে অভ্যন্তরীণ সমস্যা হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * GET /api/teacher/submissions
 * Get student assignment submissions
 */
async function getSubmissions(req, res) {
  try {
    const { courseId, assignmentId, status } = req.query;
    const filter = {};
    if (courseId) filter.courseId = courseId;
    if (assignmentId) filter.assignmentId = assignmentId;
    if (status) filter.status = status;

    if (String(req.user?.role || "").toLowerCase() === "teacher") {
      const { studentIdStrings, studentEmails } = await getTeacherScopedStudents(req.user);
      if (studentIdStrings.length === 0 && studentEmails.length === 0) {
        return res.status(200).json({ success: true, count: 0, submissions: [] });
      }
      const studentOr = [];
      if (studentIdStrings.length > 0) {
        studentOr.push({ userId: { $in: studentIdStrings } });
        studentOr.push({ studentId: { $in: studentIdStrings } });
      }
      if (studentEmails.length > 0) {
        studentOr.push({ studentEmail: { $in: studentEmails } });
        studentOr.push({ userEmail: { $in: studentEmails } });
      }
      filter.$or = studentOr;
    }

    const submissionsCollection = getSubmissionsCollection();
    const submissions = await submissionsCollection
      .find(filter)
      .sort({ submittedAt: -1 })
      .toArray()
      .catch(() => []);

    return res.status(200).json({
      success: true,
      count: submissions.length,
      submissions,
    });
  } catch (error) {
    console.error("Get submissions error:", error);
    return res.status(500).json({
      success: false,
      message: "জমা পড়া অ্যাসাইনমেন্ট লোড করতে ব্যর্থ হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * PATCH /api/teacher/submissions/:id/grade
 * Grade a student assignment submission
 */
async function gradeSubmission(req, res) {
  try {
    const { id } = req.params;
    const { grade, note } = req.body || {};

    if (!grade) {
      return res.status(400).json({
        success: false,
        message: "মার্ক বা গ্রেড প্রদান আবশ্যক।",
      });
    }

    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    const submissionsCollection = getSubmissionsCollection();

    const result = await submissionsCollection.updateOne(query, {
      $set: {
        grade: String(grade).trim(),
        note: note ? String(note).trim() : "",
        status: "graded",
        gradedAt: new Date(),
        gradedBy: req.user?.name || "শিক্ষক",
      },
    });

    return res.status(200).json({
      success: true,
      message: "অ্যাসাইনমেন্ট মূল্যায়ন সম্পন্ন হয়েছে!",
      result,
    });
  } catch (error) {
    console.error("Grade submission error:", error);
    return res.status(500).json({
      success: false,
      message: "মূল্যায়ন সংরক্ষণ করতে সমস্যা হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * GET /api/teacher/check-in
 * Fetch teacher check-in & class attendance records
 */
async function getTeacherAttendance(req, res) {
  try {
    const { teacherEmail, teacherId, date, month } = req.query || {};
    const currentRole = req.user?.role;
    const currentUserEmail = req.user?.email?.toLowerCase();
    const currentUserId = req.user?.teacherId || req.user?.id;

    const query = {};

    if (currentRole === "teacher") {
      query.$or = [
        { teacherEmail: currentUserEmail },
        { teacherId: currentUserId },
      ];
    } else if (teacherEmail) {
      query.teacherEmail = teacherEmail.toLowerCase().trim();
    } else if (teacherId) {
      query.teacherId = teacherId.trim();
    }

    if (date) {
      query.date = date;
    } else if (month) {
      query.date = { $regex: `^${month}` };
    }

    const collection = getTeacherAttendanceCollection();
    const records = await collection
      .find(query)
      .sort({ date: -1, createdAt: -1 })
      .toArray();

    let totalDaysPresent = 0;
    let totalClassesConducted = 0;
    let totalTeachingHours = 0;

    records.forEach((r) => {
      if (r.status === "present" || r.status === "late") {
        totalDaysPresent += 1;
      }
      totalClassesConducted += Number(r.totalClasses) || (Array.isArray(r.classesConducted) ? r.classesConducted.length : 1);
      totalTeachingHours += Number(r.totalHours) || 0;
    });

    return res.json({
      success: true,
      count: records.length,
      records,
      stats: {
        totalDaysPresent,
        totalClassesConducted,
        totalTeachingHours: Number(totalTeachingHours.toFixed(1)),
      },
    });
  } catch (error) {
    console.error("getTeacherAttendance error:", error);
    return res.status(500).json({
      success: false,
      message: "হাজিরা তালিকা লোড করতে সমস্যা হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * POST /api/teacher/check-in
 * Save teacher daily check-in and class log
 */
async function saveTeacherAttendance(req, res) {
  try {
    const body = req.body || {};
    const {
      date = new Date().toISOString().split("T")[0],
      checkInTime = new Date().toLocaleTimeString("bn-BD", { hour: "2-digit", minute: "2-digit" }),
      status = "present",
      teacherId,
      teacherName,
      teacherEmail,
      classesConducted = [],
      totalHours,
      totalClasses,
      notes = "",
    } = body;

    const resolvedTeacherEmail = String(
      teacherEmail || req.user?.email || ""
    ).trim().toLowerCase();

    const resolvedTeacherName = String(
      teacherName || req.user?.name || "সম্মানিত শিক্ষক"
    ).trim();

    const resolvedTeacherId = String(
      teacherId || req.user?.teacherId || "0203"
    ).trim();

    if (!resolvedTeacherEmail) {
      return res.status(400).json({
        success: false,
        message: "শিক্ষকের ইমেইল বা পরিচয় আবশ্যক।",
      });
    }

    let computedHours = 0;
    if (Array.isArray(classesConducted) && classesConducted.length > 0) {
      computedHours = classesConducted.reduce((sum, c) => sum + (Number(c.durationHours) || 1), 0);
    } else {
      computedHours = Number(totalHours) || 1.5;
    }

    const computedClasses = Array.isArray(classesConducted) && classesConducted.length > 0
      ? classesConducted.length
      : Number(totalClasses) || 1;

    const collection = getTeacherAttendanceCollection();
    const existing = await collection.findOne({
      teacherEmail: resolvedTeacherEmail,
      date,
    });

    const attendanceDoc = {
      teacherId: resolvedTeacherId,
      teacherName: resolvedTeacherName,
      teacherEmail: resolvedTeacherEmail,
      date,
      checkInTime: checkInTime || existing?.checkInTime || "১০:০০ AM",
      status: status || "present",
      totalHours: Number(computedHours.toFixed(1)),
      totalClasses: computedClasses,
      classesConducted: Array.isArray(classesConducted) ? classesConducted : [],
      notes: notes || "",
      updatedAt: new Date(),
    };

    if (existing) {
      await collection.updateOne(
        { _id: existing._id },
        { $set: attendanceDoc }
      );

      return res.json({
        success: true,
        message: "আজকের হাজিরা ও ক্লাস লগ সফলভাবে হালনাগাদ করা হয়েছে!",
        record: { ...existing, ...attendanceDoc },
      });
    }

    attendanceDoc.createdAt = new Date();
    const result = await collection.insertOne(attendanceDoc);

    return res.json({
      success: true,
      message: "আজকের হাজিরা ও ক্লাস লগ সফলভাবে গৃহীত হয়েছে!",
      record: { ...attendanceDoc, _id: result.insertedId },
    });
  } catch (error) {
    console.error("saveTeacherAttendance error:", error);
    return res.status(500).json({
      success: false,
      message: "হাজিরা সংরক্ষণ করতে সমস্যা হয়েছে।",
      error: error.message,
    });
  }
}

module.exports = {
  saveAttendance,
  getAttendance,
  getTeacherStudents,
  getAssignments,
  createAssignment,
  getSubmissions,
  gradeSubmission,
  getTeacherAttendance,
  saveTeacherAttendance,
};
