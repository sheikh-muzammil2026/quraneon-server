const { ObjectId } = require("mongodb");
const { getSadaqahAccountsCollection } = require("../config/db");
const { recordAuditLog } = require("../services/auditLog.service");
const {
  getCloudinaryConfig,
  uploadToCloudinary,
  destroyFromCloudinary,
} = require("../utils/cloudinary");

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_DATA_URI_LENGTH = 7.5 * 1024 * 1024;

function serializeAccount(doc) {
  if (!doc) return null;
  return {
    ...doc,
    _id: String(doc._id),
    accountTitle: doc.accountTitle || doc.bankName || "",
    bankName: doc.bankName || "",
    accountName: doc.accountName || "",
    accountNumber: doc.accountNumber || "",
    branchName: doc.branchName || "",
    routingOrSwift: doc.routingOrSwift || "",
    country: doc.country || "",
    countryCode: String(doc.countryCode || "").toUpperCase().trim(),
    currency: String(doc.currency || "USD").toUpperCase().trim(),
    email: doc.email || "",
    phone: doc.phone || "",
    sadaqahCategory: doc.sadaqahCategory || "General Sadaqah",
    description: doc.description || "",
    imageUrl: doc.imageUrl || "",
    imagePublicId: doc.imagePublicId || null,
    videoUrl: doc.videoUrl || "",
    isActive: doc.isActive !== false,
    displayOrder: Number.isFinite(Number(doc.displayOrder)) ? Number(doc.displayOrder) : 0,
  };
}

// GET /api/sadaqah (?activeOnly=true)
async function getSadaqahAccounts(req, res) {
  try {
    const col = getSadaqahAccountsCollection();
    const activeOnly = String(req.query?.activeOnly || "").toLowerCase() === "true";
    const query = activeOnly ? { isActive: { $ne: false } } : {};
    const docs = await col
      .find(query)
      .sort({ displayOrder: 1, createdAt: -1 })
      .toArray();

    const accounts = docs.map(serializeAccount);
    return res.json({
      success: true,
      count: accounts.length,
      accounts,
    });
  } catch (error) {
    console.error("GET /api/sadaqah error:", error);
    return res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// POST /api/sadaqah/upload-image (Admin / Super Admin)
async function uploadSadaqahImage(req, res) {
  try {
    const { fileData, fileName, fileSize } = req.body || {};
    if (!fileData || typeof fileData !== "string") {
      return res.status(400).json({
        success: false,
        message: "অনুগ্রহ করে একটি ছবি (.jpg, .png, .webp) নির্বাচন করুন।",
      });
    }
    if (
      fileData.length > MAX_IMAGE_DATA_URI_LENGTH ||
      (typeof fileSize === "number" && fileSize > MAX_IMAGE_BYTES)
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
      folder: "imadrasah/sadaqah",
      resourceType: "image",
      publicId: `sadaqah_${Date.now()}`,
    });

    return res.status(200).json({
      success: true,
      url: uploaded.url,
      publicId: uploaded.publicId,
      fileName: fileName || uploaded.publicId,
    });
  } catch (error) {
    console.error("POST /api/sadaqah/upload-image error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "ছবি আপলোড করতে সমস্যা হয়েছে।",
    });
  }
}

