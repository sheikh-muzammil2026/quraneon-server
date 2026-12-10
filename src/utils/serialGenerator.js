const { getCountersCollection } = require("../config/db");

const CERT_PREFIX = process.env.CERT_PREFIX || "QN";

async function getNextSequence(counterKey) {
  const col = getCountersCollection();
  const result = await col.findOneAndUpdate(
    { _id: counterKey },
    { $inc: { seq: 1 }, $set: { updatedAt: new Date() } },
    { upsert: true, returnDocument: "after" }
  );
  const doc = result?.value || result;
  return Number(doc?.seq || 1);
}

async function peekNextSequence(counterKey) {
  const col = getCountersCollection();
  const doc = await col.findOne({ _id: counterKey });
  return Number(doc?.seq || 0) + 1;
}

async function generateCertificateSerial() {
  const year = new Date().getFullYear();
  const seq = await getNextSequence(`certificate_${year}`);
  return `${CERT_PREFIX}-CERT-${year}-${String(seq).padStart(4, "0")}`;
}

async function previewNextCertificateSerial() {
  const year = new Date().getFullYear();
  const nextSeq = await peekNextSequence(`certificate_${year}`);
  return `${CERT_PREFIX}-CERT-${year}-${String(nextSeq).padStart(4, "0")}`;
}

async function generateReportSerial() {
  const year = new Date().getFullYear();
  const seq = await getNextSequence(`monthly_report_${year}`);
  return `${CERT_PREFIX}-RPT-${year}-${String(seq).padStart(4, "0")}`;
}

function buildIdCardSerial(user) {
  if (!user) return "";
  if (user.idCardSerial && String(user.idCardSerial).trim()) {
    return String(user.idCardSerial).trim().toUpperCase();
  }
  const role = String(user.role || "student").toLowerCase();
  const rawId = String(user._id || user.id || "").slice(-6).toUpperCase();
  if (role === "student") {
    const code = String(user.studentId || rawId).replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    return `${CERT_PREFIX}-ID-STD-${code}`;
  }
  if (role === "teacher") {
    const code = String(user.teacherId || rawId).replace(/[^A-Za-z0-9]/g, "").toUpperCase();
    return `${CERT_PREFIX}-ID-TCH-${code}`;
  }
  return `${CERT_PREFIX}-ID-ADM-${rawId}`;
}

module.exports = {
  CERT_PREFIX,
  getNextSequence,
  generateCertificateSerial,
  previewNextCertificateSerial,
  generateReportSerial,
  buildIdCardSerial,
};
