const { getSystemSettingsCollection } = require("../config/db");
const { BRANDING } = require("../config/branding");
const { recordAuditLog } = require("../services/auditLog.service");

const LEAVE_POLICY_KEY = "leave_policy";
const VALID_CATEGORIES = ["notice", "emergency", "substitute", "approval", "quota", "late", "general"];
const VALID_TONES = ["blue", "rose", "emerald", "amber"];

function buildDefaultLeavePolicy() {
  return {
    key: LEAVE_POLICY_KEY,
    headingBn: `${BRANDING.nameBn} — শিক্ষক ছুটির প্রাতিষ্ঠানিক নীতিমালা`,
    introBn:
      "আমাদের ইনস্টিটিউটের বিশ্বব্যাপী শিক্ষার্থীদের নিয়মিত পাঠদান ও পাঠ্যক্রমের ধারাবাহিকতা বজায় রাখতে সম্মানিত শিক্ষকবৃন্দকে নিম্নলিখিত নীতিমালা অনুসরণের অনুরোধ করা হচ্ছে:",
    limits: {
      advanceNoticeDays: 7,
      maxMonthlyCasualLeave: 2,
      maxYearlyCasualLeave: 12,
      maxYearlyMedicalLeave: 10,
      allowEmergencyLeave: true,
      lateArrivalRuleBn:
        "নির্ধারিত ক্লাস শুরুর ১৫ মিনিট পর উপস্থিত হলে বিলম্ব (Late) হিসেবে গণ্য হবে; মাসে ৩টি বিলম্ব হলে ০.৫ দিন ছুটি হিসেবে সমন্বয় করা হবে।",
      halfDayRuleBn:
        "অর্ধদিবস ছুটির ক্ষেত্রে ক্লাস শুরুর ন্যূনতম ২ ঘণ্টা পূর্বে প্রশাসন ও সংশ্লিষ্ট শিক্ষার্থীকে অবহিত করতে হবে।",
    },
    rules: [
      {
        id: "rule-notice",
        order: 1,
        title: "৭ দিনের অগ্রিম নোটিশ নীতি",
        description:
          "যেকোনো পূর্বপরিকল্পিত বা সাধারণ ছুটির আবেদন ছুটি শুরুর ন্যূনতম ৭ দিন পূর্বে জমা দিতে হবে। এতে শিক্ষার্থীদের নোটিশ ও ক্লাস রুটিন সমন্বয় সহজ হয়।",
        category: "notice",
        tone: "blue",
        isActive: true,
      },
      {
        id: "rule-emergency",
        order: 2,
        title: "জরুরি ছুটির ব্যতিক্রম",
        description:
          "আকস্মিক গুরুতর অসুস্থতা, পরিবারের জরুরি সংকট বা দুর্ঘটনার ক্ষেত্রে জরুরি ছুটি প্রযোজ্য। এক্ষেত্রে উপযুক্ত কারণ উল্লেখ করতে হবে।",
        category: "emergency",
        tone: "rose",
        isActive: true,
      },
      {
        id: "rule-substitute",
        order: 3,
        title: "বিকল্প/বদলি শিক্ষক ব্যবস্থা",
        description:
          "ছুটিকালীন সময়ে শিক্ষার্থীদের ক্লাস যাতে বন্ধ না থাকে, সেজন্য সম্ভব হলে সহকর্মী শিক্ষকের সাথে আলোচনা সাপেক্ষে বদলি শিক্ষকের নাম প্রস্তাব করুন।",
        category: "substitute",
        tone: "blue",
        isActive: true,
      },
      {
        id: "rule-approval",
        order: 4,
        title: "প্রশাসনিক অনুমোদন ও ট্র্যাকিং",
        description:
          "ছুটির আবেদন সাবমিট করার পর প্রশাসন তা পর্যালোচনা করে সিদ্ধান্ত জানাবে। অনুমোদিত হলে ড্যাশবোর্ডে স্ট্যাটাস 'অনুমোদিত' প্রদর্শিত হবে।",
        category: "approval",
        tone: "emerald",
        isActive: true,
      },
    ],
  };
}

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

