const { ObjectId } = require("mongodb");
const { getEbooksCollection } = require("../config/db");
const {
  getCloudinaryConfig,
  uploadToCloudinary,
  destroyFromCloudinary,
  parseCloudinaryAssetFromUrl,
  buildCloudinaryDownloadUrl,
} = require("../utils/cloudinary");
const { BRANDING } = require("../config/branding");

const DEFAULT_COVER_IMAGE =
  "https://images.unsplash.com/photo-1609599006353-e629aaabfeae?q=80&w=600&auto=format&fit=crop";

const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10MB
const MAX_PDF_DATA_URI_LENGTH = 14.5 * 1024 * 1024;
const MAX_COVER_BYTES = 5 * 1024 * 1024; // 5MB
const MAX_COVER_DATA_URI_LENGTH = 7.5 * 1024 * 1024;

const ALLOWED_IMAGE_MIMES = [
  "data:image/jpeg;base64,",
  "data:image/jpg;base64,",
  "data:image/png;base64,",
  "data:image/webp;base64,",
];

function formatBytesLabel(bytes) {
  const num = Number(bytes) || 0;
  if (num <= 0) return "";
  if (num < 1024 * 1024) return `${Math.max(1, Math.round(num / 1024))} KB`;
  return `${(num / (1024 * 1024)).toFixed(2)} MB`;
}

function sanitizePdfPublicId(fileName) {
  const base = String(fileName || "ebook")
    .replace(/\.pdf$/i, "")
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 48);
  return `${base || "ebook"}_${Date.now()}.pdf`;
}

function normalizeEbook(doc) {
  if (!doc) return null;
  const id = String(doc._id || doc.id || "");
  const coverImage = String(doc.coverImage || doc.image || DEFAULT_COVER_IMAGE).trim() || DEFAULT_COVER_IMAGE;
  return {
    _id: id,
    id,
    title: String(doc.title || doc.titleBn || "ই-বুক").trim(),
    author: String(doc.author || `${BRANDING.nameBn} শিক্ষা প্যানেল`).trim(),
    category: String(doc.category || "কুরআন শিক্ষা").trim(),
    description: String(doc.description || "").trim(),
    coverImage,
    image: coverImage,
    pdfUrl: String(doc.pdfUrl || doc.downloadUrl || "").trim(),
    pdfPublicId: doc.pdfPublicId || null,
    coverPublicId: doc.coverPublicId || null,
    fileSize: String(doc.fileSize || "").trim(),
    pages: String(doc.pages || "").trim(),
    price: String(doc.price || "ফ্রি").trim(),
    createdBy: doc.createdBy || null,
    createdAt: doc.createdAt ? new Date(doc.createdAt).toISOString() : null,
    updatedAt: doc.updatedAt ? new Date(doc.updatedAt).toISOString() : null,
  };
}

// Get all eBooks (Public — optional search, category, limit)
async function getAllEbooks(req, res) {
  try {
    const ebooksCollection = getEbooksCollection();
    const query = {};
    if (req.query.search) {
      const rx = { $regex: String(req.query.search).trim(), $options: "i" };
      query.$or = [{ title: rx }, { author: rx }, { category: rx }, { description: rx }];
    }
    if (req.query.category && req.query.category !== "all" && req.query.category !== "সকল") {
      query.category = String(req.query.category).trim();
    }

    let cursor = ebooksCollection.find(query).sort({ createdAt: -1 });
    const limit = parseInt(req.query.limit, 10);
    if (!Number.isNaN(limit) && limit > 0) {
      cursor = cursor.limit(limit);
    }

    const ebooks = await cursor.toArray();
    res.json(ebooks.map(normalizeEbook));
  } catch (error) {
    console.error("Error fetching eBooks:", error);
    res.status(500).json({ success: false, message: "ই-বুক তালিকা লোড করতে সমস্যা হয়েছে।" });
  }
}

// Get single eBook by ID (Public)
async function getEbookById(req, res) {
  try {
    const ebooksCollection = getEbooksCollection();
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "অবৈধ ই-বুক আইডি।" });
    }
    const ebook = await ebooksCollection.findOne({ _id: new ObjectId(id) });
    if (!ebook) {
      return res.status(404).json({ success: false, message: "ই-বুকটি খুঁজে পাওয়া যায়নি।" });
    }
    res.json(normalizeEbook(ebook));
  } catch (error) {
    console.error("Error fetching eBook:", error);
    res.status(500).json({ success: false, message: "ই-বুক লোড করতে সমস্যা হয়েছে।" });
  }
}

