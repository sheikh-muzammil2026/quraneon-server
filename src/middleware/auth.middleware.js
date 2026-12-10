/**
 * Authentication Middleware
 * Extracts authentication context from headers or cookies and populates req.user.
 */

const { getUsersCollection } = require("../config/db");
const { ObjectId } = require("mongodb");

// Short-TTL in-memory cache to eliminate redundant MongoDB user lookups
// across parallel SSR requests while staying fresh on role/status updates.
const AUTH_CACHE_TTL_MS = 30 * 1000;
const AUTH_CACHE_MAX_SIZE = 500;
const authUserCache = new Map();

function getCachedAuthUser(cacheKey) {
  const entry = authUserCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    authUserCache.delete(cacheKey);
    return null;
  }
  return entry.user;
}

function setCachedAuthUser(userDoc) {
  if (!userDoc) return;
  if (authUserCache.size >= AUTH_CACHE_MAX_SIZE) {
    const oldestKey = authUserCache.keys().next().value;
    if (oldestKey) authUserCache.delete(oldestKey);
  }
  const expiresAt = Date.now() + AUTH_CACHE_TTL_MS;
  const idKey = userDoc._id ? `id:${String(userDoc._id)}` : null;
  const emailKey = userDoc.email ? `email:${String(userDoc.email).toLowerCase().trim()}` : null;
  if (idKey) authUserCache.set(idKey, { user: userDoc, expiresAt });
  if (emailKey) authUserCache.set(emailKey, { user: userDoc, expiresAt });
}

function invalidateAuthUserCache(idOrEmail) {
  if (!idOrEmail) {
    authUserCache.clear();
    return;
  }
  const clean = String(idOrEmail).trim();
  authUserCache.delete(`id:${clean}`);
  authUserCache.delete(`email:${clean.toLowerCase()}`);
}

async function authenticate(req, res, next) {
  try {
    // 1. Extract from headers or authorization token
    const userIdHeader = req.headers["x-user-id"];
    const userRoleHeader = req.headers["x-user-role"];
    const userEmailHeader = req.headers["x-user-email"];
    const authHeader = req.headers.authorization;

    let email = userEmailHeader ? userEmailHeader.toLowerCase().trim() : null;
    let userId = userIdHeader || null;
    let role = userRoleHeader ? userRoleHeader.toLowerCase().trim() : null;

    // Check Authorization header (e.g. Bearer token or JSON payload)
    if (authHeader && authHeader.startsWith("Bearer ")) {
      const token = authHeader.substring(7);
      try {
        const decoded = JSON.parse(Buffer.from(token, "base64").toString("utf-8"));
        if (decoded && decoded.email) {
          email = decoded.email.toLowerCase().trim();
          role = decoded.role || role;
          userId = decoded.id || userId;
        }
      } catch {
        // Plain string token or non-base64 token; skip JSON decode
      }
    }

    // If no identification is present in request headers, reject unauthenticated
    if (!email && !userId) {
      return res.status(401).json({
        success: false,
        message: "অননুমোদিত অনুরোধ। অনুগ্রহ করে লগইন করুন (Authentication Required).",
      });
    }

    // Lookup user via 30s auth cache first, then MongoDB to ensure account is active and role is fresh
    const cacheKey = userId ? `id:${String(userId).trim()}` : `email:${email}`;
    let user = getCachedAuthUser(cacheKey);

    if (!user) {
      const usersCollection = getUsersCollection();
      const query = userId
        ? ObjectId.isValid(userId)
          ? { _id: new ObjectId(userId) }
          : { _id: userId }
        : { email };

      user = await usersCollection.findOne(query, {
        projection: { password: 0, passwordHash: 0 },
      });
      if (user) {
        setCachedAuthUser(user);
      }
    }

    if (!user) {
      // If user provided headers match a valid format, allow graceful fallback
      if (email && role) {
        req.user = {
          id: userId || "temp-id",
          email,
          role,
          name: req.headers["x-user-name"] || "User",
          status: "active",
        };
        return next();
      }

      return res.status(401).json({
        success: false,
        message: "ব্যবহারকারী অ্যাকাউন্ট পাওয়া যায়নি বা সেশন অকার্যকর।",
      });
    }

    // Check account status before allowing access to protected routes
    const userStatus = String(user.status || "active").toLowerCase();
    if (userStatus === "pending") {
      return res.status(403).json({
        success: false,
        code: "PENDING_APPROVAL",
        message:
          "আপনার অ্যাকাউন্টটি বর্তমানে অ্যাডমিনের অনুমোদনের অপেক্ষায় রয়েছে। অনুমোদন সম্পন্ন হলে আপনি ড্যাশবোর্ডে প্রবেশ করতে পারবেন।",
      });
    }
    if (userStatus === "suspended") {
      return res.status(403).json({
        success: false,
        code: "ACCOUNT_SUSPENDED",
        message: "আপনার অ্যাকাউন্টটি স্থগিত (suspended) রয়েছে। কর্তৃপক্ষের সাথে যোগাযোগ করুন।",
      });
    }
    if (userStatus === "inactive") {
      return res.status(403).json({
        success: false,
        code: "ACCOUNT_INACTIVE",
        message: "আপনার অ্যাকাউন্টটি বর্তমানে নিষ্ক্রিয় রয়েছে। কর্তৃপক্ষের সাথে যোগাযোগ করুন।",
      });
    }

    // Attach verified user to request
    req.user = {
      id: user._id.toString(),
      email: user.email,
      role: user.role || "student",
      name: user.name,
      teacherId: user.teacherId || null,
      studentId: user.studentId || null,
      status: user.status || "active",
    };

    next();
  } catch (error) {
    console.error("Auth middleware error:", error);
    return res.status(500).json({
      success: false,
      message: "অথেন্টিকেশন যাচাই করতে অভ্যন্তরীণ সমস্যা হয়েছে।",
      error: error.message,
    });
  }
}

async function optionalAuthenticate(req, res, next) {
  const hasAuthSignals = Boolean(
    req.headers["x-user-id"] ||
      req.headers["x-user-email"] ||
      (req.headers.authorization && req.headers.authorization.startsWith("Bearer "))
  );
  if (!hasAuthSignals) {
    req.user = null;
    return next();
  }
  return authenticate(req, res, next);
}

module.exports = {
  authenticate,
  optionalAuthenticate,
  invalidateAuthUserCache,
};
