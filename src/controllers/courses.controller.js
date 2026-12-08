const { ObjectId } = require("mongodb");
const { getCoursesCollection, getEnrolledCollection } = require("../config/db");
const { recordAuditLog } = require("../services/auditLog.service");
const { getCloudinaryConfig, uploadToCloudinary } = require("../utils/cloudinary");

const DEFAULT_COURSE_IMAGE =
  "https://images.unsplash.com/photo-1609599006353-e629aaabfeae?q=80&w=600&auto=format&fit=crop";

const MAX_THUMBNAIL_BYTES = 5 * 1024 * 1024;
const MAX_THUMBNAIL_DATA_URI_LENGTH = 7.5 * 1024 * 1024;

function extractHourlyRate(doc) {
  const direct = String(doc?.hourlyRate || doc?.hourlyFee || "").trim();
  if (direct) {
    return direct.includes("ঘণ্টা") || direct.toLowerCase().includes("hr") || direct.toLowerCase().includes("hour")
      ? direct
      : `${direct} / ঘণ্টা`;
  }
  const rawFee = String(doc?.fee || "").trim();
  const parenMatch = rawFee.match(/\(([^)]*(?:ঘণ্টা|hr|hour)[^)]*)\)/i);
  if (parenMatch && parenMatch[1]) {
    return parenMatch[1].replace(/\s*\/\s*/, " / ").trim();
  }
  if (/ঘণ্টা|hr|hour/i.test(rawFee)) {
    return rawFee;
  }
  return "$7 / ঘণ্টা";
}

function sanitizeModeLabel(value) {
  return String(value)
    .trim()
    .replace(/১-অন-১|১-টু-১|১\s+টু\s+১/g, "ওয়ান টু ওয়ান")
    .replace(/ওয়ান-অন-ওয়ান|ওয়ান-অন-ওয়ান|ওয়ান-টু-ওয়ান|ওয়ান-টু-ওয়ান/g, "ওয়ান টু ওয়ান")
    .replace(/1-on-1|1\s+on\s+1|1-to-1|1\s+to\s+1|one-on-one/gi, "One-to-One");
}

function normalizeCourseModes(rawModes, fallbackLabel) {
  if (Array.isArray(rawModes) && rawModes.length > 0) {
    return rawModes.map(sanitizeModeLabel).filter(Boolean);
  }
  if (typeof rawModes === "string" && rawModes.trim()) {
    return rawModes.split(",").map(sanitizeModeLabel).filter(Boolean);
  }
  if (fallbackLabel && /গ্রুপ|group/i.test(fallbackLabel)) {
    return ["ওয়ান টু ওয়ান প্রাইভেট ক্লাস", "গ্রুপ ব্যাচ"];
  }
  return ["ওয়ান টু ওয়ান প্রাইভেট ক্লাস"];
}

const COURSE_DEPARTMENTS = [
  "আকীদা ও ফালসাফা",
  "তাফসীর",
  "হাদীস",
  "ফিকহ ও উসূলে ফিকহ",
  "নাহু ও ছরফ",
  "হিফজুল কুরআন",
  "মাআনিল কুরআন / কুরআন অনুবাদ",
  "সীরাত ও ইসলামি ইতিহাস",
  "শিশুদের কুরআনিক শিক্ষা",
  "কুরআন শিক্ষা বিভাগ",
  "তাজবীদুল কুরআন বিভাগ",
  "আন্তর্জাতিক হিফজুল কুরআন বিভাগ",
  "হিফজুল কুরআন বিভাগ",
  "আরবি ভাষা ও ব্যাকরণ বিভাগ",
  "ইসলামিক স্টাডিজ ও ফিকহ বিভাগ",
];

function sanitizeDepartment(rawDept) {
  const cleaned = String(rawDept || "").trim();
  return cleaned || "কুরআন শিক্ষা বিভাগ";
}

const PUBLISHED_FILTER = {
  $or: [
    { status: "approved", isPublished: true },
    { status: { $exists: false }, isPublished: { $ne: false } },
  ],
};

function isValidObjectId(val) {
  return typeof val === "string" && /^[a-fA-F0-9]{24}$/.test(val) && ObjectId.isValid(val);
}