// Upload E-Book PDF to Cloudinary raw storage (Admin)
async function uploadEbookPdf(req, res) {
  try {
    const { fileData, fileName, fileSize } = req.body || {};
    if (!fileData || typeof fileData !== "string") {
      return res.status(400).json({
        success: false,
        message: "অনুগ্রহ করে একটি পিডিএফ (.pdf) ফাইল নির্বাচন করুন।",
      });
    }

    const hasPdfMime =
      fileData.startsWith("data:application/pdf;base64,") ||
      fileData.startsWith("data:application/octet-stream;base64,");
    const hasPdfExt = /\.pdf$/i.test(String(fileName || ""));

    if (!hasPdfMime && !hasPdfExt) {
      return res.status(400).json({
        success: false,
        message: "শুধুমাত্র পিডিএফ (.pdf) ফাইল আপলোড করা যাবে।",
      });
    }

    if (
      fileData.length > MAX_PDF_DATA_URI_LENGTH ||
      (typeof fileSize === "number" && fileSize > MAX_PDF_BYTES)
    ) {
      return res.status(400).json({
        success: false,
        message: "পিডিএফ ফাইলের আকার সর্বোচ্চ ১০ মেগাবাইটের মধ্যে হতে হবে।",
      });
    }

    if (!getCloudinaryConfig().isConfigured) {
      return res.status(503).json({
        success: false,
        message: "Cloudinary কনফিগারেশন পাওয়া যায়নি। বিকল্প হিসেবে বাহ্যিক PDF লিংক ব্যবহার করুন।",
      });
    }

    const uploaded = await uploadToCloudinary({
      file: fileData,
      folder: "imadrasah/ebooks",
      resourceType: "raw",
      accessMode: "public",
      publicId: sanitizePdfPublicId(fileName),
    });

    const bytes = uploaded.bytes || fileSize || 0;
    return res.status(200).json({
      success: true,
      url: uploaded.url,
      publicId: uploaded.publicId,
      bytes,
      fileSize: formatBytesLabel(bytes),
    });
  } catch (error) {
    console.error("Ebook PDF upload error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "পিডিএফ ফাইল আপলোড করতে সমস্যা হয়েছে।",
    });
  }
}

// Upload E-Book Cover Image to Cloudinary (Admin)
async function uploadEbookCover(req, res) {
  try {
    const { fileData, fileSize } = req.body || {};
    if (!fileData || typeof fileData !== "string") {
      return res.status(400).json({
        success: false,
        message: "অনুগ্রহ করে একটি কভার ছবি নির্বাচন করুন।",
      });
    }

    const validMime = ALLOWED_IMAGE_MIMES.some((prefix) => fileData.startsWith(prefix));
    if (!validMime) {
      return res.status(400).json({
        success: false,
        message: "শুধুমাত্র JPG, PNG অথবা WebP ছবি আপলোড করা যাবে।",
      });
    }

    if (
      fileData.length > MAX_COVER_DATA_URI_LENGTH ||
      (typeof fileSize === "number" && fileSize > MAX_COVER_BYTES)
    ) {
      return res.status(400).json({
        success: false,
        message: "কভার ছবির আকার সর্বোচ্চ ৫ মেগাবাইটের মধ্যে হতে হবে।",
      });
    }

    if (!getCloudinaryConfig().isConfigured) {
      return res.status(503).json({
        success: false,
        message: "Cloudinary কনফিগারেশন পাওয়া যায়নি। কভার ছবির লিংক পেস্ট করুন।",
      });
    }

    const uploaded = await uploadToCloudinary({
      file: fileData,
      folder: "imadrasah/ebooks/covers",
      resourceType: "image",
      publicId: `ebook_cover_${Date.now()}`,
    });

    return res.status(200).json({
      success: true,
      url: uploaded.url,
      publicId: uploaded.publicId,
    });
  } catch (error) {
    console.error("Ebook cover upload error:", error);
    return res.status(500).json({
      success: false,
      message: error.message || "কভার ছবি আপলোড করতে সমস্যা হয়েছে।",
    });
  }
}

