const { ObjectId } = require("mongodb");
const { getNoticesCollection } = require("../config/db");
const { BRANDING } = require("../config/branding");
const { recordAuditLog } = require("../services/auditLog.service");

const VALID_AUDIENCES = ["all", "teachers", "students", "individual"];
const VALID_PRIORITIES = ["normal", "urgent"];
const VALID_REACTIONS = ["acknowledged", "👍", "✅"];

function buildUserIdentity(user) {
  return {
    userId: String(user?.id || user?._id || user?.email || "").trim(),
    name: String(user?.name || user?.email || "ব্যবহারকারী").trim(),
    email: String(user?.email || "").trim().toLowerCase(),
    role: String(user?.role || "student").trim().toLowerCase(),
  };
}

function isSameUserEntry(entry, identity) {
  if (!entry || !identity) return false;
  if (typeof entry === "string") {
    return (
      (identity.userId && entry === identity.userId) ||
      (identity.email && entry.toLowerCase() === identity.email)
    );
  }
  const entryId = String(entry.userId || "").trim();
  const entryEmail = String(entry.email || "").trim().toLowerCase();
  if (identity.userId && entryId && entryId === identity.userId) return true;
  if (identity.email && entryEmail && entryEmail === identity.email) return true;
  return false;
}

function buildRoleVisibilityQuery(role, identity = null) {
  const normalizedRole = String(role || "").toLowerCase();
  if (normalizedRole === "admin" || normalizedRole === "super_admin") {
    return {};
  }

  const baseAudiences =
    normalizedRole === "teacher" ? ["all", "teachers"] : ["all", "students"];

  const personalOr = [];
  if (identity?.userId) personalOr.push({ targetUserIds: identity.userId });
  if (identity?.email) personalOr.push({ targetUserEmails: identity.email });

  if (personalOr.length > 0) {
    return {
      $or: [
        { targetAudience: { $in: baseAudiences } },
        { targetAudience: "individual", $or: personalOr },
      ],
    };
  }

  return { targetAudience: { $in: baseAudiences } };
}

function normalizeReadBy(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .map((item) => {
      if (!item) return null;
      if (typeof item === "string") {
        return {
          userId: item,
          name: "ব্যবহারকারী",
          email: "",
          role: "student",
          readAt: null,
        };
      }
      return {
        userId: String(item.userId || "").trim(),
        name: String(item.name || item.email || "ব্যবহারকারী").trim(),
        email: String(item.email || "").trim().toLowerCase(),
        role: String(item.role || "student").trim().toLowerCase(),
        readAt: item.readAt ? new Date(item.readAt).toISOString() : null,
      };
    })
    .filter(Boolean);
}

function normalizeAcknowledgements(rawList) {
  if (!Array.isArray(rawList)) return [];
  return rawList
    .map((item) => {
      if (!item) return null;
      return {
        userId: String(item.userId || "").trim(),
        name: String(item.name || item.email || "ব্যবহারকারী").trim(),
        email: String(item.email || "").trim().toLowerCase(),
        role: String(item.role || "student").trim().toLowerCase(),
        reaction: VALID_REACTIONS.includes(item.reaction) ? item.reaction : "acknowledged",
        timestamp: item.timestamp ? new Date(item.timestamp).toISOString() : null,
      };
    })
    .filter(Boolean);
}

