const { ObjectId } = require("mongodb");
const {
  getTeacherStudentAssignmentsCollection,
  getUsersCollection,
} = require("../config/db");
const {
  grantManyAssignmentMessaging,
  revokeAssignmentMessagingIfUnused,
  revokeManyAssignmentMessagingIfUnused,
} = require("../utils/assignmentPermissions");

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

function serializeUserBrief(u) {
  if (!u) return null;
  return {
    _id: String(u._id),
    id: String(u._id),
    name: u.name || "ব্যবহারকারী",
    email: u.email || "",
    role: u.role || "",
    studentId: u.studentId || "",
    teacherId: u.teacherId || "",
    phone: u.phone || "",
    country: u.country || "",
    image: u.image || "",
    status: u.status || "active",
  };
}

async function enrichAssignments(rawDocs) {
  if (!Array.isArray(rawDocs) || rawDocs.length === 0) return [];

  const allUserIds = new Set();
  for (const doc of rawDocs) {
    if (doc.teacherId) allUserIds.add(String(doc.teacherId));
    if (Array.isArray(doc.studentIds)) {
      for (const sid of doc.studentIds) {
        if (sid) allUserIds.add(String(sid));
      }
    }
  }

  const usersCol = getUsersCollection();
  const idList = toIdFilters(Array.from(allUserIds));
  const users =
    idList.length > 0
      ? await usersCol
          .find({ _id: { $in: idList } }, { projection: { password: 0, passwordHash: 0 } })
          .toArray()
      : [];

  const userMap = new Map(users.map((u) => [String(u._id), serializeUserBrief(u)]));

  return rawDocs.map((doc) => {
    const teacherObj = userMap.get(String(doc.teacherId)) || null;
    const rawIds = Array.isArray(doc.studentIds) ? doc.studentIds.map((s) => String(s)) : [];
    const students = rawIds
      .map((sid) => userMap.get(sid))
      .filter((st) => Boolean(st) && (st.status || "active") === "active");

    return {
      ...doc,
      _id: String(doc._id),
      id: String(doc._id),
      teacherId: String(doc.teacherId || ""),
      teacherName: teacherObj?.name || doc.teacherName || "নির্ধারিত উস্তাদ",
      teacherEmail: teacherObj?.email || doc.teacherEmail || "",
      teacher: teacherObj,
      studentIds: students.map((st) => st._id),
      students,
    };
  });
}

async function listAssignments(req, res) {
  try {
    const { type, teacherId, studentId } = req.query || {};
    const query = { status: { $ne: "deleted" } };
    if (type === "batch" || type === "one_to_one") query.type = type;

    const role = String(req.user?.role || "").toLowerCase();
    if (role === "admin" || role === "super_admin") {
      if (teacherId) query.teacherId = String(teacherId);
      if (studentId) query.studentIds = String(studentId);
    } else if (role === "teacher") {
      const teacherOr = [{ teacherId: String(req.user.id) }];
      if (req.user.teacherId) {
        teacherOr.push({ teacherId: String(req.user.teacherId) });
      }
      if (req.user.email) {
        teacherOr.push({ teacherEmail: String(req.user.email).toLowerCase().trim() });
      }
      query.$or = teacherOr;
    } else if (role === "student") {
      query.studentIds = String(req.user.id);
    } else {
      return res.json({ success: true, assignments: [] });
    }

    const col = getTeacherStudentAssignmentsCollection();
    const rawDocs = await col.find(query).sort({ createdAt: -1 }).toArray();
    const assignments = await enrichAssignments(rawDocs);

    return res.json({ success: true, assignments });
  } catch (error) {
    console.error("GET /api/teacher-student-assignments error:", error);
    return res.status(500).json({
      success: false,
      message: "ব্যাচ ও শিক্ষক অ্যাসাইনমেন্ট লোড করতে ত্রুটি হয়েছে।",
    });
  }
}