function toIsoString(val) {
  if (!val) return null;
  if (val instanceof Date) return val.toISOString();
  return String(val);
}

function generateSlugBase(titleEn, titleBn) {
  const source = (titleEn || titleBn || "course").toString().trim().toLowerCase();
  const ascii = source
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return ascii || `course-${Date.now()}`;
}

async function generateUniqueSlug(coursesCollection, titleEn, titleBn, providedSlug) {
  const base = providedSlug
    ? generateSlugBase(providedSlug, "")
    : generateSlugBase(titleEn, titleBn);

  let candidate = base;
  let counter = 2;
  while (await coursesCollection.findOne({ slug: candidate })) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }
  return candidate;
}

function normalizeCourse(doc) {
  if (!doc) return null;
  const id = doc._id ? doc._id.toString() : String(doc.id || "");
  const titleBn = doc.titleBn || doc.title || "অনলাইন কোর্স";
  const syllabus = Array.isArray(doc.syllabus)
    ? doc.syllabus
    : typeof doc.syllabus === "string"
    ? doc.syllabus
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const features = Array.isArray(doc.features) && doc.features.length > 0
    ? doc.features
    : [
        "৪৫ মিনিটের সরাসরি ইন্টারঅ্যাক্টিভ ওয়ান টু ওয়ান লাইভ ক্লাস",
        "অভিজ্ঞ ও আন্তর্জাতিক সনদপ্রাপ্ত উস্তাদদের তত্ত্বাবধান",
        "পুরুষ ও মহিলা শিক্ষার্থীদের জন্য সম্পূর্ণ স্বতন্ত্র ব্যাচ",
        "কোর্স শেষে ভেরিফাইড ডিজিটাল সার্টিফিকেট",
      ];

  const status = doc.status || (doc.isPublished === false ? "pending" : "approved");
  const isPublished =
    typeof doc.isPublished === "boolean" ? doc.isPublished : status === "approved";

  return {
    _id: id,
    id,
    slug: doc.slug || id,
    titleBn,
    title: titleBn,
    titleEn: doc.titleEn || "",
    department: doc.department || doc.category || "কুরআন শিক্ষা বিভাগ",
    badge: doc.badge || "অনলাইন লাইভ • নতুন ব্যাচ",
    level: doc.level || "Beginner",
    classDuration: doc.classDuration || "৪৫ মিনিট",
    duration: doc.duration || "৩ মাস (৩৬টি ক্লাস)",
    lessons: doc.lessons || "৩৬টি লাইভ ওয়ান টু ওয়ান ক্লাস",
    schedule: doc.schedule || "সপ্তাহে ৪ দিন (সুবিধাজনক সময়)",
    classPlatform: doc.classPlatform || "গুগল মিট / জুম লাইভ",
    batchSize: doc.batchSize || "নমনীয় ব্যাচ ও ব্যক্তিগত তত্ত্বাবধান",
    courseModes: normalizeCourseModes(doc.courseModes, doc.batchSize),
    customModeNote: doc.customModeNote || "",
    seats: Number(doc.seats) || 15,
    enrolledCount: Number(doc.enrolledCount) || 0,
    instructor: doc.instructor || doc.teacherName || doc.creatorName || "অভিজ্ঞ আন্তর্জাতিক ক্বারী টিম",
    instructorBio:
      doc.instructorBio || "তাজবীদ ও মাখরাজে আন্তর্জাতিক সনদপ্রাপ্ত প্রশিক্ষক",
    specialProvision: doc.specialProvision || "",
    hourlyRate: extractHourlyRate(doc),
    fee: extractHourlyRate(doc),
    shortDesc: doc.shortDesc || doc.description || "",
    fullDesc: doc.fullDesc || doc.shortDesc || doc.description || "",
    syllabus,
    features,
    requirements:
      doc.requirements ||
      "স্মার্টফোন/কম্পিউটার, ইন্টারনেট সংযোগ এবং নিয়মিত ক্লাসে উপস্থিত থাকার মানসিকতা।",
    image: doc.image || DEFAULT_COURSE_IMAGE,
    status,
    isPublished,
    rejectionReason: doc.rejectionReason || "",
    createdBy: doc.createdBy ? String(doc.createdBy) : null,
    creatorName: doc.creatorName || doc.instructor || "",
    creatorEmail: doc.creatorEmail || "",
    creatorRole: doc.creatorRole || "admin",
    reviewedBy: doc.reviewedBy || null,
    reviewedAt: toIsoString(doc.reviewedAt),
    createdAt: toIsoString(doc.createdAt),
    updatedAt: toIsoString(doc.updatedAt),
  };
}