function normalizeNotice(doc, currentUser = null) {
  if (!doc) return null;
  const id = String(doc._id || doc.id || "");
  const identity = currentUser ? buildUserIdentity(currentUser) : null;

  const readBy = normalizeReadBy(doc.readBy);
  const acknowledgements = normalizeAcknowledgements(doc.acknowledgements);
  const isReadByMe = identity ? readBy.some((r) => isSameUserEntry(r, identity)) : false;
  const myAckEntry = identity
    ? acknowledgements.find((a) => isSameUserEntry(a, identity)) || null
    : null;

  const createdYear = doc.createdAt ? new Date(doc.createdAt).getFullYear() : new Date().getFullYear();
  const fallbackMemo = `QN/${createdYear}/${id.slice(-4).toUpperCase()}`;

  return {
    _id: id,
    id,
    memoNo: String(doc.memoNo || "").trim() || fallbackMemo,
    title: String(doc.title || "").trim(),
    subject: String(doc.subject || doc.title || "").trim(),
    description: String(doc.description || "").trim(),
    targetAudience: VALID_AUDIENCES.includes(doc.targetAudience) ? doc.targetAudience : "all",
    targetUserIds: Array.isArray(doc.targetUserIds) ? doc.targetUserIds : [],
    targetUserEmails: Array.isArray(doc.targetUserEmails) ? doc.targetUserEmails : [],
    targetStudentSummary: doc.targetStudentSummary || "",
    dispatchChannel: doc.dispatchChannel || "in_app",
    priority: VALID_PRIORITIES.includes(doc.priority) ? doc.priority : "normal",
    attachmentUrl: String(doc.attachmentUrl || "").trim(),
    publishedBy: doc.publishedBy || "প্রশাসন",
    publishedByEmail: doc.publishedByEmail || "",
    signatoryName: String(doc.signatoryName || "").trim(),
    signatoryTitle: String(doc.signatoryTitle || "").trim(),
    readBy,
    readByIds: readBy.map((r) => r.userId).filter(Boolean),
    readCount: readBy.length,
    acknowledgements,
    ackCount: acknowledgements.length,
    isReadByMe,
    myAcknowledgement: myAckEntry,
    createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : null,
    updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : null,
  };
}

// GET /api/notices — Role-filtered notices (Authenticated)
async function getNotices(req, res) {
  try {
    const col = getNoticesCollection();
    const role = String(req.user?.role || "").toLowerCase();
    const isAdmin = role === "admin" || role === "super_admin";
    const identity = buildUserIdentity(req.user);

    const visibilityQuery = buildRoleVisibilityQuery(role, identity);
    const andConditions = [];
    if (Object.keys(visibilityQuery).length > 0) {
      andConditions.push(visibilityQuery);
    }

    if (isAdmin) {
      const audienceFilter = String(req.query?.audience || "").toLowerCase().trim();
      if (audienceFilter && audienceFilter !== "all_filter" && VALID_AUDIENCES.includes(audienceFilter)) {
        andConditions.push({ targetAudience: audienceFilter });
      }
    }

    const priorityFilter = String(req.query?.priority || "").toLowerCase().trim();
    if (priorityFilter && VALID_PRIORITIES.includes(priorityFilter)) {
      andConditions.push({ priority: priorityFilter });
    }

    const search = String(req.query?.search || "").trim();
    if (search) {
      const rx = { $regex: search, $options: "i" };
      andConditions.push({ $or: [{ title: rx }, { description: rx }, { memoNo: rx }] });
    }

    const query =
      andConditions.length === 0
        ? {}
        : andConditions.length === 1
        ? andConditions[0]
        : { $and: andConditions };

    const docs = await col.find(query).sort({ createdAt: -1 }).toArray();
    const notices = docs.map((d) => normalizeNotice(d, req.user));
    const unreadCount = notices.filter((n) => !n.isReadByMe).length;

    return res.json({
      success: true,
      count: notices.length,
      unreadCount,
      notices,
    });
  } catch (error) {
    console.error("GET /api/notices error:", error);
    return res.status(500).json({
      success: false,
      count: 0,
      unreadCount: 0,
      notices: [],
      message: "নোটিশ তালিকা লোড করতে সমস্যা হয়েছে।",
    });
  }
}

