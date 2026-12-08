const crypto = require("crypto");

function getCloudinaryConfig() {
  const cloudName = (process.env.CLOUDINARY_CLOUD_NAME || "").trim();
  const apiKey = (process.env.CLOUDINARY_API_KEY || "").trim();
  const apiSecret = (process.env.CLOUDINARY_API_SECRET || "").trim();
  return {
    cloudName,
    apiKey,
    apiSecret,
    isConfigured: Boolean(cloudName && apiKey && apiSecret),
  };
}

/**
 * Generate a Cloudinary SHA-1 signature for signed REST API calls
 */
function signCloudinaryParams(params, apiSecret) {
  const toSign = Object.keys(params)
    .filter((key) => params[key] !== undefined && params[key] !== null && params[key] !== "")
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join("&");

  return crypto
    .createHash("sha1")
    .update(`${toSign}${apiSecret}`)
    .digest("hex");
}

/**
 * Upload a data URI or Buffer to Cloudinary
 * @param {object} options
 * @param {string} options.file - Data URI (e.g. data:image/jpeg;base64,...) or remote URL
 * @param {string} [options.folder="imadrasah/gallery"]
 * @param {"image"|"raw"|"auto"} [options.resourceType="image"]
 * @param {string} [options.publicId]
 */
async function uploadToCloudinary({
  file,
  folder = "imadrasah/gallery",
  resourceType = "image",
  publicId,
  accessMode,
}) {
  const { cloudName, apiKey, apiSecret, isConfigured } = getCloudinaryConfig();

  if (!isConfigured) {
    throw new Error(
      "Cloudinary credentials (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET) are not configured."
    );
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const signParams = { folder, timestamp };
  if (publicId) signParams.public_id = publicId;
  if (accessMode) signParams.access_mode = accessMode;

  const signature = signCloudinaryParams(signParams, apiSecret);

  const formData = new FormData();
  formData.append("file", file);
  formData.append("api_key", apiKey);
  formData.append("timestamp", String(timestamp));
  formData.append("folder", folder);
  formData.append("signature", signature);
  if (publicId) formData.append("public_id", publicId);
  if (accessMode) formData.append("access_mode", accessMode);

  const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(
    cloudName
  )}/${encodeURIComponent(resourceType)}/upload`;

  const response = await fetch(endpoint, {
    method: "POST",
    body: formData,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) {
    throw new Error(data?.error?.message || "Cloudinary upload failed.");
  }

  return {
    url: data.secure_url || data.url,
    publicId: data.public_id,
    width: data.width || null,
    height: data.height || null,
    format: data.format || null,
    bytes: data.bytes || null,
    resourceType: data.resource_type || resourceType,
  };
}

/**
 * Destroy an uploaded Cloudinary asset by publicId
 */
async function destroyFromCloudinary(publicId, resourceType = "image") {
  const { cloudName, apiKey, apiSecret, isConfigured } = getCloudinaryConfig();

  if (!isConfigured || !publicId) {
    return { skipped: true };
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signCloudinaryParams(
    { public_id: publicId, timestamp },
    apiSecret
  );

  const formData = new FormData();
  formData.append("public_id", publicId);
  formData.append("api_key", apiKey);
  formData.append("timestamp", String(timestamp));
  formData.append("signature", signature);

  const endpoint = `https://api.cloudinary.com/v1_1/${encodeURIComponent(
    cloudName
  )}/${encodeURIComponent(resourceType)}/destroy`;

  const response = await fetch(endpoint, {
    method: "POST",
    body: formData,
  });

  const data = await response.json().catch(() => ({}));
  return data;
}

/**
 * Parse Cloudinary asset info (cloudName, resourceType, deliveryType, publicId, format)
 * from a standard `https://res.cloudinary.com/...` delivery URL.
 */
function parseCloudinaryAssetFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (!/cloudinary\.com$/i.test(parsed.hostname)) return null;
    const segments = parsed.pathname.split("/").filter(Boolean);
    // Expected: /<cloudName>/<resourceType>/<deliveryType>/[transforms/][v12345/]<publicId...>
    if (segments.length < 4) return null;

    const cloudName = decodeURIComponent(segments[0]);
    const resourceType = decodeURIComponent(segments[1]);
    const deliveryType = decodeURIComponent(segments[2]);
    let rest = segments.slice(3);

    // Drop any signature segment (s--xxxx--) or transformation segments before version v123456
    const versionIdx = rest.findIndex((seg) => /^v\d+$/.test(seg));
    if (versionIdx !== -1) {
      rest = rest.slice(versionIdx + 1);
    } else {
      rest = rest.filter((seg) => !/^s--[^/]+--$/.test(seg) && !seg.includes(","));
    }

    if (rest.length === 0) return null;
    const decodedPath = rest.map((seg) => decodeURIComponent(seg)).join("/");

    if (resourceType === "raw") {
      return {
        cloudName,
        resourceType: "raw",
        deliveryType,
        publicId: decodedPath,
        format: "",
      };
    }

    const extMatch = decodedPath.match(/\.([a-zA-Z0-9]+)$/);
    const format = extMatch ? extMatch[1].toLowerCase() : "";
    const publicId = extMatch ? decodedPath.slice(0, -extMatch[0].length) : decodedPath;

    return {
      cloudName,
      resourceType,
      deliveryType,
      publicId,
      format,
    };
  } catch {
    return null;
  }
}

/**
 * Generate an official signed Cloudinary API download URL (`private_download_url` equivalent).
 * Works even when Cloudinary CDN blocks unsigned PDF/ZIP delivery with 401 "deny or ACL failure".
 */
function buildCloudinaryDownloadUrl({
  publicId,
  resourceType = "raw",
  type = "upload",
  format = "",
  attachment = true,
  expiresInSeconds = 600,
}) {
  const { cloudName, apiKey, apiSecret, isConfigured } = getCloudinaryConfig();
  if (!isConfigured || !publicId) return null;

  const timestamp = Math.floor(Date.now() / 1000);
  const expiresAt = timestamp + Math.max(60, Number(expiresInSeconds) || 600);

  const signParams = {
    attachment: attachment ? "true" : "false",
    expires_at: String(expiresAt),
    public_id: String(publicId),
    timestamp: String(timestamp),
    type: String(type || "upload"),
  };

  if (format && resourceType !== "raw") {
    signParams.format = String(format).replace(/^\./, "");
  }

  const signature = signCloudinaryParams(signParams, apiSecret);

  const query = new URLSearchParams({
    ...signParams,
    api_key: apiKey,
    signature,
  });

  return `https://api.cloudinary.com/v1_1/${encodeURIComponent(
    cloudName
  )}/${encodeURIComponent(resourceType)}/download?${query.toString()}`;
}

module.exports = {
  getCloudinaryConfig,
  signCloudinaryParams,
  uploadToCloudinary,
  destroyFromCloudinary,
  parseCloudinaryAssetFromUrl,
  buildCloudinaryDownloadUrl,
};