// Get all PUBLISHED courses (public: Home & Public Courses page)
async function getAllCourses(req, res) {
  try {
    const coursesCollection = getCoursesCollection();
    const andFilters = [PUBLISHED_FILTER];

    if (req.query.search) {
      const rx = { $regex: req.query.search.trim(), $options: "i" };
      andFilters.push({
        $or: [
          { titleBn: rx },
          { titleEn: rx },
          { title: rx },
          { shortDesc: rx },
          { department: rx },
          { instructor: rx },
        ],
      });
    }

    if (req.query.department && req.query.department !== "all") {
      const deptTrimmed = String(req.query.department).trim();
      const escapedDept = deptTrimmed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      andFilters.push({ department: { $regex: `^${escapedDept}$`, $options: "i" } });
    }

    if (req.query.level && req.query.level !== "all") {
      andFilters.push({ level: req.query.level });
    }

    const query = andFilters.length === 1 ? andFilters[0] : { $and: andFilters };
    const courses = await coursesCollection
      .find(query)
      .sort({ createdAt: -1 })
      .toArray();

    res.json(courses.map(normalizeCourse));
  } catch (error) {
    console.error("Error fetching courses:", error);
    res.status(500).json({ success: false, message: "কোর্স তালিকা লোড করতে সমস্যা হয়েছে।" });
  }
}

// Get available PUBLISHED courses for featured home section
async function getAvailableCourses(req, res) {
  try {
    const coursesCollection = getCoursesCollection();
    const limit = parseInt(req.query.limit, 10) || 12;
    const courses = await coursesCollection
      .find(PUBLISHED_FILTER)
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();

    res.json(courses.map(normalizeCourse));
  } catch (error) {
    console.error("Error fetching available courses:", error);
    res.status(500).json({ success: false, message: "কোর্স তালিকা লোড করতে সমস্যা হয়েছে।" });
  }
}

// Get courses for Admin / Teacher management dashboard (Protected)
async function getManagedCourses(req, res) {
  try {
    const coursesCollection = getCoursesCollection();
    const actorRole = (req.user?.role || "").toLowerCase();
    const isAdminActor = actorRole === "admin" || actorRole === "super_admin";
    const statusFilter = (req.query.status || "all").toLowerCase();
    const search = (req.query.search || "").trim();

    if (isAdminActor) {
      const allDocs = await coursesCollection.find({}).sort({ createdAt: -1 }).toArray();
      const normalizedAll = allDocs.map(normalizeCourse);

      const stats = {
        total: normalizedAll.length,
        published: normalizedAll.filter((c) => c.status === "approved" && c.isPublished).length,
        pending: normalizedAll.filter((c) => c.status === "pending").length,
        rejected: normalizedAll.filter((c) => c.status === "rejected").length,
      };

      let filtered = normalizedAll;
      if (statusFilter === "published" || statusFilter === "approved") {
        filtered = filtered.filter((c) => c.status === "approved" && c.isPublished);
      } else if (statusFilter === "pending") {
        filtered = filtered.filter((c) => c.status === "pending");
      } else if (statusFilter === "rejected") {
        filtered = filtered.filter((c) => c.status === "rejected");
      }

      if (search) {
        const q = search.toLowerCase();
        filtered = filtered.filter(
          (c) =>
            c.titleBn.toLowerCase().includes(q) ||
            c.titleEn.toLowerCase().includes(q) ||
            c.department.toLowerCase().includes(q) ||
            c.instructor.toLowerCase().includes(q) ||
            c.creatorName.toLowerCase().includes(q)
        );
      }

      return res.json({
        success: true,
        courses: filtered,
        stats,
      });
    }

    // Teacher view: return teacher's own submissions (pending/approved/rejected) + published catalog
    const teacherMatchers = [];
    if (req.user?.id) {
      teacherMatchers.push({ createdBy: String(req.user.id) });
    }
    if (req.user?.email) {
      teacherMatchers.push({ creatorEmail: req.user.email.toLowerCase().trim() });
    }

    const [ownDocs, publishedDocs] = await Promise.all([
      teacherMatchers.length > 0
        ? coursesCollection.find({ $or: teacherMatchers }).sort({ createdAt: -1 }).toArray()
        : Promise.resolve([]),
      coursesCollection.find(PUBLISHED_FILTER).sort({ createdAt: -1 }).toArray(),
    ]);

    const ownCourses = ownDocs.map((doc) => ({ ...normalizeCourse(doc), isOwner: true }));
    const publishedCourses = publishedDocs.map((doc) => normalizeCourse(doc));

    const stats = {
      total: ownCourses.length,
      published: ownCourses.filter((c) => c.status === "approved" && c.isPublished).length,
      pending: ownCourses.filter((c) => c.status === "pending").length,
      rejected: ownCourses.filter((c) => c.status === "rejected").length,
    };

    return res.json({
      success: true,
      courses: ownCourses,
      publishedCourses,
      stats,
    });
  } catch (error) {
    console.error("Error fetching managed courses:", error);
    res.status(500).json({ success: false, message: "কোর্স ব্যবস্থাপনা ডাটা লোড করা যায়নি।" });
  }
}

