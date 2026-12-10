const nodemailer = require("nodemailer");
const { BRANDING } = require("../config/branding");

const INSTITUTE_NAME_BN = BRANDING.nameBn;
const INSTITUTE_NAME_EN = BRANDING.nameEn;
const INSTITUTE_SHORT_BN = BRANDING.shortBn;
const CONTACT_EMAIL = BRANDING.contactEmail;
const CONTACT_WHATSAPP = BRANDING.contactWhatsapp;

function getSmtpConfig() {
  const host = String(process.env.SMTP_HOST || "smtp.gmail.com").trim();
  const port = Number(process.env.SMTP_PORT) || 465;
  const user = String(process.env.SMTP_USER || "").trim();
  // Strip accidental spaces copied from Google App Passwords (e.g., "abcd efgh ijkl mnop")
  const pass = String(process.env.SMTP_PASS || "").replace(/\s+/g, "").trim();
  const fromAddress =
    String(process.env.SMTP_FROM || "").trim() ||
    (user ? `"${INSTITUTE_NAME_EN}" <${user}>` : `"${INSTITUTE_NAME_EN}" <${CONTACT_EMAIL}>`);

  return { host, port, user, pass, fromAddress };
}

function createTransporter() {
  const { host, port, user, pass } = getSmtpConfig();

  if (!user || !pass) {
    const err = new Error(
      "ইমেইল সার্ভার (SMTP_USER / SMTP_PASS) কনফিগার করা হয়নি। অনুগ্রহ করে সার্ভারের .env ফাইল যাচাই করুন।"
    );
    err.code = "SMTP_NOT_CONFIGURED";
    throw err;
  }

  return nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: port === 587,
    auth: { user, pass },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });
}

async function verifySmtpConnection() {
  const transporter = createTransporter();
  await transporter.verify();
  return { success: true };
}

function buildOtpHtml({ title, greeting, bodyText, otp, expiryText }) {
  return `
    <!DOCTYPE html>
    <html lang="bn">
    <head>
      <meta charset="utf-8">
      <title>${title}</title>
      <style>
        body { font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; background-color: #f4f6f9; margin: 0; padding: 20px; color: #1e293b; }
        .container { max-width: 560px; margin: 0 auto; background: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #90CAF9; box-shadow: 0 4px 12px rgba(13, 71, 161, 0.08); }
        .header { background: #0D47A1; color: #ffffff; padding: 28px 24px; text-align: center; }
        .header h1 { margin: 0; font-size: 19px; font-weight: 800; }
        .header p { margin: 6px 0 0 0; font-size: 12px; color: #90CAF9; }
        .content { padding: 28px 24px; }
        .otp-box { background: #E3F2FD; border: 2px dashed #2196F3; border-radius: 12px; padding: 18px; text-align: center; margin: 20px 0; }
        .otp-code { font-size: 34px; font-weight: 900; letter-spacing: 8px; color: #0D47A1; margin: 0; }
        .otp-sub { font-size: 12px; color: #1976D2; font-weight: 600; margin-top: 8px; }
        .footer { background: #F8FAFC; padding: 16px 24px; text-align: center; border-top: 1px solid #e2e8f0; font-size: 11px; color: #64748b; }
      </style>
    </head>
    <body>
      <div class="container">
        <div class="header">
          <h1>${INSTITUTE_NAME_BN}</h1>
          <p>${INSTITUTE_NAME_EN}</p>
        </div>
        <div class="content">
          <p style="font-size:15px; font-weight:600; margin-bottom:12px;">${greeting}</p>
          <p style="font-size:14px; line-height:1.6; color:#475569;">${bodyText}</p>
          <div class="otp-box">
            <p class="otp-code">${otp}</p>
            <p class="otp-sub">${expiryText}</p>
          </div>
          <p style="font-size:12px; color:#64748b;">এই কোডটি কারও সাথে শেয়ার করবেন না।</p>
        </div>
        <div class="footer">
          <p>© ${new Date().getFullYear()} ${INSTITUTE_NAME_BN}। সর্বস্বত্ব সংরক্ষিত।</p>
          <p>ইমেইল: ${CONTACT_EMAIL} | হোয়াটসঅ্যাপ: ${CONTACT_WHATSAPP}</p>
        </div>
      </div>
    </body>
    </html>
  `;
}

async function sendRealMail({ toEmail, ccEmails = [], replyTo = "", subject, html, text, label }) {
  const { fromAddress } = getSmtpConfig();
  const transporter = createTransporter();

  const cleanCc = Array.isArray(ccEmails)
    ? ccEmails
        .map((e) => String(e || "").trim().toLowerCase())
        .filter((e) => e && e.includes("@") && e !== String(toEmail || "").trim().toLowerCase())
    : [];

  const cleanReplyTo = String(replyTo || "").trim();

  try {
    const info = await transporter.sendMail({
      from: fromAddress,
      to: toEmail,
      ...(cleanCc.length > 0 ? { cc: cleanCc.join(", ") } : {}),
      ...(cleanReplyTo && cleanReplyTo.includes("@") ? { replyTo: cleanReplyTo } : {}),
      subject,
      html,
      text,
    });
    return { success: true, simulated: false, messageId: info.messageId };
  } catch (error) {
    console.error(`[EXPRESS MAILER ERROR] (${label}) to ${toEmail}:`, {
      code: error?.code,
      responseCode: error?.responseCode,
      command: error?.command,
      response: error?.response,
      message: error?.message,
    });
    throw error;
  }
}

