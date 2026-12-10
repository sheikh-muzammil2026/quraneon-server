const {
  getAttendanceCollection,
  getTeacherAttendanceCollection,
  getTeacherLeavesCollection,
} = require("../config/db");

const ONLINE_THRESHOLD_MS = 90 * 1000;

function isUserOnline(lastActiveAt, thresholdMs = ONLINE_THRESHOLD_MS) {
  if (!lastActiveAt) return false;
  const ts = new Date(lastActiveAt).getTime();
  if (Number.isNaN(ts)) return false;
  return Date.now() - ts < thresholdMs;
}

function computeLeaveDays(leaveDoc) {
  if (!leaveDoc) return 0;
  const explicit = Number(leaveDoc.totalDays ?? leaveDoc.days ?? leaveDoc.dayCount);
  if (Number.isFinite(explicit) && explicit > 0) return Math.round(explicit);

  if (leaveDoc.startDate && leaveDoc.endDate) {
    const start = new Date(leaveDoc.startDate);
    const end = new Date(leaveDoc.endDate);
    if (!Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime()) && end >= start) {
      const diff = Math.round((end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24)) + 1;
      return Math.max(1, diff);
    }
  }
  return 1;
}

/**
 * Computes approved leave days and missed/absent classes for a single user document.
 */
async function getAttendanceMetricsForUser(userDoc) {
  const empty = {
    approvedLeaveDays: 0,
    approvedLeaveCount: 0,
    missedClasses: 0,
    presentClasses: 0,
    lateClasses: 0,
  };
  if (!userDoc) return empty;

  const role = String(userDoc.role || "student").toLowerCase();
  const email = String(userDoc.email || "").toLowerCase().trim();
  const userIdStr = userDoc._id ? String(userDoc._id) : String(userDoc.id || "");

  try {
    if (role === "teacher") {
      const teacherId = String(userDoc.teacherId || "").trim();
      const matchOr = [];
      if (email) matchOr.push({ teacherEmail: email });
      if (teacherId) matchOr.push({ teacherId });
      if (userIdStr) matchOr.push({ teacherId: userIdStr });
      if (matchOr.length === 0) return empty;

      const [approvedLeaves, attendanceLogs] = await Promise.all([
        getTeacherLeavesCollection()
          .find({ status: "approved", $or: matchOr })
          .toArray()
          .catch(() => []),
        getTeacherAttendanceCollection()
          .find({ $or: matchOr })
          .toArray()
          .catch(() => []),
      ]);

      const approvedLeaveDays = approvedLeaves.reduce(
        (sum, l) => sum + computeLeaveDays(l),
        0
      );

      let missedClasses = 0;
      let presentClasses = 0;
      let lateClasses = 0;

      for (const rec of attendanceLogs) {
        const st = String(rec.status || "").toLowerCase();
        if (st === "absent") missedClasses += 1;
        else if (st === "present") presentClasses += 1;
        else if (st === "late") lateClasses += 1;
      }

      return {
        approvedLeaveDays,
        approvedLeaveCount: approvedLeaves.length,
        missedClasses,
        presentClasses,
        lateClasses,
      };
    }

    if (role === "student") {
      const studentId = String(userDoc.studentId || "").trim();
      const elemOr = [];
      if (email) elemOr.push({ studentEmail: email });
      if (studentId) elemOr.push({ studentId });
      if (elemOr.length === 0) return empty;

      const docs = await getAttendanceCollection()
        .find(
          { records: { $elemMatch: { $or: elemOr } } },
          { projection: { records: 1 } }
        )
        .toArray()
        .catch(() => []);

      let approvedLeaveDays = 0;
      let missedClasses = 0;
      let presentClasses = 0;
      let lateClasses = 0;

      for (const doc of docs) {
        const recs = Array.isArray(doc.records) ? doc.records : [];
        for (const r of recs) {
          const rEmail = String(r.studentEmail || "").toLowerCase().trim();
          const rSid = String(r.studentId || "").trim();
          const matched =
            (email && rEmail === email) || (studentId && rSid === studentId);
          if (!matched) continue;
          const st = String(r.status || "").toLowerCase();
          if (st === "absent") missedClasses += 1;
          else if (st === "excused" || st === "leave") approvedLeaveDays += 1;
          else if (st === "present") presentClasses += 1;
          else if (st === "late") lateClasses += 1;
        }
      }

      return {
        approvedLeaveDays,
        approvedLeaveCount: approvedLeaveDays,
        missedClasses,
        presentClasses,
        lateClasses,
      };
    }
  } catch (err) {
    console.warn("getAttendanceMetricsForUser warning:", err?.message || err);
  }

  return empty;
}

