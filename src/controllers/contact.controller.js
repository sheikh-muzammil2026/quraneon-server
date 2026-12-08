const { getContactMessagesCollection } = require("../config/db");
const { BRANDING } = require("../config/branding");
const { validateEmailSyntax } = require("../utils/emailVerify");
const { sendContactInquiryEmail } = require("../utils/mailer");

/**
 * POST /api/contact
 * Validates contact submission, persists to MongoDB `contact_messages`,
 * and delivers an HTML inquiry email to the official institution email with replyTo set to the sender.
 */
async function submitContactMessage(req, res) {
  try {
    const { name, email, phone, countryCode, country, subject, message } = req.body || {};

    const cleanName = String(name || "").trim();
    const rawEmail = String(email || "").trim();
    const cleanCountry = String(country || "").trim();
    const cleanSubject = String(subject || "General Inquiry").trim();
    const cleanMessage = String(message || "").trim();
    const combinedPhone = String(
      phone && countryCode && !String(phone).trim().startsWith("+")
        ? `${String(countryCode).trim()} ${String(phone).trim()}`
        : phone || ""
    ).trim();

    if (!cleanName || cleanName.length < 2) {
      return res.status(400).json({
        success: false,
        message: "Please provide your full name.",
      });
    }

    const emailCheck = validateEmailSyntax(rawEmail);
    if (!emailCheck.isValid) {
      return res.status(400).json({
        success: false,
        message: emailCheck.message || "Please provide a valid email address.",
      });
    }

    if (!cleanCountry) {
      return res.status(400).json({
        success: false,
        message: "Please select or enter your country.",
      });
    }

    if (!cleanMessage || cleanMessage.length < 5) {
      return res.status(400).json({
        success: false,
        message: "Please enter your message or inquiry details.",
      });
    }

    const normalizedEmail = emailCheck.normalized;
    const recipientEmail = String(
      process.env.CONTACT_EMAIL || BRANDING.contactEmail || ""
    ).trim();

    const now = new Date();
    const doc = {
      name: cleanName,
      email: normalizedEmail,
      phone: combinedPhone,
      country: cleanCountry,
      subject: cleanSubject,
      message: cleanMessage,
      recipientEmail,
      status: "new",
      emailSent: false,
      messageId: null,
      emailError: null,
      ip: req.ip || null,
      createdAt: now,
      updatedAt: now,
    };

    const col = getContactMessagesCollection();
    const insertRes = await col.insertOne(doc);
    const insertedId = String(insertRes.insertedId);

    try {
      const mailRes = await sendContactInquiryEmail({
        name: cleanName,
        email: normalizedEmail,
        phone: combinedPhone,
        country: cleanCountry,
        subject: cleanSubject,
        message: cleanMessage,
        recipientEmail,
      });

      await col.updateOne(
        { _id: insertRes.insertedId },
        {
          $set: {
            emailSent: true,
            messageId: mailRes?.messageId || null,
            sentAt: new Date(),
            updatedAt: new Date(),
          },
        }
      );

      return res.status(201).json({
        success: true,
        id: insertedId,
        emailSent: true,
        message:
          "Your message has been sent successfully! Our team will reply to your email shortly.",
      });
    } catch (mailErr) {
      const errMsg = mailErr?.message || "Failed to deliver email notification.";
      await col
        .updateOne(
          { _id: insertRes.insertedId },
          {
            $set: {
              emailSent: false,
              emailError: errMsg,
              updatedAt: new Date(),
            },
          }
        )
        .catch(() => {});

      const status = mailErr?.code === "SMTP_NOT_CONFIGURED" ? 503 : 502;
      return res.status(status).json({
        success: false,
        id: insertedId,
        savedToDb: true,
        emailSent: false,
        message:
          mailErr?.code === "SMTP_NOT_CONFIGURED"
            ? "Email server is not configured. Please contact us directly via email or WhatsApp."
            : "Your message could not be emailed right now. Please try again or reach us directly via email/WhatsApp.",
      });
    }
  } catch (error) {
    console.error("POST /api/contact error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to process your contact message. Please try again later.",
    });
  }
}

/**
 * GET /api/contact
 * Admin inbox listing of submitted contact messages
 */
async function getContactMessages(req, res) {
  try {
    const col = getContactMessagesCollection();
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 100));
    const messages = await col
      .find({})
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();

    return res.json({
      success: true,
      count: messages.length,
      messages: messages.map((m) => ({ ...m, _id: String(m._id) })),
    });
  } catch (error) {
    console.error("GET /api/contact error:", error);
    return res.status(500).json({
      success: false,
      message: "Failed to load contact messages.",
    });
  }
}

module.exports = {
  submitContactMessage,
  getContactMessages,
};