function resolveStudentEmailRecipients({ studentEmail = "", guardianEmail = "", routing = "both" }) {
  const sEmail = String(studentEmail || "").trim().toLowerCase();
  const gEmail = String(guardianEmail || "").trim().toLowerCase();
  const validS = sEmail && sEmail.includes("@") ? sEmail : "";
  const validG = gEmail && gEmail.includes("@") ? gEmail : "";
  const mode = String(routing || "both").toLowerCase().trim();

  if (mode === "guardian_only") {
    return { toEmail: validG || validS, ccEmails: [] };
  }
  if (mode === "student_only") {
    return { toEmail: validS || validG, ccEmails: [] };
  }
  // Default ("both"): prioritize Guardian email as primary recipient, CC student if different
  if (validG && validS && validG !== validS) {
    return { toEmail: validG, ccEmails: [validS] };
  }
  return { toEmail: validG || validS, ccEmails: [] };
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function sendOtpEmail({ toEmail, otp, userName }) {
  const html = buildOtpHtml({
    title: "ইমেইল পরিবর্তনের ভেরিফিকেশন কোড",
    greeting: `আসসালামু আলাইকুম ${userName || "সম্মানিত ব্যবহারকারী"},`,
    bodyText:
      "আপনার অ্যাকাউন্টের ইমেইল ঠিকানা পরিবর্তনের জন্য একটি অনুরোধ গ্রহণ করা হয়েছে। ইমেইল পরিবর্তন নিশ্চিত করতে নিচের ৬ ডিজিটের ওটিপি (OTP) কোডটি ব্যবহার করুন:",
    otp,
    expiryText: "এই কোডটি পরবর্তী ১৫ মিনিটের জন্য কার্যকর থাকবে",
  });
  return sendRealMail({
    toEmail,
    subject: `[${INSTITUTE_SHORT_BN}] আপনার ভেরিফিকেশন কোড: ${otp}`,
    html,
    text: `[${INSTITUTE_NAME_EN} / ${INSTITUTE_NAME_BN}] আপনার ইমেইল পরিবর্তনের ভেরিফিকেশন কোড (OTP): ${otp} (মেয়াদ: ১৫ মিনিট)। যোগাযোগ: ${CONTACT_EMAIL}`,
    label: "Email Change OTP",
  });
}

async function sendPasswordResetEmail({ toEmail, otp, userName }) {
  const html = buildOtpHtml({
    title: "পাসওয়ার্ড রিসেট ভেরিফিকেশন কোড",
    greeting: `আসসালামু আলাইকুম ${userName || "সম্মানিত ব্যবহারকারী"},`,
    bodyText:
      "আপনার অ্যাকাউন্টের পাসওয়ার্ড রিসেট করার জন্য অনুরোধ করা হয়েছে। নিচের ৬ ডিজিটের কোডটি ব্যবহার করে নতুন পাসওয়ার্ড সেট করুন:",
    otp,
    expiryText: "মেয়াদ: ১৫ মিনিট",
  });
  return sendRealMail({
    toEmail,
    subject: `[${INSTITUTE_SHORT_BN}] পাসওয়ার্ড রিসেট কোড: ${otp}`,
    html,
    text: `[${INSTITUTE_NAME_EN} / ${INSTITUTE_NAME_BN}] আপনার পাসওয়ার্ড রিসেট ভেরিফিকেশন কোড (OTP): ${otp} (মেয়াদ: ১৫ মিনিট)। যোগাযোগ: ${CONTACT_EMAIL}`,
    label: "Password Reset OTP",
  });
}

async function sendEnrollmentOtpEmail({ toEmail, otp, userName, courseTitle }) {
  const html = buildOtpHtml({
    title: "কোর্স ভর্তি ইমেইল যাচাইকরণ কোড",
    greeting: `আসসালামু আলাইকুম ${userName || "সম্মানিত শিক্ষার্থী"},`,
    bodyText: `${
      courseTitle ? `<strong>${courseTitle}</strong> কোর্সে ` : ""
    }ভর্তি আবেদন সম্পন্ন করতে আপনার ইমেইল যাচাইয়ের জন্য নিচের ৬ ডিজিটের ওটিপি (OTP) কোডটি ব্যবহার করুন:`,
    otp,
    expiryText: "এই কোডটি পরবর্তী ১০ মিনিটের জন্য কার্যকর থাকবে",
  });
  return sendRealMail({
    toEmail,
    subject: `[${INSTITUTE_SHORT_BN}] কোর্স ভর্তি যাচাইকরণ কোড: ${otp}`,
    html,
    text: `[${INSTITUTE_NAME_EN} / ${INSTITUTE_NAME_BN}] আপনার কোর্স ভর্তি যাচাইকরণ কোড (OTP): ${otp} (মেয়াদ: ১০ মিনিট)। যোগাযোগ: ${CONTACT_EMAIL}`,
    label: "Enrollment OTP",
  });
}

async function sendRegisterOtpEmail({ toEmail, otp, userName }) {
  const html = buildOtpHtml({
    title: "নতুন অ্যাকাউন্ট নিবন্ধন যাচাইকরণ কোড",
    greeting: `আসসালামু আলাইকুম ${userName || "সম্মানিত শিক্ষার্থী"},`,
    bodyText:
      "নতুন অ্যাকাউন্ট নিবন্ধন সম্পন্ন করতে আপনার ইমেইল যাচাইয়ের জন্য নিচের ৬ ডিজিটের ওটিপি (OTP) কোডটি ব্যবহার করুন:",
    otp,
    expiryText: "এই কোডটি পরবর্তী ১০ মিনিটের জন্য কার্যকর থাকবে",
  });
  return sendRealMail({
    toEmail,
    subject: `[${INSTITUTE_SHORT_BN}] নিবন্ধন যাচাইকরণ কোড: ${otp}`,
    html,
    text: `[${INSTITUTE_NAME_EN} / ${INSTITUTE_NAME_BN}] আপনার নতুন অ্যাকাউন্ট নিবন্ধন যাচাইকরণ কোড (OTP): ${otp} (মেয়াদ: ১০ মিনিট)। যোগাযোগ: ${CONTACT_EMAIL}`,
    label: "Register OTP",
  });
}

async function sendTeacherApplicationOtpEmail({ toEmail, otp, userName }) {
  const html = buildOtpHtml({
    title: "শিক্ষক নিয়োগ আবেদন ইমেইল যাচাইকরণ কোড",
    greeting: `আসসালামু আলাইকুম ${userName || "সম্মানিত আবেদনকারী"},`,
    bodyText:
      "শিক্ষক নিয়োগ আবেদন সম্পন্ন করতে আপনার ইমেইল ঠিকানা যাচাইয়ের জন্য নিচের ৬ ডিজিটের ওটিপি (OTP) কোডটি ব্যবহার করুন:",
    otp,
    expiryText: "এই কোডটি পরবর্তী ১০ মিনিটের জন্য কার্যকর থাকবে",
  });
  return sendRealMail({
    toEmail,
    subject: `[${INSTITUTE_SHORT_BN}] শিক্ষক আবেদন যাচাইকরণ কোড: ${otp}`,
    html,
    text: `[${INSTITUTE_NAME_EN} / ${INSTITUTE_NAME_BN}] আপনার শিক্ষক আবেদন যাচাইকরণ কোড (OTP): ${otp} (মেয়াদ: ১০ মিনিট)। যোগাযোগ: ${CONTACT_EMAIL}`,
    label: "Teacher Application OTP",
  });
}

async function sendGuardianFeeReminderEmail({
  toEmail,
  studentName,
  studentId,
  courseTitle,
  monthLabel,
  dueAmount,
  currency = "BDT",
}) {
  const formattedAmount =
    currency === "USD"
      ? `$${Number(dueAmount || 0).toLocaleString("en-US")}`
      : `৳${Number(dueAmount || 0).toLocaleString("bn-BD")}`;

  const html = `
    <!DOCTYPE html>
    <html lang="bn">
    <head>
      <meta charset="utf-8">
      <title>মাসিক টিউশন ফি অনুস্মারক</title>
    </head>
    <body style="font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif;background-color:#E3F2FD;margin:0;padding:20px;color:#072B66;">
      <div style="max-width:580px;margin:0 auto;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #90CAF9;box-shadow:0 8px 24px rgba(13,71,161,0.12);">
        <div style="background:linear-gradient(135deg,#072B66 0%,#0D47A1 65%,#2196F3 100%);color:#ffffff;padding:28px 24px;text-align:center;">
          <h1 style="margin:0;font-size:20px;font-weight:800;">${INSTITUTE_NAME_BN}</h1>
          <p style="margin:6px 0 0 0;font-size:12px;color:#E3F2FD;">${INSTITUTE_NAME_EN} • মাসিক ফি অনুস্মারক (Tuition Fee Reminder)</p>
        </div>
        <div style="padding:28px 24px;">
          <p style="font-size:15px;font-weight:700;margin:0 0 12px 0;">আসসালামু আলাইকুম সম্মানিত অভিভাবক,</p>
          <p style="font-size:14px;line-height:1.7;color:#334155;margin:0 0 16px 0;">
            ${INSTITUTE_NAME_BN} (${INSTITUTE_NAME_EN})-এর পক্ষ থেকে আন্তরিক শুভেচ্ছা। সবিনয়ে জানানো যাচ্ছে যে, আপনার শিক্ষার্থী <strong>${studentName || "শিক্ষার্থী"}</strong>${studentId ? ` (আইডি: ${studentId})` : ""}-এর <strong>${monthLabel || "চলতি মাস"}</strong> মাসের কোর্স ফি এখনও বকেয়া রয়েছে।
          </p>
          <div style="background:#F4F9FF;border:1px solid #90CAF9;border-radius:14px;padding:18px;margin:18px 0;">
            <table style="width:100%;border-collapse:collapse;font-size:13px;color:#072B66;">
              <tr>
                <td style="padding:6px 0;color:#64748b;">শিক্ষার্থীর নাম:</td>
                <td style="padding:6px 0;font-weight:700;text-align:right;">${studentName || "—"}</td>
              </tr>
              ${studentId ? `<tr><td style="padding:6px 0;color:#64748b;">শিক্ষার্থী আইডি:</td><td style="padding:6px 0;font-weight:700;text-align:right;">${studentId}</td></tr>` : ""}
              ${courseTitle ? `<tr><td style="padding:6px 0;color:#64748b;">কোর্স:</td><td style="padding:6px 0;font-weight:700;text-align:right;">${courseTitle}</td></tr>` : ""}
              <tr>
                <td style="padding:6px 0;color:#64748b;">মাস (Billing Month):</td>
                <td style="padding:6px 0;font-weight:700;text-align:right;">${monthLabel || "চলতি মাস"}</td>
              </tr>
              <tr style="border-top:1px solid #90CAF9;">
                <td style="padding:10px 0 2px 0;font-weight:800;color:#0D47A1;">বকেয়া পরিমাণ (Due Amount):</td>
                <td style="padding:10px 0 2px 0;font-size:18px;font-weight:900;color:#be123c;text-align:right;">${formattedAmount}</td>
              </tr>
            </table>
          </div>
          <p style="font-size:13px;line-height:1.7;color:#475569;margin:0 0 12px 0;">
            অনুগ্রহ করে সুবিধাজনক সময়ে অফিশিয়াল ব্যাংক হিসাব বা আন্তর্জাতিক পেমেন্ট মাধ্যমের মাধ্যমে বকেয়া ফি পরিশোধ করে আমাদের হোয়াটসঅ্যাপে (${CONTACT_WHATSAPP}) ট্রানজেকশন স্লিপ পাঠিয়ে সহযোগিতা করুন। ইতোমধ্যে পরিশোধ করে থাকলে এই বার্তাটি উপেক্ষা করুন।
          </p>
          <p style="font-size:12px;color:#64748b;margin:16px 0 0 0;">
            Dear Guardian, this is a gentle reminder that the monthly tuition fee (${formattedAmount}) for ${studentName || "your child"} for ${monthLabel || "this month"} is currently pending. Please contact us via WhatsApp (${CONTACT_WHATSAPP}) or email (${CONTACT_EMAIL}) once paid.
          </p>
        </div>
        <div style="background:#F8FAFC;padding:16px 24px;text-align:center;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;">
          <p style="margin:0 0 4px 0;">© ${new Date().getFullYear()} ${INSTITUTE_NAME_BN} (${INSTITUTE_NAME_EN})। সর্বস্বত্ব সংরক্ষিত।</p>
          <p style="margin:0;">ইমেইল: ${CONTACT_EMAIL} | হোয়াটসঅ্যাপ: ${CONTACT_WHATSAPP}</p>
        </div>
      </div>
    </body>
    </html>
  `;

  return sendRealMail({
    toEmail,
    subject: `[${INSTITUTE_SHORT_BN}] মাসিক ফি অনুস্মারক (${monthLabel || "চলতি মাস"}) — ${studentName || "শিক্ষার্থী"}`,
    html,
    text: `[${INSTITUTE_NAME_EN} / ${INSTITUTE_NAME_BN}] আসসালামু আলাইকুম। শিক্ষার্থী ${studentName || ""}${studentId ? ` (ID: ${studentId})` : ""}-এর ${monthLabel || ""} মাসের কোর্স ফি (${formattedAmount}) বকেয়া রয়েছে। অনুগ্রহ করে ফি পরিশোধ করে হোয়াটসঅ্যাপ (${CONTACT_WHATSAPP}) অথবা ইমেইল (${CONTACT_EMAIL})-এ জানান।`,
    label: "Guardian Fee Reminder",
  });
}

async function sendFeeVoucherReceiptEmail({
  toEmail,
  ccEmails = [],
  studentName = "শিক্ষার্থী",
  studentId = "",
  voucherNo = "",
  amount = 0,
  currency = "BDT",
  date = "",
  paymentMethod = "",
  categoryName = "কোর্স ফি ও ভর্তি আয়",
  courseTitle = "",
  salaryMonth = "",
  statusLabel = "পরিশোধিত (Paid)",
  note = "",
}) {
  const formattedAmount =
    String(currency || "BDT").toUpperCase() === "USD"
      ? `$${Number(amount || 0).toLocaleString("en-US")}`
      : `৳${Number(amount || 0).toLocaleString("bn-BD")}`;

  const safeName = escapeHtml(studentName);
  const safeVoucher = escapeHtml(voucherNo || "—");
  const safeDate = escapeHtml(date || new Date().toISOString().split("T")[0]);
  const safeMethod = escapeHtml(paymentMethod || "ব্যাংক / অনলাইন");
  const safeCategory = escapeHtml(categoryName || "কোর্স ফি");
  const safeCourse = escapeHtml(courseTitle);
  const safeMonth = escapeHtml(salaryMonth);
  const safeStatus = escapeHtml(statusLabel);
  const safeNote = escapeHtml(note);

  const html = `
    <!DOCTYPE html>
    <html lang="bn">
    <head>
      <meta charset="utf-8">
      <title>ফি ও ভাউচার রসিদ — ${safeVoucher}</title>
    </head>
    <body style="font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif;background-color:#E3F2FD;margin:0;padding:20px;color:#072B66;">
      <div style="max-width:580px;margin:0 auto;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #90CAF9;box-shadow:0 8px 24px rgba(13,71,161,0.12);">
        <div style="background:linear-gradient(135deg,#072B66 0%,#0D47A1 65%,#2196F3 100%);color:#ffffff;padding:26px 24px;text-align:center;">
          <h1 style="margin:0;font-size:20px;font-weight:800;">${INSTITUTE_NAME_BN}</h1>
          <p style="margin:6px 0 0 0;font-size:12px;color:#E3F2FD;">${INSTITUTE_NAME_EN} • অফিসিয়াল পেমেন্ট রসিদ ও ভাউচার</p>
        </div>
        <div style="padding:26px 24px;">
          <p style="font-size:15px;font-weight:700;margin:0 0 10px 0;">আসসালামু আলাইকুম সম্মানিত অভিভাবক,</p>
          <p style="font-size:14px;line-height:1.7;color:#334155;margin:0 0 16px 0;">
            আনন্দের সাথে জানানো যাচ্ছে যে, আপনার শিক্ষার্থী <strong>${safeName}</strong>${studentId ? ` (আইডি: ${escapeHtml(studentId)})` : ""}-এর ফি/লেনদেন সফলভাবে রেকর্ড করা হয়েছে। নিচে অফিসিয়াল ভাউচারের বিবরণ দেওয়া হলো:
          </p>
          <div style="background:#F4F9FF;border:1px solid #90CAF9;border-radius:14px;padding:18px;margin:16px 0;">
            <table style="width:100%;border-collapse:collapse;font-size:13px;color:#072B66;">
              <tr>
                <td style="padding:6px 0;color:#64748b;">ভাউচার নং:</td>
                <td style="padding:6px 0;font-weight:800;font-family:monospace;text-align:right;">${safeVoucher}</td>
              </tr>
              <tr>
                <td style="padding:6px 0;color:#64748b;">শিক্ষার্থীর নাম:</td>
                <td style="padding:6px 0;font-weight:700;text-align:right;">${safeName}</td>
              </tr>
              ${studentId ? `<tr><td style="padding:6px 0;color:#64748b;">শিক্ষার্থী আইডি:</td><td style="padding:6px 0;font-weight:700;font-family:monospace;text-align:right;">${escapeHtml(studentId)}</td></tr>` : ""}
              ${safeCourse ? `<tr><td style="padding:6px 0;color:#64748b;">কোর্স:</td><td style="padding:6px 0;font-weight:700;text-align:right;">${safeCourse}</td></tr>` : ""}
              <tr>
                <td style="padding:6px 0;color:#64748b;">খাত / ক্যাটাগরি:</td>
                <td style="padding:6px 0;font-weight:700;text-align:right;">${safeCategory}</td>
              </tr>
              ${safeMonth ? `<tr><td style="padding:6px 0;color:#64748b;">বিলিং মাস:</td><td style="padding:6px 0;font-weight:700;text-align:right;">${safeMonth}</td></tr>` : ""}
              <tr>
                <td style="padding:6px 0;color:#64748b;">তারিখ ও মাধ্যম:</td>
                <td style="padding:6px 0;font-weight:700;text-align:right;">${safeDate} (${safeMethod})</td>
              </tr>
              <tr>
                <td style="padding:6px 0;color:#64748b;">স্ট্যাটাস:</td>
                <td style="padding:6px 0;font-weight:800;color:#047857;text-align:right;">${safeStatus}</td>
              </tr>
              <tr style="border-top:1px solid #90CAF9;">
                <td style="padding:10px 0 2px 0;font-weight:800;color:#0D47A1;">মোট পরিমাণ:</td>
                <td style="padding:10px 0 2px 0;font-size:18px;font-weight:900;color:#0D47A1;text-align:right;">${formattedAmount}</td>
              </tr>
            </table>
          </div>
          ${safeNote ? `<p style="font-size:12px;background:#F8FAFC;border-left:3px solid #2196F3;padding:10px 12px;border-radius:6px;color:#475569;"><strong>নোট:</strong> ${safeNote}</p>` : ""}
          <p style="font-size:12px;line-height:1.6;color:#64748b;margin:16px 0 0 0;">
            এটি একটি স্বয়ংক্রিয় অফিসিয়াল ইমেইল রসিদ। যেকোনো প্রয়োজনে আমাদের হোয়াটসঅ্যাপ (${CONTACT_WHATSAPP}) অথবা ইমেইলে (${CONTACT_EMAIL}) যোগাযোগ করুন।
          </p>
        </div>
        <div style="background:#F8FAFC;padding:16px 24px;text-align:center;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;">
          <p style="margin:0 0 4px 0;">© ${new Date().getFullYear()} ${INSTITUTE_NAME_BN} (${INSTITUTE_NAME_EN})। সর্বস্বত্ব সংরক্ষিত।</p>
          <p style="margin:0;">ইমেইল: ${CONTACT_EMAIL} | হোয়াটসঅ্যাপ: ${CONTACT_WHATSAPP}</p>
        </div>
      </div>
    </body>
    </html>
  `;

  return sendRealMail({
    toEmail,
    ccEmails,
    subject: `[${INSTITUTE_SHORT_BN}] ফি ও ভাউচার রসিদ (${voucherNo || "Receipt"}) — ${studentName}`,
    html,
    text: `[${INSTITUTE_NAME_EN}] আসসালামু আলাইকুম। শিক্ষার্থী ${studentName}${studentId ? ` (ID: ${studentId})` : ""}-এর পেমেন্ট (${formattedAmount}, ভাউচার: ${voucherNo || "—"}, স্ট্যাটাস: ${statusLabel}) সফলভাবে নথিভুক্ত হয়েছে।`,
    label: "Automated Fee Voucher Receipt",
  });
}

async function sendCustomStudentNoticeEmail({
  toEmail,
  ccEmails = [],
  subject = "প্রাতিষ্ঠানিক বিজ্ঞপ্তি",
  bodyText = "",
  studentName = "শিক্ষার্থী",
  studentId = "",
  courseTitle = "",
  monthLabel = "",
  dueAmount = 0,
  currency = "BDT",
  priority = "normal",
}) {
  const safeSubject = escapeHtml(subject);
  const safeBodyHtml = escapeHtml(bodyText).replace(/\n/g, "<br/>");
  const isUrgent = priority === "urgent";
  const formattedDue =
    Number(dueAmount) > 0
      ? String(currency || "BDT").toUpperCase() === "USD"
        ? `$${Number(dueAmount).toLocaleString("en-US")}`
        : `৳${Number(dueAmount).toLocaleString("bn-BD")}`
      : "";

  const html = `
    <!DOCTYPE html>
    <html lang="bn">
    <head>
      <meta charset="utf-8">
      <title>${safeSubject}</title>
    </head>
    <body style="font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif;background-color:#E3F2FD;margin:0;padding:20px;color:#072B66;">
      <div style="max-width:580px;margin:0 auto;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #90CAF9;box-shadow:0 8px 24px rgba(13,71,161,0.12);">
        <div style="background:${isUrgent ? "linear-gradient(135deg,#9f1239 0%,#be123c 60%,#0D47A1 100%)" : "linear-gradient(135deg,#072B66 0%,#0D47A1 65%,#2196F3 100%)"};color:#ffffff;padding:26px 24px;text-align:center;">
          <h1 style="margin:0;font-size:20px;font-weight:800;">${INSTITUTE_NAME_BN}</h1>
          <p style="margin:6px 0 0 0;font-size:12px;color:#E3F2FD;">${INSTITUTE_NAME_EN} • ${isUrgent ? "জরুরি প্রাতিষ্ঠানিক বার্তা" : "প্রাতিষ্ঠানিক নোটিশ ও আপডেট"}</p>
        </div>
        <div style="padding:26px 24px;">
          <div style="background:#F4F9FF;border-left:4px solid ${isUrgent ? "#e11d48" : "#0D47A1"};border-radius:0 10px 10px 0;padding:12px 16px;margin:0 0 18px 0;">
            <p style="margin:0;font-size:14px;font-weight:800;color:#072B66;">বিষয়: ${safeSubject}</p>
            <p style="margin:4px 0 0 0;font-size:12px;color:#475569;">
              শিক্ষার্থী: <strong>${escapeHtml(studentName)}</strong>${studentId ? ` (আইডি: ${escapeHtml(studentId)})` : ""}${courseTitle ? ` • ${escapeHtml(courseTitle)}` : ""}
            </p>
          </div>
          <div style="font-size:14px;line-height:1.85;color:#1e293b;margin:0 0 18px 0;">
            ${safeBodyHtml}
          </div>
          ${
            formattedDue
              ? `<div style="background:#FFF1F2;border:1px solid #FECDD3;border-radius:12px;padding:12px 16px;margin:0 0 16px 0;font-size:13px;color:#9f1239;">
                  <strong>বকেয়া তথ্য${monthLabel ? ` (${escapeHtml(monthLabel)})` : ""}:</strong> ${formattedDue}
                </div>`
              : ""
          }
          <p style="font-size:12px;color:#64748b;margin:14px 0 0 0;">
            এই বার্তাটি শিক্ষার্থীর ড্যাশবোর্ড নোটিশবোর্ডেও সংরক্ষিত রয়েছে। যোগাযোগ: ${CONTACT_EMAIL} | হোয়াটসঅ্যাপ: ${CONTACT_WHATSAPP}
          </p>
        </div>
        <div style="background:#F8FAFC;padding:16px 24px;text-align:center;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;">
          <p style="margin:0 0 4px 0;">© ${new Date().getFullYear()} ${INSTITUTE_NAME_BN} (${INSTITUTE_NAME_EN})। সর্বস্বত্ব সংরক্ষিত।</p>
        </div>
      </div>
    </body>
    </html>
  `;

  return sendRealMail({
    toEmail,
    ccEmails,
    subject: `[${INSTITUTE_SHORT_BN}] ${subject}`,
    html,
    text: `[${INSTITUTE_NAME_EN}] ${subject}\n\n${bodyText}\n\nযোগাযোগ: ${CONTACT_EMAIL} | ${CONTACT_WHATSAPP}`,
    label: "Custom Student Notice Email",
  });
}

async function sendContactInquiryEmail({
  name = "",
  email = "",
  phone = "",
  country = "",
  subject = "",
  message = "",
  recipientEmail = "",
}) {
  const targetEmail = String(
    recipientEmail || process.env.CONTACT_EMAIL || CONTACT_EMAIL
  ).trim();
  const safeName = escapeHtml(name || "Visitor");
  const safeEmail = escapeHtml(email);
  const safePhone = escapeHtml(phone || "Not provided");
  const safeCountry = escapeHtml(country || "Not provided");
  const safeSubject = escapeHtml(subject || "General Inquiry");
  const safeMessageHtml = escapeHtml(message).replace(/\n/g, "<br/>");
  const submittedAt = new Date().toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });

  const html = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <title>New Contact Inquiry — ${safeSubject}</title>
    </head>
    <body style="font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif;background-color:#E3F2FD;margin:0;padding:20px;color:#072B66;">
      <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:16px;overflow:hidden;border:1px solid #90CAF9;box-shadow:0 8px 24px rgba(13,71,161,0.12);">
        <div style="background:linear-gradient(135deg,#072B66 0%,#0D47A1 65%,#2196F3 100%);color:#ffffff;padding:26px 24px;text-align:center;">
          <h1 style="margin:0;font-size:20px;font-weight:800;">${INSTITUTE_NAME_BN} (${INSTITUTE_NAME_EN})</h1>
          <p style="margin:6px 0 0 0;font-size:12px;color:#E3F2FD;">Website Contact Form Submission</p>
        </div>
        <div style="padding:26px 24px;">
          <p style="font-size:14px;line-height:1.6;color:#334155;margin:0 0 16px 0;">
            A new message was submitted through the official contact portal. You can reply directly to this email to respond to the sender.
          </p>
          <div style="background:#F4F9FF;border:1px solid #90CAF9;border-radius:12px;padding:16px;margin:0 0 18px 0;">
            <table style="width:100%;border-collapse:collapse;font-size:13px;color:#072B66;">
              <tr>
                <td style="padding:6px 0;color:#64748b;width:130px;">Sender Name:</td>
                <td style="padding:6px 0;font-weight:700;">${safeName}</td>
              </tr>
              <tr>
                <td style="padding:6px 0;color:#64748b;">Sender Email:</td>
                <td style="padding:6px 0;font-weight:700;"><a href="mailto:${safeEmail}" style="color:#0D47A1;text-decoration:none;">${safeEmail}</a></td>
              </tr>
              <tr>
                <td style="padding:6px 0;color:#64748b;">WhatsApp / Phone:</td>
                <td style="padding:6px 0;font-weight:600;">${safePhone}</td>
              </tr>
              <tr>
                <td style="padding:6px 0;color:#64748b;">Country:</td>
                <td style="padding:6px 0;font-weight:600;">${safeCountry}</td>
              </tr>
              <tr>
                <td style="padding:6px 0;color:#64748b;">Subject:</td>
                <td style="padding:6px 0;font-weight:700;color:#0D47A1;">${safeSubject}</td>
              </tr>
              <tr>
                <td style="padding:6px 0;color:#64748b;">Submitted At:</td>
                <td style="padding:6px 0;color:#475569;">${escapeHtml(submittedAt)}</td>
              </tr>
            </table>
          </div>
          <div style="background:#F8FAFC;border-left:4px solid #2196F3;border-radius:0 10px 10px 0;padding:14px 16px;font-size:14px;line-height:1.75;color:#1e293b;">
            <p style="margin:0 0 6px 0;font-size:12px;font-weight:700;color:#64748b;text-transform:uppercase;">Message</p>
            <div>${safeMessageHtml}</div>
          </div>
        </div>
        <div style="background:#F8FAFC;padding:16px 24px;text-align:center;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;">
          <p style="margin:0 0 4px 0;">&copy; ${new Date().getFullYear()} ${INSTITUTE_NAME_BN} (${INSTITUTE_NAME_EN})</p>
          <p style="margin:0;">Official Email: ${CONTACT_EMAIL} | WhatsApp: ${CONTACT_WHATSAPP}</p>
        </div>
      </div>
    </body>
    </html>
  `;

  return sendRealMail({
    toEmail: targetEmail,
    replyTo: email,
    subject: `[${INSTITUTE_NAME_EN} Contact] ${subject || "New Inquiry"} — ${name || email}`,
    html,
    text: `New Contact Inquiry (${INSTITUTE_NAME_EN})\n\nName: ${name}\nEmail: ${email}\nPhone/WhatsApp: ${phone || "Not provided"}\nCountry: ${country || "Not provided"}\nSubject: ${subject}\n\nMessage:\n${message}`,
    label: "Contact Form Inquiry",
  });
}

async function sendStudentWelcomeEmail({
  toEmail,
  ccEmails = [],
  studentName = "Student",
  studentId = "",
  courseTitle = "",
  paymentStatus = "paid",
}) {
  const safeName = escapeHtml(studentName || "Student");
  const safeStudentId = escapeHtml(studentId || "—");
  const safeCourse = escapeHtml(courseTitle || "Online Course");
  const siteBase = String(BRANDING.siteUrl || "https://quraneon.com").replace(/\/+$/, "");
  const loginUrl = `${siteBase}/login`;
  const dashboardUrl = `${siteBase}/dashboard/student/overview`;
  const isUnpaid = String(paymentStatus || "").toLowerCase() === "unpaid";

  const html = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <title>Welcome to ${INSTITUTE_NAME_EN} — Enrollment Approved</title>
    </head>
    <body style="font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif;background-color:#E3F2FD;margin:0;padding:20px;color:#072B66;">
      <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #90CAF9;box-shadow:0 8px 24px rgba(13,71,161,0.12);">
        <div style="background:linear-gradient(135deg,#072B66 0%,#0D47A1 65%,#2196F3 100%);color:#ffffff;padding:28px 24px;text-align:center;">
          <h1 style="margin:0;font-size:21px;font-weight:800;">${INSTITUTE_NAME_BN} (${INSTITUTE_NAME_EN})</h1>
          <p style="margin:6px 0 0 0;font-size:12px;color:#E3F2FD;">International Islamic Institute • Admission Approved</p>
        </div>
        <div style="padding:28px 24px;">
          <p style="font-size:15px;font-weight:700;margin:0 0 12px 0;">Assalamu Alaikum ${safeName},</p>
          <p style="font-size:14px;line-height:1.7;color:#334155;margin:0 0 16px 0;">
            Congratulations! Your course enrollment application at <strong>${INSTITUTE_NAME_EN} (${INSTITUTE_NAME_BN})</strong> has been officially approved, and your Student Portal account is now active.
          </p>
          <div style="background:#F4F9FF;border:1px solid #90CAF9;border-radius:14px;padding:18px;margin:18px 0;">
            <table style="width:100%;border-collapse:collapse;font-size:13px;color:#072B66;">
              <tr>
                <td style="padding:6px 0;color:#64748b;">Student Name:</td>
                <td style="padding:6px 0;font-weight:700;text-align:right;">${safeName}</td>
              </tr>
              <tr>
                <td style="padding:6px 0;color:#64748b;">Student ID:</td>
                <td style="padding:6px 0;font-weight:800;font-family:monospace;text-align:right;color:#0D47A1;">${safeStudentId}</td>
              </tr>
              <tr>
                <td style="padding:6px 0;color:#64748b;">Enrolled Course:</td>
                <td style="padding:6px 0;font-weight:700;text-align:right;">${safeCourse}</td>
              </tr>
              <tr>
                <td style="padding:6px 0;color:#64748b;">Login Email:</td>
                <td style="padding:6px 0;font-weight:700;text-align:right;">${escapeHtml(toEmail)}</td>
              </tr>
            </table>
          </div>
          <div style="background:#F8FAFC;border-left:4px solid #2196F3;border-radius:0 10px 10px 0;padding:14px 16px;margin:18px 0;font-size:13px;line-height:1.7;color:#334155;">
            <p style="margin:0 0 6px 0;font-weight:700;color:#0D47A1;">Next Steps:</p>
            <ol style="margin:0;padding-left:18px;">
              <li>Sign in to your Student Dashboard using your registered email and password.</li>
              <li>Check your assigned teacher, One-to-One or batch schedule, and live class notices.</li>
              ${isUnpaid ? "<li>Coordinate with administration via WhatsApp or email to complete your tuition fee schedule if not yet settled.</li>" : "<li>Keep your dashboard notifications enabled for class links and monthly progress reports.</li>"}
            </ol>
          </div>
          <div style="text-align:center;margin:24px 0 18px 0;">
            <a href="${loginUrl}" style="display:inline-block;background:linear-gradient(135deg,#0D47A1,#2196F3);color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 28px;border-radius:10px;">
              Login to Student Portal
            </a>
          </div>
          <p style="font-size:12px;line-height:1.6;color:#64748b;margin:0;">
            Login Portal: <a href="${loginUrl}" style="color:#0D47A1;">${loginUrl}</a><br/>
            Student Dashboard: <a href="${dashboardUrl}" style="color:#0D47A1;">${dashboardUrl}</a><br/>
            Need assistance? Reply to ${CONTACT_EMAIL} or message us on WhatsApp at ${CONTACT_WHATSAPP}.
          </p>
        </div>
        <div style="background:#F8FAFC;padding:16px 24px;text-align:center;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;">
          <p style="margin:0 0 4px 0;">&copy; ${new Date().getFullYear()} ${INSTITUTE_NAME_BN} (${INSTITUTE_NAME_EN}). All rights reserved.</p>
          <p style="margin:0;">Email: ${CONTACT_EMAIL} | WhatsApp: ${CONTACT_WHATSAPP}</p>
        </div>
      </div>
    </body>
    </html>
  `;

  return sendRealMail({
    toEmail,
    ccEmails,
    subject: `[${INSTITUTE_NAME_EN}] Welcome! Your Course Enrollment Is Approved (ID: ${studentId || "Active"})`,
    html,
    text: `Assalamu Alaikum ${studentName},\n\nYour enrollment for ${courseTitle} at ${INSTITUTE_NAME_EN} (${INSTITUTE_NAME_BN}) has been approved!\nStudent ID: ${studentId}\nLogin Portal: ${loginUrl}\nStudent Dashboard: ${dashboardUrl}\n\nSign in using your registered email (${toEmail}) and password to view your classes and teacher assignment.\n\nContact: ${CONTACT_EMAIL} | WhatsApp: ${CONTACT_WHATSAPP}`,
    label: "Student Approval Welcome Email",
  });
}