function normalizeRule(rule, idx) {
  const title = String(rule?.title || "").trim();
  const description = String(rule?.description || "").trim();
  if (!title && !description) return null;

  const rawId = String(rule?.id || "").trim();
  const id = rawId || `rule-${Date.now()}-${idx + 1}`;
  const category = VALID_CATEGORIES.includes(rule?.category) ? rule.category : "general";
  const tone = VALID_TONES.includes(rule?.tone) ? rule.tone : "blue";

  return {
    id,
    order: idx + 1,
    title: title || `নীতিমালা #${idx + 1}`,
    description,
    category,
    tone,
    isActive: rule?.isActive !== false,
  };
}

function normalizeLeavePolicyDoc(doc) {
  const defaults = buildDefaultLeavePolicy();
  const rawLimits = doc?.limits || {};

  const rawRules = Array.isArray(doc?.rules) ? doc.rules : defaults.rules;
  const normalizedRules = rawRules
    .slice()
    .sort((a, b) => (Number(a?.order) || 0) - (Number(b?.order) || 0))
    .map((rule, idx) => normalizeRule(rule, idx))
    .filter(Boolean);

  return {
    _id: doc?._id ? String(doc._id) : LEAVE_POLICY_KEY,
    key: LEAVE_POLICY_KEY,
    headingBn: String(doc?.headingBn || defaults.headingBn).trim() || defaults.headingBn,
    introBn: String(doc?.introBn ?? defaults.introBn).trim(),
    limits: {
      advanceNoticeDays: clampInt(rawLimits.advanceNoticeDays, 0, 60, defaults.limits.advanceNoticeDays),
      maxMonthlyCasualLeave: clampInt(
        rawLimits.maxMonthlyCasualLeave,
        0,
        31,
        defaults.limits.maxMonthlyCasualLeave
      ),
      maxYearlyCasualLeave: clampInt(
        rawLimits.maxYearlyCasualLeave,
        0,
        365,
        defaults.limits.maxYearlyCasualLeave
      ),
      maxYearlyMedicalLeave: clampInt(
        rawLimits.maxYearlyMedicalLeave,
        0,
        365,
        defaults.limits.maxYearlyMedicalLeave
      ),
      allowEmergencyLeave:
        typeof rawLimits.allowEmergencyLeave === "boolean"
          ? rawLimits.allowEmergencyLeave
          : defaults.limits.allowEmergencyLeave,
      lateArrivalRuleBn: String(
        rawLimits.lateArrivalRuleBn ?? defaults.limits.lateArrivalRuleBn
      ).trim(),
      halfDayRuleBn: String(rawLimits.halfDayRuleBn ?? defaults.limits.halfDayRuleBn).trim(),
    },
    rules: normalizedRules,
    updatedBy: doc?.updatedBy || null,
    createdAt: doc?.createdAt ? new Date(doc.createdAt).toISOString() : null,
    updatedAt: doc?.updatedAt ? new Date(doc.updatedAt).toISOString() : null,
  };
}

/**
 * Retrieves the active leave policy document from MongoDB `system_settings`.
 * Auto-seeds the default document if it does not exist yet.
 */
async function getActiveLeavePolicy() {
  try {
    const col = getSystemSettingsCollection();
    let existing = await col.findOne({ key: LEAVE_POLICY_KEY });
    if (!existing) {
      const now = new Date();
      const seedDoc = {
        ...buildDefaultLeavePolicy(),
        updatedBy: null,
        createdAt: now,
        updatedAt: now,
      };
      await col.updateOne(
        { key: LEAVE_POLICY_KEY },
        { $setOnInsert: seedDoc },
        { upsert: true }
      );
      existing = await col.findOne({ key: LEAVE_POLICY_KEY });
    }
    return normalizeLeavePolicyDoc(existing);
  } catch (error) {
    console.error("getActiveLeavePolicy fallback error:", error);
    return normalizeLeavePolicyDoc(buildDefaultLeavePolicy());
  }
}

// GET /api/leave-policies — Fetch institutional leave rules (Authenticated)
async function getLeavePolicy(req, res) {
  try {
    const policy = await getActiveLeavePolicy();
    return res.json({
      success: true,
      policy,
    });
  } catch (error) {
    console.error("GET /api/leave-policies error:", error);
    return res.status(500).json({
      success: false,
      message: "ছুটির নীতিমালা লোড করতে সমস্যা হয়েছে।",
      error: error.message,
    });
  }
}