// GET /api/notices/unread-count — Lightweight unread counter for sidebar/header badge
async function getUnreadNoticeCount(req, res) {
  try {
    const col = getNoticesCollection();
    const role = String(req.user?.role || "").toLowerCase();
    const identity = buildUserIdentity(req.user);

    const query = buildRoleVisibilityQuery(role, identity);
    const docs = await col
      .find(query, { projection: { _id: 1, readBy: 1 } })
      .toArray();

    let unreadCount = 0;
    for (const doc of docs) {
      const list = Array.isArray(doc.readBy) ? doc.readBy : [];
      const hasRead = list.some((entry) => isSameUserEntry(entry, identity));
      if (!hasRead) unreadCount += 1;
    }

    return res.json({
      success: true,
      unreadCount,
      total: docs.length,
    });
  } catch (error) {
    console.error("GET /api/notices/unread-count error:", error);
    return res.status(500).json({
      success: false,
      unreadCount: 0,
      message: "অপঠিত নোটিশ গণনা করতে সমস্যা হয়েছে।",
    });
  }
}

// POST /api/notices — Create notice (Admin / Super Admin)
async function createNotice(req, res) {
  try {
    const col = getNoticesCollection();
    const body = req.body || {};

    const title = String(body.title || "").trim();
    const description = String(body.description || "").trim();
    const targetAudience = VALID_AUDIENCES.includes(body.targetAudience)
      ? body.targetAudience
      : "all";
    const priority = VALID_PRIORITIES.includes(body.priority) ? body.priority : "normal";
    const attachmentUrl = String(body.attachmentUrl || "").trim();
    const signatoryName = String(body.signatoryName || "").trim();
    const signatoryTitle = String(body.signatoryTitle || "").trim();

    if (!title) {
      return res.status(400).json({ success: false, message: "নোটিশের শিরোনাম আবশ্যক।" });
    }
    if (!description) {
      return res.status(400).json({ success: false, message: "নোটিশের বিস্তারিত বিবরণ আবশ্যক।" });
    }

    const now = new Date();
    const year = now.getFullYear();
    let memoNo = String(body.memoNo || "").trim();
    if (!memoNo) {
      const totalCount = await col.countDocuments();
      const seq = String(totalCount + 1).padStart(3, "0");
      const prefix = BRANDING.shortEn ? BRANDING.shortEn.slice(0, 2).toUpperCase() : "QN";
      memoNo = `${prefix}/${year}/নোটিশ-${seq}`;
    }

    const publisherIdentity = buildUserIdentity(req.user);

    const noticeDoc = {
      memoNo,
      title,
      subject: String(body.subject || title).trim(),
      description,
      targetAudience,
      priority,
      attachmentUrl,
      publishedBy: req.user?.name || req.user?.email || "প্রশাসন",
      publishedByEmail: req.user?.email || "",
      signatoryName,
      signatoryTitle,
      readBy: [
        {
          ...publisherIdentity,
          readAt: now,
        },
      ],
      acknowledgements: [],
      createdAt: now,
      updatedAt: now,
    };

    const result = await col.insertOne(noticeDoc);
    const created = normalizeNotice({ ...noticeDoc, _id: result.insertedId }, req.user);

    await recordAuditLog({
      actor: req.user,
      action: "NOTICE_PUBLISHED",
      target: { type: "notice", id: created._id, name: created.title },
      details: { targetAudience, priority, memoNo },
      ip: req.ip,
    }).catch(() => {});

    return res.status(201).json({
      success: true,
      message: "নোটিশ সফলভাবে প্রকাশিত হয়েছে!",
      notice: created,
    });
  } catch (error) {
    console.error("POST /api/notices error:", error);
    return res.status(500).json({
      success: false,
      message: "নোটিশ প্রকাশ করতে সমস্যা হয়েছে।",
    });
  }
}

