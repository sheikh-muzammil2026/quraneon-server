const { ObjectId } = require("mongodb");
const {
  getCertificatesCollection,
  getMonthlyReportsCollection,
  getUsersCollection,
  getCourseEnrollmentsCollection,
} = require("../config/db");
const { BRANDING } = require("../config/branding");
const { recordAuditLog } = require("../services/auditLog.service");
const {
  generateCertificateSerial,
  previewNextCertificateSerial,
  buildIdCardSerial,
} = require("../utils/serialGenerator");

function serializeCertificate(doc) {
  if (!doc) return null;
  return {
    ...doc,
    _id: String(doc._id),
    serialNumber: doc.serialNumber || doc.certificateId || "",
    certificateId: doc.serialNumber || doc.certificateId || "",
  };
}

// GET /api/certificates (Admin / Super Admin)
async function getCertificates(req, res) {
  try {
    const { search, studentId, limit = 100 } = req.query || {};
    const query = {};
    if (studentId) {
      query.studentId = String(studentId).trim();
    }
    if (search && String(search).trim()) {
      const rx = new RegExp(
        String(search)
          .trim()
          .replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        "i"
      );
      query.$or = [
        { serialNumber: rx },
        { studentName: rx },
        { studentNameAr: rx },
        { studentId: rx },
        { courseName: rx },
        { studentEmail: rx },
      ];
    }

    const col = getCertificatesCollection();
    const docs = await col
      .find(query)
      .sort({ createdAt: -1 })
      .limit(Math.min(Number(limit) || 100, 300))
      .toArray();

    const nextSerialPreview = await previewNextCertificateSerial();

    return res.json({
      success: true,
      count: docs.length,
      nextSerialPreview,
      certificates: docs.map(serializeCertificate),
    });
  } catch (error) {
    console.error("GET /api/certificates error:", error);
    return res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// POST /api/certificates (Admin / Super Admin)
async function createCertificate(req, res) {
  try {
    const {
      studentName,
      studentNameAr,
      fatherName,
      motherName,
      studentId,
      studentEmail,
      courseName,
      courseNameAr,
      completionDate,
      grade,
      gradeAr,
      certificateHeading,
      certificateHeadingAr,
      citationText,
      citationTextAr,
      signatoryName,
      signatoryRole,
      coordinatorName,
      orientation,
    } = req.body || {};

    if (!studentName || !String(studentName).trim()) {
      return res.status(400).json({
        success: false,
        message: "শিক্ষার্থীর নাম আবশ্যক।",
      });
    }

    const serialNumber = await generateCertificateSerial();
    const now = new Date();
    const doc = {
      serialNumber,
      certificateId: serialNumber,
      studentName: String(studentName).trim(),
      studentNameAr: String(studentNameAr || "").trim(),
      fatherName: String(fatherName || "").trim(),
      motherName: String(motherName || "").trim(),
      studentId: String(studentId || "").trim(),
      studentEmail: String(studentEmail || "").trim().toLowerCase(),
      courseName: String(courseName || "").trim(),
      courseNameAr: String(courseNameAr || "").trim(),
      completionDate:
        String(completionDate || "").trim() || now.toISOString().split("T")[0],
      grade: String(grade || "Mumtaz (A+ / Distinction)").trim(),
      gradeAr: String(gradeAr || "ممتاز مع مرتبة الشرف").trim(),
      certificateHeading: String(certificateHeading || "CERTIFICATE OF COMPLETION").trim(),
      certificateHeadingAr: String(certificateHeadingAr || "شهادة إتمام وتقدير").trim(),
      citationText: String(citationText || "").trim(),
      citationTextAr: String(citationTextAr || "").trim(),
      signatoryName: String(signatoryName || "Shaykh Tarek Jamil").trim(),
      signatoryRole: String(signatoryRole || "Chairman / Principal").trim(),
      coordinatorName: String(coordinatorName || "Academic Controller").trim(),
      orientation: orientation === "portrait" ? "portrait" : "landscape",
      institutionNameEn: BRANDING.nameEn,
      institutionNameAr: BRANDING.nameAr || "قرآنيون",
      status: "valid",
      issuedBy: req.user?.name || req.user?.email || "Admin",
      issuedAt: now.toISOString().split("T")[0],
      createdAt: now,
      updatedAt: now,
    };

    const col = getCertificatesCollection();
    const result = await col.insertOne(doc);
    const saved = serializeCertificate({ ...doc, _id: result.insertedId });

    await recordAuditLog({
      actor: req.user,
      action: "CERTIFICATE_ISSUED",
      target: {
        type: "certificate",
        id: String(result.insertedId),
        name: `${doc.serialNumber} - ${doc.studentName}`,
      },
      details: {
        serialNumber: doc.serialNumber,
        studentId: doc.studentId,
        courseName: doc.courseName,
      },
      ip: req.ip,
    }).catch(() => {});

    const nextSerialPreview = await previewNextCertificateSerial();

    return res.status(201).json({
      success: true,
      message: `সার্টিফিকেট সফলভাবে ইস্যু ও সংরক্ষণ করা হয়েছে (${serialNumber})।`,
      certificate: saved,
      nextSerialPreview,
    });
  } catch (error) {
    console.error("POST /api/certificates error:", error);
    return res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// DELETE /api/certificates/:id (Admin / Super Admin)
async function deleteCertificate(req, res) {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid Certificate ID" });
    }
    const col = getCertificatesCollection();
    const objectId = new ObjectId(id);
    const existing = await col.findOne({ _id: objectId });
    if (!existing) {
      return res.status(404).json({ success: false, message: "সার্টিফিকেট পাওয়া যায়নি।" });
    }

    await col.deleteOne({ _id: objectId });

    await recordAuditLog({
      actor: req.user,
      action: "CERTIFICATE_DELETED",
      target: {
        type: "certificate",
        id: String(id),
        name: existing.serialNumber || existing.studentName,
      },
      ip: req.ip,
    }).catch(() => {});

    return res.json({ success: true, message: "সার্টিফিকেট মুছে ফেলা হয়েছে।" });
  } catch (error) {
    console.error("DELETE /api/certificates/:id error:", error);
    return res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// PUBLIC GET /api/verify/:serial
// Resolves Certificates, Monthly Progress Reports, and Digital ID Cards from persisted records
async function verifyBySerial(req, res) {
  try {
    const rawSerial = decodeURIComponent(String(req.params?.serial || "")).trim();
    if (!rawSerial) {
      return res.status(400).json({ success: false, message: "Serial number is required." });
    }

    const escaped = rawSerial.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const exactCi = new RegExp(`^${escaped}$`, "i");

    // 1. Check persisted Certificates
    const certCol = getCertificatesCollection();
    const certFilter = ObjectId.isValid(rawSerial)
      ? { $or: [{ serialNumber: exactCi }, { _id: new ObjectId(rawSerial) }] }
      : { serialNumber: exactCi };
    const cert = await certCol.findOne(certFilter);
    if (cert) {
      return res.json({
        success: true,
        verified: true,
        type: "certificate",
        serial: cert.serialNumber || rawSerial,
        record: serializeCertificate(cert),
      });
    }

    // 2. Check Monthly Progress Reports (by reportSerial or _id)
    const reportCol = getMonthlyReportsCollection();
    const reportFilter = ObjectId.isValid(rawSerial)
      ? { $or: [{ reportSerial: exactCi }, { _id: new ObjectId(rawSerial) }] }
      : { reportSerial: exactCi };
    const report = await reportCol.findOne(reportFilter);
    if (report) {
      return res.json({
        success: true,
        verified: true,
        type: "monthly_report",
        serial: report.reportSerial || String(report._id),
        record: { ...report, _id: String(report._id) },
      });
    }

    // 3. Check Digital ID Cards (Users by idCardSerial, studentId, teacherId, or QN-ID-... pattern)
    const usersCol = getUsersCollection();
    const idCandidates = [{ idCardSerial: exactCi }];
    const upper = rawSerial.toUpperCase();
    if (upper.includes("-ID-STD-")) {
      const code = upper.split("-ID-STD-")[1];
      if (code) idCandidates.push({ studentId: new RegExp(`^${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") });
    } else if (upper.includes("-ID-TCH-")) {
      const code = upper.split("-ID-TCH-")[1];
      if (code) idCandidates.push({ teacherId: new RegExp(`^${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i") });
    } else if (upper.includes("-ID-ADM-")) {
      const suffix = upper.split("-ID-ADM-")[1];
      if (suffix) {
        const admins = await usersCol
          .find({ role: { $in: ["admin", "super_admin"] } }, { projection: { password: 0 } })
          .toArray();
        const matchedAdmin = admins.find(
          (u) => String(u._id).slice(-6).toUpperCase() === suffix
        );
        if (matchedAdmin) {
          return res.json({
            success: true,
            verified: true,
            type: "id_card",
            serial: buildIdCardSerial(matchedAdmin),
            record: {
              idCardSerial: buildIdCardSerial(matchedAdmin),
              name: matchedAdmin.name || "",
              role: matchedAdmin.role || "admin",
              status: matchedAdmin.status || "active",
              designation: matchedAdmin.designation || "Administrator",
              department: matchedAdmin.department || "Central Administration",
              bloodGroup: matchedAdmin.bloodGroup || "",
              country: matchedAdmin.country || "",
              image: matchedAdmin.image || null,
              joinedAt: matchedAdmin.createdAt || null,
            },
          });
        }
      }
    } else {
      idCandidates.push({ studentId: exactCi }, { teacherId: exactCi });
    }

    const user = await usersCol.findOne(
      { $or: idCandidates },
      { projection: { password: 0 } }
    );
    if (user) {
      let enrolledCourse = "";
      if (String(user.role || "").toLowerCase() === "student" && user.email) {
        const enr = await getCourseEnrollmentsCollection().findOne(
          { userEmail: String(user.email).toLowerCase(), status: { $in: ["approved", "active"] } },
          { sort: { appliedAt: -1 } }
        );
        enrolledCourse = enr?.courseTitle || "";
      }

      const resolvedSerial = buildIdCardSerial(user);
      return res.json({
        success: true,
        verified: true,
        type: "id_card",
        serial: resolvedSerial,
        record: {
          idCardSerial: resolvedSerial,
          name: user.name || "",
          role: user.role || "student",
          status: user.status || "active",
          studentId: user.studentId || null,
          teacherId: user.teacherId || null,
          designation: user.designation || "",
          department: user.department || user.teacherCategory || enrolledCourse || "",
          courseTitle: enrolledCourse,
          bloodGroup: user.bloodGroup || "",
          country: user.country || "",
          image: user.image || null,
          joinedAt: user.createdAt || null,
        },
      });
    }

    return res.status(404).json({
      success: false,
      verified: false,
      message: "No verified record found for this serial number.",
    });
  } catch (error) {
    console.error("GET /api/verify/:serial error:", error);
    return res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

module.exports = {
  getCertificates,
  createCertificate,
  deleteCertificate,
  verifyBySerial,
};