/**
 * Batch computes attendanceMetrics for an array of user documents in 3 parallel queries (zero N+1).
 * Returns a Map<userIdString, metrics>.
 */
async function getAttendanceMetricsBatch(users = []) {
  const resultMap = new Map();
  if (!Array.isArray(users) || users.length === 0) return resultMap;

  const hasTeachers = users.some(
    (u) => String(u.role || "").toLowerCase() === "teacher"
  );
  const hasStudents = users.some(
    (u) => String(u.role || "").toLowerCase() === "student"
  );

  const [approvedTeacherLeaves, teacherAttLogs, studentAttDocs] = await Promise.all([
    hasTeachers
      ? getTeacherLeavesCollection()
          .find(
            { status: "approved" },
            { projection: { teacherEmail: 1, teacherId: 1, startDate: 1, endDate: 1, totalDays: 1, days: 1 } }
          )
          .toArray()
          .catch(() => [])
      : Promise.resolve([]),
    hasTeachers
      ? getTeacherAttendanceCollection()
          .find({}, { projection: { teacherEmail: 1, teacherId: 1, status: 1 } })
          .toArray()
          .catch(() => [])
      : Promise.resolve([]),
    hasStudents
      ? getAttendanceCollection()
          .find({}, { projection: { records: 1 } })
          .toArray()
          .catch(() => [])
      : Promise.resolve([]),
  ]);

  // Index teacher leaves & attendance by email and teacherId
  const teacherLeaveByKey = new Map();
  const teacherAttByKey = new Map();

  for (const l of approvedTeacherLeaves) {
    const days = computeLeaveDays(l);
    const keys = new Set(
      [
        l.teacherEmail ? `email:${String(l.teacherEmail).toLowerCase().trim()}` : null,
        l.teacherId ? `id:${String(l.teacherId).trim()}` : null,
      ].filter(Boolean)
    );
    for (const k of keys) {
      const cur = teacherLeaveByKey.get(k) || { days: 0, count: 0 };
      cur.days += days;
      cur.count += 1;
      teacherLeaveByKey.set(k, cur);
    }
  }

  for (const rec of teacherAttLogs) {
    const st = String(rec.status || "").toLowerCase();
    const keys = new Set(
      [
        rec.teacherEmail ? `email:${String(rec.teacherEmail).toLowerCase().trim()}` : null,
        rec.teacherId ? `id:${String(rec.teacherId).trim()}` : null,
      ].filter(Boolean)
    );
    for (const k of keys) {
      const cur = teacherAttByKey.get(k) || { absent: 0, present: 0, late: 0 };
      if (st === "absent") cur.absent += 1;
      else if (st === "present") cur.present += 1;
      else if (st === "late") cur.late += 1;
      teacherAttByKey.set(k, cur);
    }
  }

  // Index student attendance records by email and studentId
  const studentAttByKey = new Map();
  for (const doc of studentAttDocs) {
    const recs = Array.isArray(doc.records) ? doc.records : [];
    for (const r of recs) {
      const st = String(r.status || "").toLowerCase();
      const keys = new Set(
        [
          r.studentEmail ? `email:${String(r.studentEmail).toLowerCase().trim()}` : null,
          r.studentId ? `sid:${String(r.studentId).trim()}` : null,
        ].filter(Boolean)
      );
      for (const k of keys) {
        const cur = studentAttByKey.get(k) || {
          excused: 0,
          absent: 0,
          present: 0,
          late: 0,
        };
        if (st === "absent") cur.absent += 1;
        else if (st === "excused" || st === "leave") cur.excused += 1;
        else if (st === "present") cur.present += 1;
        else if (st === "late") cur.late += 1;
        studentAttByKey.set(k, cur);
      }
    }
  }

  for (const u of users) {
    const uid = String(u._id || u.id || "");
    const role = String(u.role || "student").toLowerCase();
    const emailKey = u.email ? `email:${String(u.email).toLowerCase().trim()}` : null;

    if (role === "teacher") {
      const tidKey = u.teacherId ? `id:${String(u.teacherId).trim()}` : null;
      const uidKey = uid ? `id:${uid}` : null;
      const leaveStats =
        (emailKey && teacherLeaveByKey.get(emailKey)) ||
        (tidKey && teacherLeaveByKey.get(tidKey)) ||
        (uidKey && teacherLeaveByKey.get(uidKey)) || { days: 0, count: 0 };
      const attStats =
        (emailKey && teacherAttByKey.get(emailKey)) ||
        (tidKey && teacherAttByKey.get(tidKey)) ||
        (uidKey && teacherAttByKey.get(uidKey)) || { absent: 0, present: 0, late: 0 };

      resultMap.set(uid, {
        approvedLeaveDays: leaveStats.days,
        approvedLeaveCount: leaveStats.count,
        missedClasses: attStats.absent,
        presentClasses: attStats.present,
        lateClasses: attStats.late,
      });
    } else if (role === "student") {
      const sidKey = u.studentId ? `sid:${String(u.studentId).trim()}` : null;
      const attStats =
        (emailKey && studentAttByKey.get(emailKey)) ||
        (sidKey && studentAttByKey.get(sidKey)) || {
          excused: 0,
          absent: 0,
          present: 0,
          late: 0,
        };
      resultMap.set(uid, {
        approvedLeaveDays: attStats.excused,
        approvedLeaveCount: attStats.excused,
        missedClasses: attStats.absent,
        presentClasses: attStats.present,
        lateClasses: attStats.late,
      });
    } else {
      resultMap.set(uid, {
        approvedLeaveDays: 0,
        approvedLeaveCount: 0,
        missedClasses: 0,
        presentClasses: 0,
        lateClasses: 0,
      });
    }
  }

  return resultMap;
}