// Create new eBook (Admin)
async function createEbook(req, res) {
  try {
    const ebooksCollection = getEbooksCollection();
    const body = req.body || {};
    const title = String(body.title || "").trim();
    const pdfUrl = String(body.pdfUrl || body.downloadUrl || "").trim();

    if (!title) {
      return res.status(400).json({ success: false, message: "ই-বুকের শিরোনাম আবশ্যক।" });
    }
    if (!pdfUrl) {
      return res.status(400).json({
        success: false,
        message: "অনুগ্রহ করে একটি PDF ফাইল আপলোড করুন অথবা ডাউনলোড লিংক দিন।",
      });
    }

    const coverImage = String(body.coverImage || body.image || "").trim();
    if (!coverImage) {
      return res.status(400).json({
        success: false,
        message: "অনুগ্রহ করে ই-বুকের একটি কভার ছবি আপলোড করুন অথবা কভার ছবির লিংক দিন।",
      });
    }
    const now = new Date();
    const ebookData = {
      title,
      author: String(body.author || `${BRANDING.nameBn} শিক্ষা প্যানেল`).trim(),
      category: String(body.category || "কুরআন শিক্ষা").trim(),
      description: String(body.description || "").trim(),
      coverImage,
      image: coverImage,
      pdfUrl,
      pdfPublicId: body.pdfPublicId || null,
      coverPublicId: body.coverPublicId || null,
      fileSize: String(body.fileSize || "").trim(),
      pages: String(body.pages || "").trim(),
      price: String(body.price || "ফ্রি").trim(),
      createdBy: req.user?.name || req.user?.email || "অ্যাডমিন",
      createdAt: now,
      updatedAt: now,
    };

    const result = await ebooksCollection.insertOne(ebookData);
    const created = normalizeEbook({ ...ebookData, _id: result.insertedId });

    res.status(201).json({
      success: true,
      message: "নতুন ই-বুক সফলভাবে প্রকাশিত হয়েছে!",
      insertedId: result.insertedId,
      ebook: created,
      data: created,
    });
  } catch (error) {
    console.error("Error creating eBook:", error);
    res.status(500).json({ success: false, message: "ই-বুক সংরক্ষণ করতে সমস্যা হয়েছে।" });
  }
}

// Update eBook (Admin)
async function updateEbook(req, res) {
  try {
    const ebooksCollection = getEbooksCollection();
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "অবৈধ ই-বুক আইডি।" });
    }

    const body = req.body || {};
    const patch = { updatedAt: new Date() };
    if (body.title !== undefined) patch.title = String(body.title).trim();
    if (body.author !== undefined) patch.author = String(body.author).trim();
    if (body.category !== undefined) patch.category = String(body.category).trim();
    if (body.description !== undefined) patch.description = String(body.description).trim();
    if (body.coverImage !== undefined || body.image !== undefined) {
      const cover = String(body.coverImage || body.image || DEFAULT_COVER_IMAGE).trim() || DEFAULT_COVER_IMAGE;
      patch.coverImage = cover;
      patch.image = cover;
    }
    if (body.pdfUrl !== undefined || body.downloadUrl !== undefined) {
      patch.pdfUrl = String(body.pdfUrl || body.downloadUrl || "").trim();
    }
    if (body.pdfPublicId !== undefined) patch.pdfPublicId = body.pdfPublicId || null;
    if (body.coverPublicId !== undefined) patch.coverPublicId = body.coverPublicId || null;
    if (body.fileSize !== undefined) patch.fileSize = String(body.fileSize).trim();
    if (body.pages !== undefined) patch.pages = String(body.pages).trim();
    if (body.price !== undefined) patch.price = String(body.price || "ফ্রি").trim();

    const filter = { _id: new ObjectId(id) };
    const result = await ebooksCollection.updateOne(filter, { $set: patch });
    if (result.matchedCount === 0) {
      return res.status(404).json({ success: false, message: "ই-বুকটি খুঁজে পাওয়া যায়নি।" });
    }

    const updated = await ebooksCollection.findOne(filter);
    res.json({
      success: true,
      message: "ই-বুকের তথ্য সফলভাবে হালনাগাদ হয়েছে।",
      ebook: normalizeEbook(updated),
    });
  } catch (error) {
    console.error("Error updating eBook:", error);
    res.status(500).json({ success: false, message: "ই-বুক হালনাগাদ করতে সমস্যা হয়েছে।" });
  }
}

// Delete eBook (Admin)
async function deleteEbook(req, res) {
  try {
    const ebooksCollection = getEbooksCollection();
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "অবৈধ ই-বুক আইডি।" });
    }

    const filter = { _id: new ObjectId(id) };
    const existing = await ebooksCollection.findOne(filter);
    if (!existing) {
      return res.status(404).json({ success: false, message: "ই-বুকটি খুঁজে পাওয়া যায়নি।" });
    }

    const result = await ebooksCollection.deleteOne(filter);

    if (existing.pdfPublicId) {
      await destroyFromCloudinary(existing.pdfPublicId, "raw").catch(() => {});
    }
    if (existing.coverPublicId) {
      await destroyFromCloudinary(existing.coverPublicId, "image").catch(() => {});
    }

    res.json({ success: true, message: "ই-বুকটি মুছে ফেলা হয়েছে।", result });
  } catch (error) {
    console.error("Error deleting eBook:", error);
    res.status(500).json({ success: false, message: "ই-বুক মুছতে সমস্যা হয়েছে।" });
  }
}