// POST /api/sadaqah (Admin / Super Admin)
async function createSadaqahAccount(req, res) {
  try {
    const {
      accountTitle,
      bankName,
      accountName,
      accountNumber,
      branchName,
      routingOrSwift,
      country,
      countryCode,
      currency,
      email,
      phone,
      sadaqahCategory,
      description,
      imageUrl,
      imagePublicId,
      videoUrl,
      isActive,
      displayOrder,
    } = req.body || {};

    const cleanBank = String(bankName || accountTitle || "").trim();
    const cleanCountry = String(country || "").trim();
    if (!cleanBank || !cleanCountry) {
      return res.status(400).json({
        success: false,
        message: "ব্যাংক/অ্যাকাউন্টের নাম এবং দেশের নাম আবশ্যক।",
      });
    }

    const now = new Date();
    const doc = {
      accountTitle: String(accountTitle || cleanBank).trim(),
      bankName: cleanBank,
      accountName: String(accountName || "").trim(),
      accountNumber: String(accountNumber || "").trim(),
      branchName: String(branchName || "").trim(),
      routingOrSwift: String(routingOrSwift || "").trim(),
      country: cleanCountry,
      countryCode: String(countryCode || "").toUpperCase().trim().slice(0, 3),
      currency: String(currency || "USD").toUpperCase().trim(),
      email: String(email || "").trim().toLowerCase(),
      phone: String(phone || "").trim(),
      sadaqahCategory: String(sadaqahCategory || "General Sadaqah").trim(),
      description: String(description || "").trim(),
      imageUrl: String(imageUrl || "").trim(),
      imagePublicId: imagePublicId ? String(imagePublicId).trim() : null,
      videoUrl: String(videoUrl || "").trim(),
      isActive: isActive !== false,
      displayOrder: Number.isFinite(Number(displayOrder)) ? Number(displayOrder) : 0,
      createdBy: req.user?.name || req.user?.email || "Admin",
      createdAt: now,
      updatedAt: now,
    };

    const col = getSadaqahAccountsCollection();
    const result = await col.insertOne(doc);
    const saved = serializeAccount({ ...doc, _id: result.insertedId });

    await recordAuditLog({
      actor: req.user,
      action: "SADAQAH_ACCOUNT_CREATED",
      target: {
        type: "sadaqah_account",
        id: String(result.insertedId),
        name: `${doc.bankName} (${doc.country})`,
      },
      details: {
        country: doc.country,
        sadaqahCategory: doc.sadaqahCategory,
      },
      ip: req.ip,
    }).catch(() => {});

    return res.status(201).json({
      success: true,
      message: "সাদাকাহ ও ব্যাংক অ্যাকাউন্ট সফলভাবে যুক্ত হয়েছে।",
      account: saved,
    });
  } catch (error) {
    console.error("POST /api/sadaqah error:", error);
    return res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// PATCH /api/sadaqah/:id (Admin / Super Admin)
async function updateSadaqahAccount(req, res) {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid Account ID" });
    }
    const col = getSadaqahAccountsCollection();
    const objectId = new ObjectId(id);
    const existing = await col.findOne({ _id: objectId });
    if (!existing) {
      return res.status(404).json({ success: false, message: "অ্যাকাউন্ট পাওয়া যায়নি।" });
    }

    const body = req.body || {};
    const fields = [
      "accountTitle",
      "bankName",
      "accountName",
      "accountNumber",
      "branchName",
      "routingOrSwift",
      "country",
      "email",
      "phone",
      "sadaqahCategory",
      "description",
      "imageUrl",
      "videoUrl",
    ];
    const updateFields = { updatedAt: new Date() };
    for (const f of fields) {
      if (body[f] !== undefined) {
        updateFields[f] =
          f === "email"
            ? String(body[f] || "").trim().toLowerCase()
            : String(body[f] || "").trim();
      }
    }
    if (body.countryCode !== undefined) {
      updateFields.countryCode = String(body.countryCode || "").toUpperCase().trim().slice(0, 3);
    }
    if (body.currency !== undefined) {
      updateFields.currency = String(body.currency || "USD").toUpperCase().trim();
    }
    if (body.imagePublicId !== undefined) {
      updateFields.imagePublicId = body.imagePublicId ? String(body.imagePublicId).trim() : null;
    }
    if (typeof body.isActive === "boolean") updateFields.isActive = body.isActive;
    if (body.displayOrder !== undefined && Number.isFinite(Number(body.displayOrder))) {
      updateFields.displayOrder = Number(body.displayOrder);
    }

    await col.updateOne({ _id: objectId }, { $set: updateFields });
    const updated = await col.findOne({ _id: objectId });

    await recordAuditLog({
      actor: req.user,
      action: "SADAQAH_ACCOUNT_UPDATED",
      target: {
        type: "sadaqah_account",
        id: String(objectId),
        name: updated?.bankName || existing.bankName || "",
      },
      details: { country: updated?.country, isActive: updated?.isActive },
      ip: req.ip,
    }).catch(() => {});

    return res.json({
      success: true,
      message: "সাদাকাহ অ্যাকাউন্ট হালনাগাদ হয়েছে।",
      account: serializeAccount(updated),
    });
  } catch (error) {
    console.error("PATCH /api/sadaqah/:id error:", error);
    return res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

// DELETE /api/sadaqah/:id (Admin / Super Admin)
async function deleteSadaqahAccount(req, res) {
  try {
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "Invalid Account ID" });
    }
    const col = getSadaqahAccountsCollection();
    const objectId = new ObjectId(id);
    const existing = await col.findOne({ _id: objectId });
    if (!existing) {
      return res.status(404).json({ success: false, message: "অ্যাকাউন্ট পাওয়া যায়নি।" });
    }

    await col.deleteOne({ _id: objectId });

    if (existing.imagePublicId && getCloudinaryConfig().isConfigured) {
      destroyFromCloudinary({
        publicId: existing.imagePublicId,
        resourceType: "image",
      }).catch(() => {});
    }

    await recordAuditLog({
      actor: req.user,
      action: "SADAQAH_ACCOUNT_DELETED",
      target: {
        type: "sadaqah_account",
        id: String(objectId),
        name: existing.bankName || "",
      },
      details: { country: existing.country },
      ip: req.ip,
    }).catch(() => {});

    return res.json({
      success: true,
      message: "সাদাকাহ অ্যাকাউন্ট মুছে ফেলা হয়েছে।",
    });
  } catch (error) {
    console.error("DELETE /api/sadaqah/:id error:", error);
    return res.status(500).json({ success: false, message: "Internal Server Error" });
  }
}

module.exports = {
  getSadaqahAccounts,
  uploadSadaqahImage,
  createSadaqahAccount,
  updateSadaqahAccount,
  deleteSadaqahAccount,
};
