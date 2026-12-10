const { ObjectId } = require("mongodb");
const { getTestimonialsCollection } = require("../config/db");
const { recordAuditLog } = require("../services/auditLog.service");
const {
  getCloudinaryConfig,
  uploadToCloudinary,
  destroyFromCloudinary,
} = require("../utils/cloudinary");

const MAX_AVATAR_BYTES = 5 * 1024 * 1024; // 5MB
const MAX_AVATAR_DATA_URI_LENGTH = 7.5 * 1024 * 1024;

function clampRating(val) {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return 5;
  return Math.min(5, Math.max(1, n));
}

function serializeTestimonial(doc) {
  if (!doc) return null;
  return {
    ...doc,
    _id: String(doc._id),
    reviewerName: doc.reviewerName || doc.name || "",
    role: doc.role || "",
    country: doc.country || "",
    rating: clampRating(doc.rating ?? 5),
    avatarUrl: doc.avatarUrl || doc.avatar || doc.image || "",
    avatarPublicId: doc.avatarPublicId || null,
    textBn: doc.textBn || doc.text || doc.review || "",
    textEn: doc.textEn || "",
    textAr: doc.textAr || "",
    isVisible: doc.isVisible !== false,
    displayOrder: Number.isFinite(Number(doc.displayOrder)) ? Number(doc.displayOrder) : 0,
  };
}