// Get single course by ID or slug (Public)
async function getCourseById(req, res) {
  try {
    const coursesCollection = getCoursesCollection();
    const { id } = req.params;
    const rawParam = (id || "").trim();

    if (!rawParam) {
      return res.status(400).json({ success: false, message: "কোর্স আইডি আবশ্যক।" });
    }

    const legacyMap = {
      nurani: "quran-foundations",
      nazera: "recitation-tajweed",
      hifz: "quran-hifz",
    };
    const mappedSlug = legacyMap[rawParam.toLowerCase()] || rawParam;

    const queryParts = [{ slug: mappedSlug }, { slug: rawParam }];
    if (isValidObjectId(rawParam)) {
      queryParts.unshift({ _id: new ObjectId(rawParam) });
    }

    const course = await coursesCollection.findOne({ $or: queryParts });
    if (!course) {
      return res.status(404).json({ success: false, message: "কোর্সটি খুঁজে পাওয়া যায়নি।" });
    }

    res.json(normalizeCourse(course));
  } catch (error) {
    console.error("Error fetching course:", error);
    res.status(500).json({ success: false, message: "কোর্স তথ্য লোড করতে সমস্যা হয়েছে।" });
  }
}

// Create new course (Authenticated Admin or Teacher — Role-Based Workflow Enforced Server-Side)
async function createCourse(req, res) {
  try {
    const coursesCollection = getCoursesCollection();
    const actorRole = (req.user?.role || "").toLowerCase();
    const isAdminActor = actorRole === "admin" || actorRole === "super_admin";

    const body = req.body || {};
    const titleBn = (body.titleBn || body.title || "").trim();

    if (!titleBn) {
      return res.status(400).json({
        success: false,
        message: "কোর্সের বাংলা শিরোনাম আবশ্যক।",
      });
    }

    const syllabusArray = Array.isArray(body.syllabus)
      ? body.syllabus.map((s) => String(s).trim()).filter(Boolean)
      : typeof body.syllabusText === "string"
      ? body.syllabusText
          .split("\n")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

    const featuresArray = Array.isArray(body.features) && body.features.length > 0
      ? body.features.map((f) => String(f).trim()).filter(Boolean)
      : typeof body.featuresText === "string" && body.featuresText.trim()
      ? body.featuresText
          .split("\n")
          .map((f) => f.trim())
          .filter(Boolean)
      : [
          "৪৫ মিনিটের সরাসরি ইন্টারঅ্যাক্টিভ ওয়ান টু ওয়ান লাইভ ক্লাস",
          "ডিজিটাল কালার-কোডেড শিট ও পিডিএফ সহায়িকা",
          "নারী ও পুরুষ শিক্ষার্থীদের জন্য সম্পূর্ণ স্বতন্ত্র ব্যাচ",
          "কোর্স সমাপনী মূল্যায়ন ও ভেরিফাইড সার্টিফিকেট",
        ];

    const slug = await generateUniqueSlug(coursesCollection, body.titleEn, titleBn, body.slug);
    const now = new Date();

    // STRICT ROLE-BASED PUBLISHING RULES:
    // Teacher -> status: "pending", isPublished: false (must be approved by Admin)
    // Admin / Super Admin -> status: "approved", isPublished: true (published immediately)
    const status = isAdminActor ? "approved" : "pending";
    const isPublished = isAdminActor ? true : false;

    const courseDoc = {
      slug,
      titleBn,
      title: titleBn,
      titleEn: (body.titleEn || "").trim(),
      department: sanitizeDepartment(body.department || body.category),
      badge: (body.badge || (isAdminActor ? "অনলাইন লাইভ • নতুন ব্যাচ" : "অনলাইন লাইভ • প্রস্তাবিত")).trim(),
      level: (body.level || "Beginner").trim(),
      classDuration: (body.classDuration || "৪৫ মিনিট").trim(),
      duration: (body.duration || "৩ মাস (৩৬টি ক্লাস)").trim(),
      lessons: (body.lessons || "৩৬টি লাইভ ওয়ান টু ওয়ান ক্লাস").trim(),
      schedule: (body.schedule || "সপ্তাহে ৪ দিন (সুবিধাজনক সময়)").trim(),
      classPlatform: (body.classPlatform || "গুগল মিট / জুম লাইভ").trim(),
      batchSize: (body.batchSize || "নমনীয় ব্যাচ ও ব্যক্তিগত তত্ত্বাবধান").trim(),
      courseModes: normalizeCourseModes(body.courseModes, body.batchSize),
      customModeNote: (body.customModeNote || "").trim(),
      seats: Number(body.seats) || 15,
      enrolledCount: 0,
      instructor: (body.instructor || req.user?.name || "অভিজ্ঞ আন্তর্জাতিক ক্বারী টিম").trim(),
      instructorBio: (
        body.instructorBio || "তাজবীদ ও মাখরাজে আন্তর্জাতিক সনদপ্রাপ্ত প্রশিক্ষক"
      ).trim(),
      specialProvision: (body.specialProvision || "").trim(),
      hourlyRate: extractHourlyRate({ hourlyRate: body.hourlyRate || body.fee }),
      fee: extractHourlyRate({ hourlyRate: body.hourlyRate || body.fee }),
      shortDesc: (body.shortDesc || body.description || "").trim(),
      fullDesc: (body.fullDesc || body.shortDesc || body.description || "").trim(),
      syllabus: syllabusArray.length > 0 ? syllabusArray : ["মৌলিক পাঠ্যক্রম অন্তর্ভুক্ত"],
      features: featuresArray,
      requirements: (
        body.requirements ||
        "স্মার্টফোন/কম্পিউটার, ইন্টারনেট সংযোগ এবং নিয়মিত ক্লাসে উপস্থিত থাকার মানসিকতা।"
      ).trim(),
      image: (body.image || DEFAULT_COURSE_IMAGE).trim() || DEFAULT_COURSE_IMAGE,
      status,
      isPublished,
      rejectionReason: "",
      createdBy: req.user?.id ? String(req.user.id) : null,
      creatorName: req.user?.name || "ব্যবহারকারী",
      creatorEmail: (req.user?.email || "").toLowerCase().trim(),
      creatorRole: actorRole || "teacher",
      reviewedBy: isAdminActor ? req.user?.name || req.user?.email : null,
      reviewedAt: isAdminActor ? now : null,
      createdAt: now,
      updatedAt: now,
    };

    const result = await coursesCollection.insertOne(courseDoc);
    const savedCourse = normalizeCourse({ ...courseDoc, _id: result.insertedId });

    await recordAuditLog({
      actor: req.user,
      action: isAdminActor ? "COURSE_PUBLISHED" : "COURSE_SUBMITTED_FOR_REVIEW",
      target: {
        type: "course",
        id: result.insertedId.toString(),
        name: titleBn,
      },
      details: {
        slug,
        status,
        isPublished,
        creatorRole: actorRole,
      },
      ip: req.ip,
    }).catch(() => {});

    res.status(201).json({
      success: true,
      message: isAdminActor
        ? "নতুন কোর্স সফলভাবে তৈরি ও পাবলিক পেজে প্রকাশ করা হয়েছে!"
        : "আপনার কোর্সটি সফলভাবে জমা দেওয়া হয়েছে। অ্যাডমিন অনুমোদনের পর এটি পাবলিক পেজে প্রকাশিত হবে।",
      insertedId: result.insertedId.toString(),
      course: savedCourse,
      data: savedCourse,
    });
  } catch (error) {
    console.error("Error creating course:", error);
    res.status(500).json({ success: false, message: "কোর্স তৈরি করতে সমস্যা হয়েছে।" });
  }
}

