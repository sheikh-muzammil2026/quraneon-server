const { ObjectId } = require("mongodb");
const {
  getTeacherStudentAssignmentsCollection,
  getUsersCollection,
} = require("../config/db");

function toIdFilters(ids) {
  const result = [];
  for (const rawId of ids) {
    const str = String(rawId || "").trim();
    if (!str) continue;
    result.push(str);
    if (ObjectId.isValid(str)) {
      result.push(new ObjectId(str));
    }
  }
  return result;
}

/**
 * Resolves the strict set of batches, One-to-One pairings, and active students
 * assigned to a specific teacher via `teacher_student_assignments`.
 * Guarantees teachers never gain access to unassigned students.
 */
async function getTeacherScopedStudents(teacherUser) {
  if (!teacherUser) {
    return {
      assignments: [],
      studentIdStrings: [],
      studentEmails: [],
      students: [],
      studentMap: new Map(),
      studentAssignmentMap: new Map(),
    };
  }

  const teacherOr = [];
  if (teacherUser.id) {
    teacherOr.push({ teacherId: String(teacherUser.id).trim() });
  }
  if (teacherUser.teacherId) {
    teacherOr.push({ teacherId: String(teacherUser.teacherId).trim() });
  }
  if (teacherUser.email) {
    teacherOr.push({ teacherEmail: String(teacherUser.email).toLowerCase().trim() });
  }

  if (teacherOr.length === 0) {
    return {
      assignments: [],
      studentIdStrings: [],
      studentEmails: [],
      students: [],
      studentMap: new Map(),
      studentAssignmentMap: new Map(),
    };
  }

  const assignCol = getTeacherStudentAssignmentsCollection();
  const assignments = await assignCol
    .find({
      status: { $ne: "deleted" },
      $or: teacherOr,
    })
    .sort({ createdAt: -1 })
    .toArray();

  const rawStudentIdSet = new Set();
  const studentAssignmentMap = new Map();

  for (const assign of assignments) {
    const sIds = Array.isArray(assign.studentIds) ? assign.studentIds : [];
    for (const rawSid of sIds) {
      const sid = String(rawSid || "").trim();
      if (!sid) continue;
      rawStudentIdSet.add(sid);
      if (!studentAssignmentMap.has(sid)) {
        studentAssignmentMap.set(sid, []);
      }
      studentAssignmentMap.get(sid).push(assign);
    }
  }

  if (rawStudentIdSet.size === 0) {
    return {
      assignments,
      studentIdStrings: [],
      studentEmails: [],
      students: [],
      studentMap: new Map(),
      studentAssignmentMap,
    };
  }

  const usersCol = getUsersCollection();
  const userDocs = await usersCol
    .find(
      {
        _id: { $in: toIdFilters(Array.from(rawStudentIdSet)) },
        status: { $nin: ["inactive", "suspended"] },
      },
      { projection: { password: 0, passwordHash: 0 } }
    )
    .toArray();

  const studentIdStrings = [];
  const studentEmails = [];
  const studentMap = new Map();

  for (const u of userDocs) {
    const uid = String(u._id);
    const email = String(u.email || "").toLowerCase().trim();
    studentIdStrings.push(uid);
    if (email) studentEmails.push(email);
    studentMap.set(uid, {
      _id: uid,
      id: uid,
      name: u.name || "শিক্ষার্থী",
      email,
      studentId: u.studentId || "",
      phone: u.phone || "",
      country: u.country || "",
      image: u.image || "",
      status: u.status || "active",
      createdAt: u.createdAt || null,
    });
  }

  return {
    assignments,
    studentIdStrings: Array.from(new Set(studentIdStrings)),
    studentEmails: Array.from(new Set(studentEmails)),
    students: Array.from(studentMap.values()),
    studentMap,
    studentAssignmentMap,
  };
}

module.exports = {
  getTeacherScopedStudents,
};