async function sendTeacherWelcomeEmail({
  toEmail,
  teacherName = "Instructor",
  teacherId = "",
  department = "",
}) {
  const safeName = escapeHtml(teacherName || "Instructor");
  const safeTeacherId = escapeHtml(teacherId || "—");
  const safeDept = escapeHtml(department || "Academic Faculty");
  const siteBase = String(BRANDING.siteUrl || "https://quraneon.com").replace(/\/+$/, "");
  const loginUrl = `${siteBase}/login`;
  const dashboardUrl = `${siteBase}/dashboard/teacher/overview`;

  const html = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <title>Welcome to ${INSTITUTE_NAME_EN} Faculty — Application Approved</title>
    </head>
    <body style="font-family:'Segoe UI',Tahoma,Geneva,Verdana,sans-serif;background-color:#E3F2FD;margin:0;padding:20px;color:#072B66;">
      <div style="max-width:600px;margin:0 auto;background:#ffffff;border-radius:18px;overflow:hidden;border:1px solid #90CAF9;box-shadow:0 8px 24px rgba(13,71,161,0.12);">
        <div style="background:linear-gradient(135deg,#072B66 0%,#0D47A1 65%,#2196F3 100%);color:#ffffff;padding:28px 24px;text-align:center;">
          <h1 style="margin:0;font-size:21px;font-weight:800;">${INSTITUTE_NAME_BN} (${INSTITUTE_NAME_EN})</h1>
          <p style="margin:6px 0 0 0;font-size:12px;color:#E3F2FD;">International Islamic Institute • Faculty Onboarding</p>
        </div>
        <div style="padding:28px 24px;">
          <p style="font-size:15px;font-weight:700;margin:0 0 12px 0;">Assalamu Alaikum Ustadh / Ustadhah ${safeName},</p>
          <p style="font-size:14px;line-height:1.7;color:#334155;margin:0 0 16px 0;">
            Welcome to the faculty of <strong>${INSTITUTE_NAME_EN} (${INSTITUTE_NAME_BN})</strong>! Your teacher application has been approved by administration, and your Teacher Portal account is now active.
          </p>
          <div style="background:#F4F9FF;border:1px solid #90CAF9;border-radius:14px;padding:18px;margin:18px 0;">
            <table style="width:100%;border-collapse:collapse;font-size:13px;color:#072B66;">
              <tr>
                <td style="padding:6px 0;color:#64748b;">Instructor Name:</td>
                <td style="padding:6px 0;font-weight:700;text-align:right;">${safeName}</td>
              </tr>
              <tr>
                <td style="padding:6px 0;color:#64748b;">Teacher ID:</td>
                <td style="padding:6px 0;font-weight:800;font-family:monospace;text-align:right;color:#0D47A1;">${safeTeacherId}</td>
              </tr>
              <tr>
                <td style="padding:6px 0;color:#64748b;">Department:</td>
                <td style="padding:6px 0;font-weight:700;text-align:right;">${safeDept}</td>
              </tr>
              <tr>
                <td style="padding:6px 0;color:#64748b;">Login Email:</td>
                <td style="padding:6px 0;font-weight:700;text-align:right;">${escapeHtml(toEmail)}</td>
              </tr>
            </table>
          </div>
          <div style="background:#F8FAFC;border-left:4px solid #2196F3;border-radius:0 10px 10px 0;padding:14px 16px;margin:18px 0;font-size:13px;line-height:1.7;color:#334155;">
            <p style="margin:0 0 6px 0;font-weight:700;color:#0D47A1;">Getting Started:</p>
            <ol style="margin:0;padding-left:18px;">
              <li>Sign in to your Teacher Dashboard using your application email and password.</li>
              <li>Review your profile settings, payment details, and institutional notices.</li>
              <li>View your assigned batches and One-to-One students as administration assigns them, and log daily attendance and monthly progress reports.</li>
            </ol>
          </div>
          <div style="text-align:center;margin:24px 0 18px 0;">
            <a href="${loginUrl}" style="display:inline-block;background:linear-gradient(135deg,#0D47A1,#2196F3);color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 28px;border-radius:10px;">
              Login to Teacher Portal
            </a>
          </div>
          <p style="font-size:12px;line-height:1.6;color:#64748b;margin:0;">
            Login Portal: <a href="${loginUrl}" style="color:#0D47A1;">${loginUrl}</a><br/>
            Teacher Dashboard: <a href="${dashboardUrl}" style="color:#0D47A1;">${dashboardUrl}</a><br/>
            For coordination, contact ${CONTACT_EMAIL} or WhatsApp ${CONTACT_WHATSAPP}.
          </p>
        </div>
        <div style="background:#F8FAFC;padding:16px 24px;text-align:center;border-top:1px solid #e2e8f0;font-size:11px;color:#64748b;">
          <p style="margin:0 0 4px 0;">&copy; ${new Date().getFullYear()} ${INSTITUTE_NAME_BN} (${INSTITUTE_NAME_EN}). All rights reserved.</p>
          <p style="margin:0;">Email: ${CONTACT_EMAIL} | WhatsApp: ${CONTACT_WHATSAPP}</p>
        </div>
      </div>
    </body>
    </html>
  `;

  return sendRealMail({
    toEmail,
    subject: `[${INSTITUTE_NAME_EN}] Welcome to Our Faculty! Teacher Application Approved (ID: ${teacherId || "Active"})`,
    html,
    text: `Assalamu Alaikum ${teacherName},\n\nWelcome to ${INSTITUTE_NAME_EN} (${INSTITUTE_NAME_BN})! Your teacher application has been approved.\nTeacher ID: ${teacherId}\nDepartment: ${department}\nLogin Portal: ${loginUrl}\nTeacher Dashboard: ${dashboardUrl}\n\nSign in using your email (${toEmail}) and password to access your Teacher Dashboard.\n\nContact: ${CONTACT_EMAIL} | WhatsApp: ${CONTACT_WHATSAPP}`,
    label: "Teacher Approval Welcome Email",
  });
}

module.exports = {
  verifySmtpConnection,
  resolveStudentEmailRecipients,
  sendOtpEmail,
  sendPasswordResetEmail,
  sendEnrollmentOtpEmail,
  sendRegisterOtpEmail,
  sendTeacherApplicationOtpEmail,
  sendGuardianFeeReminderEmail,
  sendFeeVoucherReceiptEmail,
  sendCustomStudentNoticeEmail,
  sendContactInquiryEmail,
  sendStudentWelcomeEmail,
  sendTeacherWelcomeEmail,
};