// Admin Review Course: Approve & Publish OR Reject
async function reviewCourse(req, res) {
  try {
    const coursesCollection = getCoursesCollection();
    const { id } = req.params;
    const { action, rejectionReason = "" } = req.body || {};

    if (!["approve", "reject"].includes(action)) {
      return res.status(400).json({
        success: false,
        message: "অকার্যকর অ্যাকশন। 'approve' অথবা 'reject' নির্বাচন করুন।",
      });
    }

    const query = isValidObjectId(id) ? { _id: new ObjectId(id) } : { slug: id };
    const existing = await coursesCollection.findOne(query);
    if (!existing) {
      return res.status(404).json({ success: false, message: "কোর্সটি খুঁজে পাওয়া যায়নি।" });
    }

    const isApprove = action === "approve";
    const now = new Date();
    const updateFields = {
      status: isApprove ? "approved" : "rejected",
      isPublished: isApprove,
      rejectionReason: isApprove ? "" : String(rejectionReason || "").trim(),
      badge: isApprove
        ? (existing.badge || "অনলাইন লাইভ • অনুমোদিত").replace("প্রস্তাবিত", "অনুমোদিত")
        : existing.badge || "অনলাইন লাইভ",
      reviewedBy: req.user?.name || req.user?.email || "অ্যাডমিন",
      reviewedAt: now,
      updatedAt: now,
    };

    await coursesCollection.updateOne({ _id: existing._id }, { $set: updateFields });
    const updatedDoc = await coursesCollection.findOne({ _id: existing._id });

    await recordAuditLog({
      actor: req.user,
      action: isApprove ? "COURSE_APPROVED_AND_PUBLISHED" : "COURSE_REJECTED",
      target: {
        type: "course",
        id: existing._id.toString(),
        name: existing.titleBn || existing.title,
      },
      details: {
        previousStatus: existing.status || "pending",
        newStatus: updateFields.status,
        isPublished: updateFields.isPublished,
        rejectionReason: updateFields.rejectionReason,
      },
      ip: req.ip,
    }).catch(() => {});

    res.json({
      success: true,
      message: isApprove
        ? "কোর্সটি অনুমোদিত হয়েছে এবং হোমপেজ ও কোর্স পেজে প্রকাশিত হয়েছে!"
        : "কোর্স আবেদনটি বাতিল করা হয়েছে।",
      course: normalizeCourse(updatedDoc),
    });
  } catch (error) {
    console.error("Error reviewing course:", error);
    res.status(500).json({ success: false, message: "কোর্স পর্যালোচনা আপডেট করতে সমস্যা হয়েছে।" });
  }
}