async function createAssignment(req, res) {
  try {
    const body = req.body || {};
    const type = body.type === "one_to_one" ? "one_to_one" : "batch";
    const teacherId = String(body.teacherId || "").trim();
    const name = String(body.name || "").trim();
    const courseTitle = String(body.courseTitle || "").trim();
    const schedule = String(body.schedule || "").trim();

    let rawStudentIds = [];
    if (Array.isArray(body.studentIds)) rawStudentIds = body.studentIds;
    else if (body.studentId) rawStudentIds = [body.studentId];

    const studentIds = Array.from(
      new Set(rawStudentIds.map((id) => String(id || "").trim()).filter(Boolean))
    );

    if (!teacherId) {
      return res.status(400).json({ success: false, message: "একজন শিক্ষক নির্বাচন করা আবশ্যক।" });
    }
    if (type === "batch" && !name) {
      return res.status(400).json({ success: false, message: "ব্যাচের নাম প্রদান করা আবশ্যক।" });
    }
    if (type === "one_to_one" && studentIds.length !== 1) {
      return res.status(400).json({
        success: false,
        message: "ওয়ান টু ওয়ান পেয়ারিংয়ের জন্য ঠিক একজন শিক্ষার্থী নির্বাচন করুন।",
      });
    }

    const usersCol = getUsersCollection();
    const tQuery = ObjectId.isValid(teacherId) ? { _id: new ObjectId(teacherId) } : { _id: teacherId };
    const teacherDoc = await usersCol.findOne(tQuery, {
      projection: { password: 0, passwordHash: 0 },
    });
    if (!teacherDoc) {
      return res.status(404).json({ success: false, message: "নির্বাচিত শিক্ষককে খুঁজে পাওয়া যায়নি।" });
    }

    const canonicalTeacherId = String(teacherDoc._id);
    let canonicalStudentIds = [];
    if (studentIds.length > 0) {
      const studentDocs = await usersCol
        .find({ _id: { $in: toIdFilters(studentIds) } }, { projection: { _id: 1 } })
        .toArray();
      canonicalStudentIds = studentDocs.map((s) => String(s._id));
      if (type === "one_to_one" && canonicalStudentIds.length !== 1) {
        return res.status(404).json({ success: false, message: "নির্বাচিত শিক্ষার্থীকে খুঁজে পাওয়া যায়নি।" });
      }
    }

    const col = getTeacherStudentAssignmentsCollection();
    if (type === "one_to_one") {
      const existingPair = await col.findOne({
        type: "one_to_one",
        status: { $ne: "deleted" },
        teacherId: canonicalTeacherId,
        studentIds: canonicalStudentIds[0],
      });
      if (existingPair) {
        return res.status(409).json({
          success: false,
          message: "এই শিক্ষক ও শিক্ষার্থীর মধ্যে ইতোমধ্যেই একটি ওয়ান টু ওয়ান পেয়ারিং রয়েছে।",
        });
      }
    }

    const now = new Date();
    const newDoc = {
      type,
      name: type === "batch" ? name : name || "ওয়ান টু ওয়ান ক্লাস",
      courseTitle,
      schedule,
      teacherId: canonicalTeacherId,
      teacherName: teacherDoc.name || "",
      teacherEmail: String(teacherDoc.email || "").toLowerCase().trim(),
      studentIds: canonicalStudentIds,
      status: "active",
      createdBy: String(req.user?.id || ""),
      createdByEmail: req.user?.email || "",
      createdAt: now,
      updatedAt: now,
    };

    const insertRes = await col.insertOne(newDoc);
    if (canonicalStudentIds.length > 0) {
      await grantManyAssignmentMessaging(canonicalTeacherId, canonicalStudentIds, req.user);
    }

    const [enriched] = await enrichAssignments([{ ...newDoc, _id: insertRes.insertedId }]);

    return res.status(201).json({
      success: true,
      message:
        type === "batch"
          ? "ব্যাচ তৈরি হয়েছে এবং শিক্ষার্থী-শিক্ষক স্বয়ংক্রিয় মেসেজিং চালু করা হয়েছে।"
          : "ওয়ান টু ওয়ান শিক্ষক-শিক্ষার্থী পেয়ারিং সম্পন্ন হয়েছে এবং সরাসরি মেসেজিং চালু করা হয়েছে।",
      assignment: enriched,
    });
  } catch (error) {
    console.error("POST /api/teacher-student-assignments error:", error);
    return res.status(500).json({
      success: false,
      message: "অ্যাসাইনমেন্ট সংরক্ষণ করতে অভ্যন্তরীণ ত্রুটি হয়েছে।",
    });
  }
}