// Get all testimonials (supports ?visibleOnly=true for public homepage)
async function getAllTestimonials(req, res) {
  try {
    const testimonialsCollection = getTestimonialsCollection();
    const visibleOnly = String(req.query?.visibleOnly || "").toLowerCase() === "true";
    const query = visibleOnly ? { isVisible: { $ne: false } } : {};

    const docs = await testimonialsCollection
      .find(query)
      .sort({ displayOrder: 1, createdAt: -1 })
      .toArray();

    const testimonials = docs.map(serializeTestimonial);
    return res.json({
      success: true,
      count: testimonials.length,
      testimonials,
    });
  } catch (error) {
    console.error("Error fetching testimonials:", error);
    return res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// Upload reviewer avatar image to Cloudinary (Admin / Super Admin)
async function uploadTestimonialAvatar(req, res) {
  try {
    const { fileData, fileName, fileSize } = req.body || {};
    if (!fileData || typeof fileData !== "string") {
      return res.status(400).json({
        success: false,
        message: "অনুগ্রহ করে একটি ছবি (.jpg, .jpeg, .png, .webp) নির্বাচন করুন।",
      });
    }

    if (
      fileData.length > MAX_AVATAR_DATA_URI_LENGTH ||
      (typeof fileSize === "number" && fileSize > MAX_AVATAR_BYTES)
    ) {
      return res.status(400).json({
        success: false,
        message: "ছবির আকার সর্বোচ্চ ৫ মেগাবাইটের মধ্যে হতে হবে।",
      });
    }

    if (!getCloudinaryConfig().isConfigured) {
      return res.status(503).json({
        success: false,
        message: "Cloudinary কনফিগারেশন পাওয়া যায়নি।",
      });
    }

    const uploaded = await uploadToCloudinary({
      file: fileData,
      folder: "imadrasah/testimonials",
      resourceType: "image",
      publicId: `review_avatar_${Date.now()}`,
    });

    return res.status(200).json({
      success: true,
      url: uploaded.url,
      publicId: uploaded.publicId,
      fileName: fileName || uploaded.publicId,
    });
  } catch (error) {
    console.error("Error uploading testimonial avatar:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "ছবি আপলোড করতে সমস্যা হয়েছে।",
    });
  }
}

// Create testimonial (Admin / Super Admin)
async function createTestimonial(req, res) {
  try {
    const {
      reviewerName,
      name,
      role,
      country,
      rating,
      avatarUrl,
      avatarPublicId,
      textBn,
      textEn,
      textAr,
      isVisible,
      displayOrder,
    } = req.body || {};

    const cleanName = String(reviewerName || name || "").trim();
    const cleanTextBn = String(textBn || "").trim();
    const cleanTextEn = String(textEn || "").trim();
    const cleanTextAr = String(textAr || "").trim();

    if (!cleanName) {
      return res.status(400).json({
        success: false,
        message: "রিভিউদাতার নাম আবশ্যক।",
      });
    }

    if (!cleanTextBn && !cleanTextEn && !cleanTextAr) {
      return res.status(400).json({
        success: false,
        message: "কমপক্ষে একটি ভাষায় (বাংলা, ইংরেজি বা আরবি) রিভিউ টেক্সট প্রদান করুন।",
      });
    }

    const now = new Date();
    const testimonialData = {
      reviewerName: cleanName,
      role: String(role || "").trim(),
      country: String(country || "").trim(),
      rating: clampRating(rating ?? 5),
      avatarUrl: String(avatarUrl || "").trim(),
      avatarPublicId: avatarPublicId ? String(avatarPublicId).trim() : null,
      textBn: cleanTextBn,
      textEn: cleanTextEn,
      textAr: cleanTextAr,
      isVisible: isVisible !== false,
      displayOrder: Number.isFinite(Number(displayOrder)) ? Number(displayOrder) : 0,
      createdBy: req.user?.name || req.user?.email || "Admin",
      createdAt: now,
      updatedAt: now,
    };

    const testimonialsCollection = getTestimonialsCollection();
    const result = await testimonialsCollection.insertOne(testimonialData);
    const saved = serializeTestimonial({ ...testimonialData, _id: result.insertedId });

    await recordAuditLog({
      actor: req.user,
      action: "TESTIMONIAL_CREATED",
      target: {
        type: "testimonial",
        id: String(result.insertedId),
        name: cleanName,
      },
      details: {
        country: testimonialData.country,
        rating: testimonialData.rating,
        isVisible: testimonialData.isVisible,
      },
      ip: req.ip,
    }).catch(() => {});

    return res.status(201).json({
      success: true,
      message: "রিভিউ সফলভাবে যুক্ত করা হয়েছে।",
      insertedId: String(result.insertedId),
      testimonial: saved,
      data: saved,
    });
  } catch (error) {
    console.error("Error creating testimonial:", error);
    return res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// Update testimonial or toggle visibility (Admin / Super Admin)
async function updateTestimonial(req, res) {
  try {
    const testimonialsCollection = getTestimonialsCollection();
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid Testimonial ID" });
    }

    const objectId = new ObjectId(id);
    const existing = await testimonialsCollection.findOne({ _id: objectId });
    if (!existing) {
      return res.status(404).json({ success: false, message: "রিভিউটি খুঁজে পাওয়া যায়নি।" });
    }

    const {
      reviewerName,
      name,
      role,
      country,
      rating,
      avatarUrl,
      avatarPublicId,
      textBn,
      textEn,
      textAr,
      isVisible,
      displayOrder,
    } = req.body || {};

    const updateFields = { updatedAt: new Date() };

    if (reviewerName !== undefined || name !== undefined) {
      const cleanName = String(reviewerName ?? name ?? "").trim();
      if (!cleanName) {
        return res.status(400).json({ success: false, message: "রিভিউদাতার নাম আবশ্যক।" });
      }
      updateFields.reviewerName = cleanName;
    }
    if (role !== undefined) updateFields.role = String(role || "").trim();
    if (country !== undefined) updateFields.country = String(country || "").trim();
    if (rating !== undefined) updateFields.rating = clampRating(rating);
    if (avatarUrl !== undefined) updateFields.avatarUrl = String(avatarUrl || "").trim();
    if (avatarPublicId !== undefined) {
      updateFields.avatarPublicId = avatarPublicId ? String(avatarPublicId).trim() : null;
    }
    if (textBn !== undefined) updateFields.textBn = String(textBn || "").trim();
    if (textEn !== undefined) updateFields.textEn = String(textEn || "").trim();
    if (textAr !== undefined) updateFields.textAr = String(textAr || "").trim();
    if (typeof isVisible === "boolean") updateFields.isVisible = isVisible;
    if (displayOrder !== undefined && Number.isFinite(Number(displayOrder))) {
      updateFields.displayOrder = Number(displayOrder);
    }

    const finalTextBn = updateFields.textBn !== undefined ? updateFields.textBn : existing.textBn || "";
    const finalTextEn = updateFields.textEn !== undefined ? updateFields.textEn : existing.textEn || "";
    const finalTextAr = updateFields.textAr !== undefined ? updateFields.textAr : existing.textAr || "";

    if (!finalTextBn && !finalTextEn && !finalTextAr) {
      return res.status(400).json({
        success: false,
        message: "কমপক্ষে একটি ভাষায় (বাংলা, ইংরেজি বা আরবি) রিভিউ টেক্সট প্রদান করুন।",
      });
    }

    await testimonialsCollection.updateOne({ _id: objectId }, { $set: updateFields });
    const updated = await testimonialsCollection.findOne({ _id: objectId });

    await recordAuditLog({
      actor: req.user,
      action: "TESTIMONIAL_UPDATED",
      target: {
        type: "testimonial",
        id: String(objectId),
        name: updated?.reviewerName || existing.reviewerName || "",
      },
      details: {
        isVisible: updated?.isVisible,
        rating: updated?.rating,
      },
      ip: req.ip,
    }).catch(() => {});

    return res.json({
      success: true,
      message: "রিভিউ সফলভাবে হালনাগাদ করা হয়েছে।",
      testimonial: serializeTestimonial(updated),
    });
  } catch (error) {
    console.error("Error updating testimonial:", error);
    return res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// Delete testimonial (Admin / Super Admin)
async function deleteTestimonial(req, res) {
  try {
    const testimonialsCollection = getTestimonialsCollection();
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid Testimonial ID" });
    }

    const objectId = new ObjectId(id);
    const existing = await testimonialsCollection.findOne({ _id: objectId });
    if (!existing) {
      return res.status(404).json({ success: false, message: "রিভিউটি খুঁজে পাওয়া যায়নি।" });
    }

    const result = await testimonialsCollection.deleteOne({ _id: objectId });

    if (existing.avatarPublicId && getCloudinaryConfig().isConfigured) {
      destroyFromCloudinary({
        publicId: existing.avatarPublicId,
        resourceType: "image",
      }).catch(() => {});
    }

    await recordAuditLog({
      actor: req.user,
      action: "TESTIMONIAL_DELETED",
      target: {
        type: "testimonial",
        id: String(objectId),
        name: existing.reviewerName || existing.name || "",
      },
      details: {},
      ip: req.ip,
    }).catch(() => {});

    return res.json({
      success: true,
      message: "রিভিউ স্থায়ীভাবে মুছে ফেলা হয়েছে।",
      result,
    });
  } catch (error) {
    console.error("Error deleting testimonial:", error);
    return res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

module.exports = {
  getAllTestimonials,
  uploadTestimonialAvatar,
  createTestimonial,
  updateTestimonial,
  deleteTestimonial,
};