// Update course (Admin: any; Teacher: own only, cannot self-approve)
async function updateCourse(req, res) {
  try {
    const coursesCollection = getCoursesCollection();
    const { id } = req.params;
    const query = isValidObjectId(id) ? { _id: new ObjectId(id) } : { slug: id };
    const existing = await coursesCollection.findOne(query);

    if (!existing) {
      return res.status(404).json({ success: false, message: "কোর্সটি খুঁজে পাওয়া যায়নি।" });
    }

    const actorRole = (req.user?.role || "").toLowerCase();
    const isAdminActor = actorRole === "admin" || actorRole === "super_admin";
    const isOwner =
      (req.user?.id && String(existing.createdBy) === String(req.user.id)) ||
      (req.user?.email &&
        existing.creatorEmail &&
        existing.creatorEmail.toLowerCase() === req.user.email.toLowerCase());

    if (!isAdminActor && !isOwner) {
      return res.status(403).json({
        success: false,
        message: "আপনার এই কোর্সটি সম্পাদনা করার অনুমতি নেই।",
      });
    }

    const modifiedData = { ...(req.body || {}) };
    delete modifiedData._id;
    delete modifiedData.id;
    delete modifiedData.createdBy;
    delete modifiedData.creatorRole;

    if (typeof modifiedData.syllabusText === "string") {
      const parsed = modifiedData.syllabusText
        .split("\n")
        .map((s) => s.trim())
        .filter(Boolean);
      if (parsed.length > 0) modifiedData.syllabus = parsed;
      delete modifiedData.syllabusText;
    }

    if (typeof modifiedData.featuresText === "string") {
      const parsed = modifiedData.featuresText
        .split("\n")
        .map((f) => f.trim())
        .filter(Boolean);
      if (parsed.length > 0) modifiedData.features = parsed;
      delete modifiedData.featuresText;
    }

    if (modifiedData.courseModes !== undefined) {
      modifiedData.courseModes = normalizeCourseModes(
        modifiedData.courseModes,
        modifiedData.batchSize
      );
    }

    if (modifiedData.hourlyRate || modifiedData.fee) {
      const rate = extractHourlyRate({
        hourlyRate: modifiedData.hourlyRate || modifiedData.fee,
      });
      modifiedData.hourlyRate = rate;
      modifiedData.fee = rate;
    }

    if (modifiedData.seats !== undefined) {
      modifiedData.seats = Number(modifiedData.seats) || 15;
    }

    if (!isAdminActor) {
      // Teachers cannot self-approve/publish
      delete modifiedData.status;
      delete modifiedData.isPublished;
      delete modifiedData.reviewedBy;
      delete modifiedData.reviewedAt;
      if (existing.status === "rejected") {
        modifiedData.status = "pending";
        modifiedData.isPublished = false;
      }
    }

    if (modifiedData.titleBn) {
      modifiedData.title = modifiedData.titleBn;
    }

    const result = await coursesCollection.updateOne(
      { _id: existing._id },
      { $set: { ...modifiedData, updatedAt: new Date() } }
    );
    const updatedDoc = await coursesCollection.findOne({ _id: existing._id });

    await recordAuditLog({
      actor: req.user,
      action: "COURSE_UPDATED",
      target: {
        type: "course",
        id: existing._id.toString(),
        name: updatedDoc?.titleBn || existing.titleBn || existing.title,
      },
      details: {
        updatedFields: Object.keys(modifiedData),
      },
      ip: req.ip,
    }).catch(() => {});

    res.json({
      success: true,
      message: "কোর্সের তথ্য সফলভাবে হালনাগাদ করা হয়েছে।",
      course: normalizeCourse(updatedDoc),
      result,
    });
  } catch (error) {
    console.error("Error updating course:", error);
    res.status(500).json({ success: false, message: "কোর্স আপডেট করতে সমস্যা হয়েছে।" });
  }
}

