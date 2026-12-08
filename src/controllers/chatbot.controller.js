/**
 * Express Chatbot Controller
 * Institutional Q&A endpoint with in-memory rate limiting and optional LLM integration
 */

const { BRANDING } = require("../config/branding");

const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX_REQUESTS = 20;
const rateLimitMap = new Map();

function checkRateLimit(clientKey) {
  const now = Date.now();
  const windowStart = now - RATE_LIMIT_WINDOW_MS;

  if (rateLimitMap.size > 1000) {
    for (const [k, list] of rateLimitMap.entries()) {
      const valid = list.filter((t) => t > windowStart);
      if (valid.length === 0) rateLimitMap.delete(k);
      else rateLimitMap.set(k, valid);
    }
  }

  const timestamps = (rateLimitMap.get(clientKey) || []).filter((t) => t > windowStart);
  if (timestamps.length >= RATE_LIMIT_MAX_REQUESTS) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((timestamps[0] + RATE_LIMIT_WINDOW_MS - now) / 1000)
    );
    return { allowed: false, retryAfterSec, remaining: 0 };
  }

  timestamps.push(now);
  rateLimitMap.set(clientKey, timestamps);
  return {
    allowed: true,
    retryAfterSec: 0,
    remaining: RATE_LIMIT_MAX_REQUESTS - timestamps.length,
  };
}

const INSTITUTE = {
  nameBn: BRANDING.nameBn,
  nameEn: BRANDING.nameEn,
  shortBn: BRANDING.shortBn,
  shortEn: BRANDING.shortEn,
  email: BRANDING.contactEmail,
  phone: BRANDING.contactPhone,
  courses: [
    "1. কুরআন পাঠের ভিত্তি (Quran Reading Foundations) — $63/মাস ($7/ঘণ্টা), ৩ মাস, সপ্তাহে ৪ দিন (৪৫ মিনিট)",
    "2. কুরআন তিলাওয়াত ও তাজবিদ (Quran Recitation & Tajweed) — $72/মাস ($8/ঘণ্টা), ৬ মাস, সপ্তাহে ৩ দিন (৪৫ মিনিট)",
    "3. হিফজুল কুরআন কর্মসূচি (Hifz Program) — $90/মাস ($10/ঘণ্টা), ১–২ বছর, সপ্তাহে ৫ দিন (৪৫ মিনিট)",
  ],
};

function fallbackReply(message) {
  const text = String(message || "");
  if (/(নারী|মহিলা|শিক্ষিকা|female|sister|women)/i.test(text)) {
    return {
      reply: `হ্যাঁ, ${INSTITUTE.shortBn}-এ নারী শিক্ষার্থীদের জন্য সম্পূর্ণ পর্দা ও শারঈ পরিবেশে আন্তর্জাতিক সনদপ্রাপ্ত নারী শিক্ষিকা দ্বারা পরিচালিত পৃথক ব্যাচ ও ওয়ান টু ওয়ান ক্লাসের ব্যবস্থা রয়েছে।`,
      links: [{ label: "কোর্সসমূহ দেখুন", href: "/courses" }],
    };
  }
  if (/(কোর্স|ফি|হিফজ|তাজবিদ|course|fee|price|hifz|tajweed)/i.test(text)) {
    return {
      reply: `আমাদের ৩টি মূল অনলাইন লাইভ কোর্স:\n\n${INSTITUTE.courses.join("\n")}\n\nপ্রথম ৩ দিনের মধ্যে ১০০% রিফান্ড গ্যারান্টি রয়েছে।`,
      links: [{ label: "সকল কোর্স দেখুন", href: "/courses" }],
    };
  }
  if (/(ভর্তি|আবেদন|admission|enroll|register)/i.test(text)) {
    return {
      reply: `ভর্তির জন্য প্রথমে অ্যাকাউন্ট রেজিস্টার/লগইন করে কোর্সসমূহ পেজ থেকে অনলাইন ভর্তি ফরম জমা দিন। অনুমোদনের পর আপনার শিক্ষার্থী আইডি (0401+) ও লাইভ ক্লাস লিংক ড্যাশবোর্ডে যুক্ত হবে।`,
      links: [
        { label: "কোর্সসমূহ", href: "/courses" },
        { label: "ভর্তি নীতিমালা", href: "/policies#admission" },
      ],
    };
  }
  if (/(যোগাযোগ|ফোন|হোয়াটসঅ্যাপ|ইমেইল|contact|phone|whatsapp|email)/i.test(text)) {
    return {
      reply: `২৪/৭ অনলাইন ও হোয়াটসঅ্যাপ সাপোর্ট:\n• হোয়াটসঅ্যাপ / ফোন: ${INSTITUTE.phone}\n• ইমেইল: ${INSTITUTE.email}`,
      links: [{ label: "যোগাযোগ পেজ", href: "/contact" }],
    };
  }
  return {
    reply: `আস-সালামু আলাইকুম! ${INSTITUTE.shortBn}-এ স্বাগতম। আমাদের অনলাইন কোর্স, ফি, ভর্তি প্রক্রিয়া, ক্লাসের সময়সূচি, নারী শিক্ষিকা ব্যাচ অথবা যোগাযোগ (${INSTITUTE.phone} / ${INSTITUTE.email}) সম্পর্কে যেকোনো প্রশ্ন করুন।`,
    links: [{ label: "কোর্সসমূহ দেখুন", href: "/courses" }],
  };
}

async function handleChat(req, res) {
  try {
    const clientIp =
      (req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
      req.ip ||
      "anonymous";

    const rate = checkRateLimit(clientIp);
    if (!rate.allowed) {
      res.set("Retry-After", String(rate.retryAfterSec));
      return res.status(429).json({
        success: false,
        message: `অনুগ্রহ করে ${rate.retryAfterSec} সেকেন্ড পর আবার চেষ্টা করুন।`,
      });
    }

    const rawMessage = typeof req.body?.message === "string" ? req.body.message.trim() : "";
    if (!rawMessage) {
      return res.status(400).json({
        success: false,
        message: "অনুগ্রহ করে আপনার প্রশ্নটি লিখুন।",
      });
    }
    if (rawMessage.length > 600) {
      return res.status(400).json({
        success: false,
        message: "প্রশ্নটি ৬০০ অক্ষরের মধ্যে লিখুন।",
      });
    }

    const result = fallbackReply(rawMessage);
    res.set("X-RateLimit-Remaining", String(rate.remaining));
    return res.json({
      success: true,
      reply: result.reply,
      links: result.links || [],
      source: "knowledge-base",
    });
  } catch (error) {
    console.error("Chatbot controller error:", error);
    return res.status(500).json({
      success: false,
      message: "দুঃখিত, এই মুহূর্তে উত্তর দিতে সমস্যা হচ্ছে।",
    });
  }
}

module.exports = { handleChat };