/**
 * Computes institute-wide totals for Admin & Super Admin overview dashboards.
 */
async function getInstituteAttendanceSummary() {
  const [approvedTeacherLeaves, teacherAbsentCount, studentAttDocs] = await Promise.all([
    getTeacherLeavesCollection()
      .find(
        { status: "approved" },
        { projection: { startDate: 1, endDate: 1, totalDays: 1, days: 1 } }
      )
      .toArray()
      .catch(() => []),
    getTeacherAttendanceCollection()
      .countDocuments({ status: "absent" })
      .catch(() => 0),
    getAttendanceCollection()
      .find({}, { projection: { records: 1 } })
      .toArray()
      .catch(() => []),
  ]);

  const teacherApprovedLeaveDays = approvedTeacherLeaves.reduce(
    (sum, l) => sum + computeLeaveDays(l),
    0
  );

  let studentMissedClasses = 0;
  let studentApprovedLeaveDays = 0;

  for (const doc of studentAttDocs) {
    const recs = Array.isArray(doc.records) ? doc.records : [];
    for (const r of recs) {
      const st = String(r.status || "").toLowerCase();
      if (st === "absent") studentMissedClasses += 1;
      else if (st === "excused" || st === "leave") studentApprovedLeaveDays += 1;
    }
  }

  return {
    teacherApprovedLeaveDays,
    teacherMissedClasses: teacherAbsentCount || 0,
    studentApprovedLeaveDays,
    studentMissedClasses,
    totalApprovedLeaveDays: teacherApprovedLeaveDays + studentApprovedLeaveDays,
    totalMissedClasses: (teacherAbsentCount || 0) + studentMissedClasses,
  };
}

module.exports = {
  ONLINE_THRESHOLD_MS,
  isUserOnline,
  computeLeaveDays,
  getAttendanceMetricsForUser,
  getAttendanceMetricsBatch,
  getInstituteAttendanceSummary,
};