// Delete course (Admin: any; Teacher: own only)
async function deleteCourse(req, res) {
  try {
    const coursesCollection = getCoursesCollection();
    const { id } = req.params;
    const query = isValidObjectId(id) ? { _id: new ObjectId(id) } : { slug: id };
    const existing = await coursesCollection.findOne(query);

    if (!existing) {
      return res.status(404).json({ success: false, message: "কোর্সটি খুঁজে পাওয়া যায়নি।" });
    }

    const actorRole = (req.user?.role || "").toLowerCase();
    const isAdminActor = actorRole === "admin" || actorRole === "super_admin";
    const isOwner =
      (req.user?.id && String(existing.createdBy) === String(req.user.id)) ||
      (req.user?.email &&
        existing.creatorEmail &&
        existing.creatorEmail.toLowerCase() === req.user.email.toLowerCase());

    if (!isAdminActor && !isOwner) {
      return res.status(403).json({
        success: false,
        message: "আপনার এই কোর্সটি মুছে ফেলার অনুমতি নেই।",
      });
    }

    const result = await coursesCollection.deleteOne({ _id: existing._id });

    await recordAuditLog({
      actor: req.user,
      action: "COURSE_DELETED",
      target: {
        type: "course",
        id: existing._id.toString(),
        name: existing.titleBn || existing.title,
      },
      details: {
        slug: existing.slug,
        status: existing.status,
      },
      ip: req.ip,
    }).catch(() => {});

    res.json({
      success: true,
      message: "কোর্সটি স্থায়ীভাবে মুছে ফেলা হয়েছে।",
      result,
    });
  } catch (error) {
    console.error("Error deleting course:", error);
    res.status(500).json({ success: false, message: "কোর্স মুছতে সমস্যা হয়েছে।" });
  }
}