async function updateAssignment(req, res) {
  try {
    const { id } = req.params;
    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    const col = getTeacherStudentAssignmentsCollection();
    const existing = await col.findOne(query);
    if (!existing) {
      return res.status(404).json({ success: false, message: "ব্যাচ বা পেয়ারিং খুঁজে পাওয়া যায়নি।" });
    }

    const body = req.body || {};
    const usersCol = getUsersCollection();

    const oldTeacherId = String(existing.teacherId || "");
    const oldStudentIds = Array.isArray(existing.studentIds)
      ? existing.studentIds.map((s) => String(s))
      : [];

    let nextTeacherId = oldTeacherId;
    let nextTeacherName = existing.teacherName || "";
    let nextTeacherEmail = existing.teacherEmail || "";

    if (body.teacherId && String(body.teacherId).trim() !== oldTeacherId) {
      const tIdRaw = String(body.teacherId).trim();
      const tQuery = ObjectId.isValid(tIdRaw) ? { _id: new ObjectId(tIdRaw) } : { _id: tIdRaw };
      const teacherDoc = await usersCol.findOne(tQuery, {
        projection: { password: 0, passwordHash: 0 },
      });
      if (!teacherDoc) {
        return res.status(404).json({ success: false, message: "নির্বাচিত শিক্ষককে খুঁজে পাওয়া যায়নি।" });
      }
      nextTeacherId = String(teacherDoc._id);
      nextTeacherName = teacherDoc.name || "";
      nextTeacherEmail = String(teacherDoc.email || "").toLowerCase().trim();
    }

    let nextStudentIds = [...oldStudentIds];
    if (Array.isArray(body.studentIds)) {
      nextStudentIds = Array.from(
        new Set(body.studentIds.map((s) => String(s || "").trim()).filter(Boolean))
      );
    } else if (body.studentId && existing.type === "one_to_one") {
      nextStudentIds = [String(body.studentId).trim()];
    }

    if (body.addStudentId) {
      const addId = String(body.addStudentId).trim();
      if (addId && !nextStudentIds.includes(addId)) nextStudentIds.push(addId);
    }
    if (body.removeStudentId) {
      const removeId = String(body.removeStudentId).trim();
      nextStudentIds = nextStudentIds.filter((s) => s !== removeId);
    }

    if (nextStudentIds.length > 0) {
      const validStudents = await usersCol
        .find({ _id: { $in: toIdFilters(nextStudentIds) } }, { projection: { _id: 1 } })
        .toArray();
      nextStudentIds = Array.from(new Set(validStudents.map((s) => String(s._id))));
    }

    if (existing.type === "one_to_one" && nextStudentIds.length !== 1) {
      return res.status(400).json({
        success: false,
        message: "ওয়ান টু ওয়ান পেয়ারিংয়ে ঠিক একজন শিক্ষার্থী থাকতে হবে।",
      });
    }

    const updateSet = {
      teacherId: nextTeacherId,
      teacherName: nextTeacherName,
      teacherEmail: nextTeacherEmail,
      studentIds: nextStudentIds,
      updatedAt: new Date(),
    };
    if (typeof body.name === "string" && body.name.trim()) updateSet.name = body.name.trim();
    if (typeof body.courseTitle === "string") updateSet.courseTitle = body.courseTitle.trim();
    if (typeof body.schedule === "string") updateSet.schedule = body.schedule.trim();

    await col.updateOne(query, { $set: updateSet });

    if (nextStudentIds.length > 0) {
      await grantManyAssignmentMessaging(nextTeacherId, nextStudentIds, req.user);
    }

    const nextPairSet = new Set(nextStudentIds.map((sid) => `${nextTeacherId}::${sid}`));
    const removedPairs = oldStudentIds
      .map((sid) => ({ tId: oldTeacherId, sId: sid }))
      .filter(({ tId, sId }) => !nextPairSet.has(`${tId}::${sId}`));

    await Promise.all(
      removedPairs.map(({ tId, sId }) => revokeAssignmentMessagingIfUnused(tId, sId))
    );

    const updatedDoc = await col.findOne(query);
    const [enriched] = await enrichAssignments([updatedDoc]);

    return res.json({
      success: true,
      message: "ব্যাচ/পেয়ারিং সফলভাবে হালনাগাদ করা হয়েছে এবং মেসেজিং অ্যাক্সেস সিঙ্ক হয়েছে।",
      assignment: enriched,
    });
  } catch (error) {
    console.error("PATCH /api/teacher-student-assignments/:id error:", error);
    return res.status(500).json({ success: false, message: "হালনাগাদ করতে ত্রুটি হয়েছে।" });
  }
}

async function deleteAssignment(req, res) {
  try {
    const { id } = req.params;
    const query = ObjectId.isValid(id) ? { _id: new ObjectId(id) } : { _id: id };
    const col = getTeacherStudentAssignmentsCollection();
    const existing = await col.findOne(query);
    if (!existing) {
      return res.status(404).json({ success: false, message: "ব্যাচ বা পেয়ারিং খুঁজে পাওয়া যায়নি।" });
    }

    await col.deleteOne(query);
    await revokeManyAssignmentMessagingIfUnused(existing.teacherId, existing.studentIds || []);

    return res.json({
      success: true,
      message: "ব্যাচ/পেয়ারিং সফলভাবে মুছে ফেলা হয়েছে এবং প্রযোজ্য মেসেজিং অনুমতি হালনাগাদ হয়েছে।",
    });
  } catch (error) {
    console.error("DELETE /api/teacher-student-assignments/:id error:", error);
    return res.status(500).json({ success: false, message: "মুছে ফেলতে অভ্যন্তরীণ ত্রুটি হয়েছে।" });
  }
}

module.exports = {
  listAssignments,
  createAssignment,
  updateAssignment,
  deleteAssignment,
};