// PUT /api/leave-policies — Update leave policy limits & rules (Super Admin only)
async function updateLeavePolicy(req, res) {
  try {
    const body = req.body || {};
    const defaults = buildDefaultLeavePolicy();
    const col = getSystemSettingsCollection();

    const headingBn = String(body.headingBn || "").trim() || defaults.headingBn;
    const introBn = String(body.introBn ?? "").trim();

    const incomingLimits = body.limits || {};
    const limits = {
      advanceNoticeDays: clampInt(
        incomingLimits.advanceNoticeDays,
        0,
        60,
        defaults.limits.advanceNoticeDays
      ),
      maxMonthlyCasualLeave: clampInt(
        incomingLimits.maxMonthlyCasualLeave,
        0,
        31,
        defaults.limits.maxMonthlyCasualLeave
      ),
      maxYearlyCasualLeave: clampInt(
        incomingLimits.maxYearlyCasualLeave,
        0,
        365,
        defaults.limits.maxYearlyCasualLeave
      ),
      maxYearlyMedicalLeave: clampInt(
        incomingLimits.maxYearlyMedicalLeave,
        0,
        365,
        defaults.limits.maxYearlyMedicalLeave
      ),
      allowEmergencyLeave:
        typeof incomingLimits.allowEmergencyLeave === "boolean"
          ? incomingLimits.allowEmergencyLeave
          : defaults.limits.allowEmergencyLeave,
      lateArrivalRuleBn: String(incomingLimits.lateArrivalRuleBn ?? "").trim(),
      halfDayRuleBn: String(incomingLimits.halfDayRuleBn ?? "").trim(),
    };

    if (body.rules !== undefined && !Array.isArray(body.rules)) {
      return res.status(400).json({
        success: false,
        message: "নীতিমালার তালিকা সঠিক ফরম্যাটে নয়।",
      });
    }

    const incomingRules = Array.isArray(body.rules) ? body.rules : defaults.rules;
    const sanitizedRules = incomingRules
      .map((rule, idx) => normalizeRule(rule, idx))
      .filter(Boolean);

    const now = new Date();
    const updatedBy = {
      id: req.user?.id || "",
      name: req.user?.name || "Super Admin",
      email: req.user?.email || "",
    };

    await col.updateOne(
      { key: LEAVE_POLICY_KEY },
      {
        $set: {
          key: LEAVE_POLICY_KEY,
          headingBn,
          introBn,
          limits,
          rules: sanitizedRules,
          updatedBy,
          updatedAt: now,
        },
        $setOnInsert: {
          createdAt: now,
        },
      },
      { upsert: true }
    );

    const saved = await col.findOne({ key: LEAVE_POLICY_KEY });
    const policy = normalizeLeavePolicyDoc(saved);

    await recordAuditLog({
      actor: req.user,
      action: "LEAVE_POLICY_UPDATED",
      target: { type: "system_settings", id: LEAVE_POLICY_KEY, name: policy.headingBn },
      details: {
        advanceNoticeDays: limits.advanceNoticeDays,
        maxMonthlyCasualLeave: limits.maxMonthlyCasualLeave,
        maxYearlyCasualLeave: limits.maxYearlyCasualLeave,
        maxYearlyMedicalLeave: limits.maxYearlyMedicalLeave,
        allowEmergencyLeave: limits.allowEmergencyLeave,
        rulesCount: sanitizedRules.length,
      },
      ip: req.ip,
    }).catch(() => {});

    return res.json({
      success: true,
      message: "ছুটির প্রাতিষ্ঠানিক নীতিমালা সফলভাবে হালনাগাদ হয়েছে!",
      policy,
    });
  } catch (error) {
    console.error("PUT /api/leave-policies error:", error);
    return res.status(500).json({
      success: false,
      message: "ছুটির নীতিমালা সংরক্ষণ করতে সমস্যা হয়েছে।",
      error: error.message,
    });
  }
}

module.exports = {
  LEAVE_POLICY_KEY,
  buildDefaultLeavePolicy,
  getActiveLeavePolicy,
  getLeavePolicy,
  updateLeavePolicy,
};