function buildSafeDownloadFilename(title) {
  const cleaned = String(title || "ebook")
    .replace(/[\\/:*?"<>|\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  const utf8Name = `${cleaned || "ebook"}.pdf`;
  const asciiBase = cleaned
    .replace(/[^\x20-\x7E]/g, "")
    .replace(/[^a-zA-Z0-9._ -]/g, "")
    .replace(/\s+/g, "_")
    .slice(0, 60);
  const asciiName = `${asciiBase || "quraneon-ebook"}.pdf`;
  return { asciiName, utf8Name };
}

/**
 * GET /api/ebooks/:id/download
 * Signed Cloudinary proxy / stream endpoint so both existing and newly uploaded PDFs
 * download cleanly with Content-Disposition: attachment and never hit 401 ACL failure.
 */
async function downloadEbookPdf(req, res) {
  try {
    const ebooksCollection = getEbooksCollection();
    const { id } = req.params;
    if (!ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: "অবৈধ ই-বুক আইডি।" });
    }

    const ebook = await ebooksCollection.findOne({ _id: new ObjectId(id) });
    if (!ebook) {
      return res.status(404).json({ success: false, message: "ই-বুকটি খুঁজে পাওয়া যায়নি।" });
    }

    const rawPdfUrl = String(ebook.pdfUrl || ebook.downloadUrl || "").trim();
    const storedPublicId = ebook.pdfPublicId ? String(ebook.pdfPublicId).trim() : "";

    if (!rawPdfUrl && !storedPublicId) {
      return res.status(404).json({
        success: false,
        message: "এই ই-বুকের জন্য কোনো PDF ফাইল যুক্ত করা হয়নি।",
      });
    }

    const parsedAsset = parseCloudinaryAssetFromUrl(rawPdfUrl);
    const isCloudinaryAsset = Boolean(storedPublicId || parsedAsset);

    // Non-Cloudinary external links (e.g. Google Drive) redirect cleanly
    if (!isCloudinaryAsset) {
      return res.redirect(302, rawPdfUrl);
    }

    const candidateUrls = [];
    const { isConfigured } = getCloudinaryConfig();

    if (isConfigured) {
      const publicId = storedPublicId || parsedAsset?.publicId || "";
      const resourceType = parsedAsset?.resourceType || "raw";
      const deliveryType = parsedAsset?.deliveryType || "upload";
      const format = parsedAsset?.format || "";

      if (publicId) {
        const signedPrimary = buildCloudinaryDownloadUrl({
          publicId,
          resourceType,
          type: deliveryType,
          format,
          attachment: true,
        });
        if (signedPrimary) candidateUrls.push(signedPrimary);

        // Fallback if stored without .pdf or uploaded under image/auto resource type
        if (resourceType === "raw" && /\.pdf$/i.test(publicId)) {
          const signedImageFallback = buildCloudinaryDownloadUrl({
            publicId: publicId.replace(/\.pdf$/i, ""),
            resourceType: "image",
            type: deliveryType,
            format: "pdf",
            attachment: true,
          });
          if (signedImageFallback) candidateUrls.push(signedImageFallback);
        }
      }
    }

    if (rawPdfUrl) {
      candidateUrls.push(rawPdfUrl);
    }

    let upstreamRes = null;
    let lastErrorStatus = 502;
    let lastErrorText = "";

    for (const targetUrl of candidateUrls) {
      try {
        const resp = await fetch(targetUrl, { redirect: "follow" });
        const contentType = String(resp.headers.get("content-type") || "").toLowerCase();
        if (resp.ok && !contentType.includes("application/json")) {
          upstreamRes = resp;
          break;
        }
        lastErrorStatus = resp.status || 502;
        lastErrorText = await resp.text().catch(() => "");
      } catch (fetchErr) {
        lastErrorText = fetchErr?.message || "Fetch error";
      }
    }

    if (!upstreamRes) {
      console.error("E-book PDF download proxy failed:", {
        ebookId: id,
        lastErrorStatus,
        lastErrorText: lastErrorText.slice(0, 300),
      });
      return res.status(lastErrorStatus === 404 ? 404 : 502).json({
        success: false,
        message: "পিডিএফ ফাইলটি ডাউনলোড করা সম্ভব হয়নি। অনুগ্রহ করে পরে আবার চেষ্টা করুন।",
      });
    }

    const pdfBuffer = Buffer.from(await upstreamRes.arrayBuffer());
    const { asciiName, utf8Name } = buildSafeDownloadFilename(ebook.title || ebook.titleBn);

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(utf8Name)}`
    );
    res.setHeader("Content-Length", String(pdfBuffer.length));
    res.setHeader("Cache-Control", "private, max-age=300");
    return res.status(200).send(pdfBuffer);
  } catch (error) {
    console.error("Error downloading eBook PDF:", error);
    return res.status(500).json({
      success: false,
      message: "পিডিএফ ডাউনলোড করতে অভ্যন্তরীণ সমস্যা হয়েছে।",
    });
  }
}

module.exports = {
  getAllEbooks,
  getEbookById,
  downloadEbookPdf,
  uploadEbookPdf,
  uploadEbookCover,
  createEbook,
  updateEbook,
  deleteEbook,
};