// POST /api/notices/:id/read — Mark a single notice as read by current user
async function markNoticeRead(req, res) {
  try {
    const col = getNoticesCollection();
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "অবৈধ নোটিশ আইডি।" });
    }

    const filter = { _id: new ObjectId(id) };
    const existing = await col.findOne(filter);
    if (!existing) {
      return res.status(404).json({ success: false, message: "নোটিশটি খুঁজে পাওয়া যায়নি।" });
    }

    const identity = buildUserIdentity(req.user);
    const existingReads = Array.isArray(existing.readBy) ? existing.readBy : [];
    const alreadyRead = existingReads.some((entry) => isSameUserEntry(entry, identity));

    if (!alreadyRead) {
      await col.updateOne(filter, {
        $push: {
          readBy: {
            ...identity,
            readAt: new Date(),
          },
        },
      });
    }

    const updated = await col.findOne(filter);
    return res.json({
      success: true,
      notice: normalizeNotice(updated, req.user),
    });
  } catch (error) {
    console.error("POST /api/notices/:id/read error:", error);
    return res.status(500).json({
      success: false,
      message: "নোটিশ পঠিত হিসেবে চিহ্নিত করতে সমস্যা হয়েছে।",
    });
  }
}

// POST /api/notices/mark-all-read — Mark all role-visible notices as read
async function markAllNoticesRead(req, res) {
  try {
    const col = getNoticesCollection();
    const role = String(req.user?.role || "").toLowerCase();
    const identity = buildUserIdentity(req.user);
    const query = buildRoleVisibilityQuery(role, identity);

    const docs = await col.find(query, { projection: { _id: 1, readBy: 1 } }).toArray();
    const now = new Date();
    const unreadIds = [];

    for (const doc of docs) {
      const list = Array.isArray(doc.readBy) ? doc.readBy : [];
      if (!list.some((entry) => isSameUserEntry(entry, identity))) {
        unreadIds.push(doc._id);
      }
    }

    if (unreadIds.length > 0) {
      await col.updateMany(
        { _id: { $in: unreadIds } },
        {
          $push: {
            readBy: {
              ...identity,
              readAt: now,
            },
          },
        }
      );
    }

    return res.json({
      success: true,
      markedCount: unreadIds.length,
      unreadCount: 0,
      message: "সকল নোটিশ পঠিত হিসেবে চিহ্নিত করা হয়েছে।",
    });
  } catch (error) {
    console.error("POST /api/notices/mark-all-read error:", error);
    return res.status(500).json({
      success: false,
      message: "সকল নোটিশ পঠিত চিহ্নিত করতে সমস্যা হয়েছে।",
    });
  }
}

// POST /api/notices/:id/acknowledge — Acknowledge or react to a notice
async function acknowledgeNotice(req, res) {
  try {
    const col = getNoticesCollection();
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "অবৈধ নোটিশ আইডি।" });
    }

    const rawReaction = String(req.body?.reaction || "acknowledged").trim();
    const reaction = VALID_REACTIONS.includes(rawReaction) ? rawReaction : "acknowledged";

    const filter = { _id: new ObjectId(id) };
    const existing = await col.findOne(filter);
    if (!existing) {
      return res.status(404).json({ success: false, message: "নোটিশটি খুঁজে পাওয়া যায়নি।" });
    }

    const identity = buildUserIdentity(req.user);
    const now = new Date();

    const existingReads = normalizeReadBy(existing.readBy);
    const hasRead = existingReads.some((entry) => isSameUserEntry(entry, identity));
    const nextReads = hasRead
      ? existingReads
      : [...existingReads, { ...identity, readAt: now }];

    const existingAcks = normalizeAcknowledgements(existing.acknowledgements);
    const filteredAcks = existingAcks.filter((entry) => !isSameUserEntry(entry, identity));
    const nextAcks = [
      ...filteredAcks,
      {
        ...identity,
        reaction,
        timestamp: now,
      },
    ];

    await col.updateOne(filter, {
      $set: {
        readBy: nextReads,
        acknowledgements: nextAcks,
      },
    });

    const updated = await col.findOne(filter);
    return res.json({
      success: true,
      message: "নোটিশটি আপনার স্বীকৃতিসহ সংরক্ষিত হয়েছে!",
      notice: normalizeNotice(updated, req.user),
    });
  } catch (error) {
    console.error("POST /api/notices/:id/acknowledge error:", error);
    return res.status(500).json({
      success: false,
      message: "স্বীকৃতি সংরক্ষণ করতে সমস্যা হয়েছে।",
    });
  }
}