// Enroll into a course (Student)
async function enrollCourse(req, res) {
  try {
    const enrolledCollection = getEnrolledCollection();
    const enrolledData = {
      ...req.body,
      enrolledAt: new Date(),
    };
    const result = await enrolledCollection.insertOne(enrolledData);
    res.status(201).json({ success: true, result });
  } catch (error) {
    console.error("Error enrolling course:", error);
    res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// Get enrolled courses for a user
async function getEnrolledCoursesByUser(req, res) {
  try {
    const enrolledCollection = getEnrolledCollection();
    const { userId } = req.params;
    const courses = await enrolledCollection
      .find({
        $or: [{ userId: userId }, { userEmail: userId }],
      })
      .toArray();
    res.json(courses);
  } catch (error) {
    console.error("Error fetching enrolled courses:", error);
    res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// Delete enrollment
async function deleteEnrolledCourse(req, res) {
  try {
    const enrolledCollection = getEnrolledCollection();
    const { id } = req.params;
    const query = isValidObjectId(id) ? { _id: new ObjectId(id) } : { _id: id };
    const result = await enrolledCollection.deleteOne(query);
    res.json({ success: true, result });
  } catch (error) {
    console.error("Error deleting enrolled course:", error);
    res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// Upload Course Thumbnail to Cloudinary (Teacher / Admin / Super Admin)
async function uploadCourseThumbnail(req, res) {
  try {
    const { fileData, fileName, fileSize } = req.body || {};

    if (!fileData || typeof fileData !== "string" || !fileData.startsWith("data:image/")) {
      return res.status(400).json({
        success: false,
        message: "অনুগ্রহ করে একটি বৈধ ছবির ফাইল (.jpg, .png, .webp, .gif) নির্বাচন করুন।",
      });
    }

    if (
      fileData.length > MAX_THUMBNAIL_DATA_URI_LENGTH ||
      (typeof fileSize === "number" && fileSize > MAX_THUMBNAIL_BYTES)
    ) {
      return res.status(400).json({
        success: false,
        message: "থাম্বনেইল ছবির আকার সর্বোচ্চ ৫ মেগাবাইটের মধ্যে হতে হবে।",
      });
    }

    if (!getCloudinaryConfig().isConfigured) {
      return res.status(503).json({
        success: false,
        message: "Cloudinary কনফিগারেশন পাওয়া যায়নি।",
      });
    }

    const cleanPublicId = `course_thumb_${Date.now()}`;
    const uploaded = await uploadToCloudinary({
      file: fileData,
      folder: "imadrasah/courses",
      resourceType: "image",
      publicId: cleanPublicId,
    });

    return res.status(200).json({
      success: true,
      url: uploaded.url,
      publicId: uploaded.publicId,
      fileName: fileName || cleanPublicId,
    });
  } catch (error) {
    console.error("uploadCourseThumbnail error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "থাম্বনেইল আপলোড করতে সমস্যা হয়েছে।",
    });
  }
}

module.exports = {
  getAllCourses,
  getAvailableCourses,
  getManagedCourses,
  getCourseById,
  createCourse,
  reviewCourse,
  updateCourse,
  deleteCourse,
  uploadCourseThumbnail,
  enrollCourse,
  getEnrolledCoursesByUser,
  deleteEnrolledCourse,
};