// PATCH /api/notices/:id — Update notice (Admin / Super Admin)
async function updateNotice(req, res) {
  try {
    const col = getNoticesCollection();
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "অবৈধ নোটিশ আইডি।" });
    }

    const body = req.body || {};
    const patch = { updatedAt: new Date() };
    if (body.title !== undefined) {
      const t = String(body.title).trim();
      if (!t) return res.status(400).json({ success: false, message: "নোটিশের শিরোনাম খালি রাখা যাবে না।" });
      patch.title = t;
      patch.subject = String(body.subject || t).trim();
    }
    if (body.description !== undefined) {
      const d = String(body.description).trim();
      if (!d) return res.status(400).json({ success: false, message: "নোটিশের বিবরণ খালি রাখা যাবে না।" });
      patch.description = d;
    }
    if (VALID_AUDIENCES.includes(body.targetAudience)) {
      patch.targetAudience = body.targetAudience;
    }
    if (VALID_PRIORITIES.includes(body.priority)) {
      patch.priority = body.priority;
    }
    if (body.attachmentUrl !== undefined) {
      patch.attachmentUrl = String(body.attachmentUrl || "").trim();
    }
    if (body.memoNo !== undefined) {
      const m = String(body.memoNo || "").trim();
      if (m) patch.memoNo = m;
    }
    if (body.signatoryName !== undefined) {
      patch.signatoryName = String(body.signatoryName || "").trim();
    }
    if (body.signatoryTitle !== undefined) {
      patch.signatoryTitle = String(body.signatoryTitle || "").trim();
    }

    const filter = { _id: new ObjectId(id) };
    const result = await col.updateOne(filter, { $set: patch });
    if (result.matchedCount === 0) {
      return res.status(404).json({ success: false, message: "নোটিশটি খুঁজে পাওয়া যায়নি।" });
    }

    const updated = await col.findOne(filter);
    return res.json({
      success: true,
      message: "নোটিশ সফলভাবে হালনাগাদ হয়েছে।",
      notice: normalizeNotice(updated, req.user),
    });
  } catch (error) {
    console.error("PATCH /api/notices/:id error:", error);
    return res.status(500).json({
      success: false,
      message: "নোটিশ হালনাগাদ করতে সমস্যা হয়েছে।",
    });
  }
}

// DELETE /api/notices/:id — Delete notice (Admin / Super Admin)
async function deleteNotice(req, res) {
  try {
    const col = getNoticesCollection();
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "অবৈধ নোটিশ আইডি।" });
    }

    const filter = { _id: new ObjectId(id) };
    const existing = await col.findOne(filter);
    if (!existing) {
      return res.status(404).json({ success: false, message: "নোটিশটি খুঁজে পাওয়া যায়নি।" });
    }

    await col.deleteOne(filter);

    await recordAuditLog({
      actor: req.user,
      action: "NOTICE_DELETED",
      target: { type: "notice", id, name: existing.title },
      details: { targetAudience: existing.targetAudience },
      ip: req.ip,
    }).catch(() => {});

    return res.json({
      success: true,
      message: "নোটিশটি মুছে ফেলা হয়েছে।",
    });
  } catch (error) {
    console.error("DELETE /api/notices/:id error:", error);
    return res.status(500).json({
      success: false,
      message: "নোটিশ মুছতে সমস্যা হয়েছে।",
    });
  }
}

module.exports = {
  getNotices,
  getUnreadNoticeCount,
  createNotice,
  markNoticeRead,
  markAllNoticesRead,
  acknowledgeNotice,
  updateNotice,
  deleteNotice,
};
