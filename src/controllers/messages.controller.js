const { ObjectId } = require("mongodb");
const {
  getUsersCollection,
  getConversationsCollection,
  getMessagesCollection,
  getContactPermissionsCollection,
} = require("../config/db");

const TYPING_TTL_MS = 6000;

function extractActiveTypers(conv, excludeUserId) {
  const statusMap = conv?.typingStatus;
  if (!statusMap || typeof statusMap !== "object") return [];
  const now = Date.now();
  const excludeStr = String(excludeUserId || "");
  const active = [];
  for (const [uid, info] of Object.entries(statusMap)) {
    if (!info || String(uid) === excludeStr) continue;
    const exp = info.expiresAt ? new Date(info.expiresAt).getTime() : 0;
    if (exp > now) {
      active.push({
        userId: String(uid),
        name: info.name || "ব্যবহারকারী",
      });
    }
  }
  return active;
}

let indexesInitialized = false;

/**
 * Initialize database indexes for messaging performance and uniqueness
 */
async function initMessagingIndexes() {
  if (indexesInitialized) return;
  try {
    const conversations = getConversationsCollection();
    const messages = getMessagesCollection();
    const permissions = getContactPermissionsCollection();

    await Promise.all([
      conversations.createIndex({ participantIds: 1, updatedAt: -1 }).catch(() => {}),
      conversations.createIndex({ updatedAt: -1 }).catch(() => {}),
      messages.createIndex({ conversationId: 1, createdAt: 1 }).catch(() => {}),
      messages.createIndex({ createdAt: 1 }, { expireAfterSeconds: 604800 }).catch(() => {}),
      messages.createIndex({ recipientId: 1, isRead: 1 }).catch(() => {}),
      permissions.createIndex({ pairKey: 1 }, { unique: true }).catch(() => {}),
      permissions.createIndex({ userAId: 1 }).catch(() => {}),
      permissions.createIndex({ userBId: 1 }).catch(() => {}),
    ]);

    indexesInitialized = true;
  } catch (error) {
    console.error("Error creating messaging indexes:", error);
  }
}

/**
 * Check if two users are permitted to communicate
 * Policy:
 * 1. Super Admin has unrestricted access to message any user.
 * 2. Non-Super Admin users must have an explicit record in `contact_permissions` approved by Super Admin.
 */
async function hasContactPermission(user1Id, user2Id, user1Role, user2Role) {
  if (user1Role === "super_admin" || user2Role === "super_admin") {
    return true;
  }

  const [minId, maxId] = [String(user1Id), String(user2Id)].sort();
  const pairKey = `${minId}_${maxId}`;

  const permissionsCollection = getContactPermissionsCollection();
  const perm = await permissionsCollection.findOne({ pairKey });
  return Boolean(perm);
}

/**
 * GET /api/messages/contacts
 * Returns list of approved contacts for the authenticated user.
 * - Super Admin sees all active users.
 * - Other roles see ONLY users explicitly approved in `contact_permissions`.
 */
async function getContacts(req, res) {
  try {
    await initMessagingIndexes();
    const currentUserId = req.user.id;
    const currentUserRole = req.user.role;
    const { role, search } = req.query;

    const usersCollection = getUsersCollection();

    // 1. If Super Admin: Can view all active users except self
    if (currentUserRole === "super_admin") {
      const query = {
        _id: { $ne: ObjectId.isValid(currentUserId) ? new ObjectId(currentUserId) : currentUserId },
        status: { $nin: ["inactive", "suspended", "pending"] },
      };

      if (role && role !== "all") {
        query.role = role;
      }

      if (search) {
        query.$or = [
          { name: { $regex: search, $options: "i" } },
          { email: { $regex: search, $options: "i" } },
          { studentId: { $regex: search, $options: "i" } },
          { teacherId: { $regex: search, $options: "i" } },
        ];
      }

      const users = await usersCollection
        .find(query, {
          projection: {
            password: 0,
            resetToken: 0,
          },
        })
        .sort({ name: 1 })
        .toArray();

      const contacts = users.map((u) => {
        const isOnline = Boolean(u.lastActiveAt && (Date.now() - new Date(u.lastActiveAt).getTime() < 90000));
        return {
          id: u._id.toString(),
          name: u.name,
          email: u.email,
          role: u.role || "student",
          image: u.image || null,
          studentId: u.studentId || null,
          teacherId: u.teacherId || null,
          designation: u.designation || null,
          lastActiveAt: u.lastActiveAt || null,
          isOnline,
        };
      });

      return res.json({ success: true, contacts });
    }

    // 2. Non-Super Admin: Query contact_permissions for caller
    const permissionsCollection = getContactPermissionsCollection();
    const approvedPerms = await permissionsCollection
      .find({
        $or: [{ userAId: currentUserId }, { userBId: currentUserId }],
      })
      .toArray();

    // Default Empty Contact List if no permission granted by Super Admin
    if (!approvedPerms || approvedPerms.length === 0) {
      return res.json({ success: true, contacts: [] });
    }

    const approvedUserIds = approvedPerms.map((p) =>
      p.userAId === currentUserId ? p.userBId : p.userAId
    );

    const objectIds = approvedUserIds
      .filter((id) => ObjectId.isValid(id))
      .map((id) => new ObjectId(id));
    const stringIds = approvedUserIds;

    const query = {
      $or: [{ _id: { $in: objectIds } }, { id: { $in: stringIds } }],
      status: { $nin: ["inactive", "suspended", "pending"] },
    };

    if (role && role !== "all") {
      query.role = role;
    }

    if (search) {
      query.$and = [
        {
          $or: [
            { name: { $regex: search, $options: "i" } },
            { email: { $regex: search, $options: "i" } },
            { studentId: { $regex: search, $options: "i" } },
            { teacherId: { $regex: search, $options: "i" } },
          ],
        },
      ];
    }

    const users = await usersCollection
      .find(query, {
        projection: {
          password: 0,
          resetToken: 0,
        },
      })
      .sort({ name: 1 })
      .toArray();

    const contacts = users.map((u) => {
      const isOnline = Boolean(u.lastActiveAt && (Date.now() - new Date(u.lastActiveAt).getTime() < 90000));
      return {
        id: u._id.toString(),
        name: u.name,
        email: u.email,
        role: u.role || "student",
        image: u.image || null,
        studentId: u.studentId || null,
        teacherId: u.teacherId || null,
        designation: u.designation || null,
        lastActiveAt: u.lastActiveAt || null,
        isOnline,
      };
    });

    return res.json({ success: true, contacts });
  } catch (error) {
    console.error("GET /api/messages/contacts error:", error);
    return res.status(500).json({
      success: false,
      message: "যোগাযোগ তালিকা লোড করতে ব্যর্থ হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * GET /api/messages/conversations
 * Lists all active conversation threads for current user + total unread count
 */
async function getConversations(req, res) {
  try {
    await initMessagingIndexes();
    const currentUserId = req.user.id;
    const usersCollection = getUsersCollection();

    // Heartbeat update caller's lastActiveAt
    await usersCollection.updateOne(
      { _id: ObjectId.isValid(currentUserId) ? new ObjectId(currentUserId) : currentUserId },
      { $set: { lastActiveAt: new Date() } }
    ).catch(() => {});

    const conversationsCollection = getConversationsCollection();
    const threads = await conversationsCollection
      .find({ participantIds: currentUserId })
      .sort({ updatedAt: -1 })
      .toArray();

    // Collect recipient user IDs to fetch real-time online status
    const recipientUserIds = threads.map((c) => {
      const other = (c.participants || []).find((p) => String(p.userId) !== String(currentUserId));
      return other?.userId ? String(other.userId) : null;
    }).filter(Boolean);

    const recipientObjectIds = recipientUserIds.filter((id) => ObjectId.isValid(id)).map((id) => new ObjectId(id));
    const activeUsersList = await usersCollection.find(
      { $or: [{ _id: { $in: recipientObjectIds } }, { id: { $in: recipientUserIds } }] },
      { projection: { _id: 1, id: 1, lastActiveAt: 1 } }
    ).toArray().catch(() => []);

    const userActivityMap = {};
    activeUsersList.forEach((u) => {
      if (u._id) userActivityMap[u._id.toString()] = u.lastActiveAt;
      if (u.id) userActivityMap[String(u.id)] = u.lastActiveAt;
    });

    let totalUnread = 0;
    const conversations = threads.map((c) => {
      const unread = c.unreadCounts?.[currentUserId] || 0;
      totalUnread += unread;

      // Extract other participant
      const otherParticipant = (c.participants || []).find(
        (p) => String(p.userId) !== String(currentUserId)
      ) || {
        name: "ব্যবহারকারী",
        role: "user",
        image: null,
      };

      const otherUserIdStr = String(otherParticipant.userId || "");
      const otherLastActive = userActivityMap[otherUserIdStr] || otherParticipant.lastActiveAt || null;
      const isOnline = Boolean(otherLastActive && (Date.now() - new Date(otherLastActive).getTime() < 90000));
      const typingUsers = extractActiveTypers(c, currentUserId);

      return {
        id: c._id.toString(),
        type: c.type || "direct",
        participantIds: c.participantIds,
        participants: c.participants,
        recipient: {
          ...otherParticipant,
          lastActiveAt: otherLastActive,
          isOnline,
        },
        typingUsers,
        isRecipientTyping: typingUsers.length > 0,
        lastMessage: c.lastMessage || null,
        unreadCount: unread,
        updatedAt: c.updatedAt || c.createdAt,
      };
    });

    return res.json({
      success: true,
      conversations,
      totalUnread,
    });
  } catch (error) {
    console.error("GET /api/messages/conversations error:", error);
    return res.status(500).json({
      success: false,
      message: "কথোপকথন তালিকা লোড করতে ব্যর্থ হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * POST /api/messages/conversations
 * Finds or creates a 1-to-1 direct conversation thread between caller and recipient.
 * Enforces Super Admin contact approval policy.
 */
async function getOrCreateConversation(req, res) {
  try {
    await initMessagingIndexes();
    const currentUserId = req.user.id;
    const currentUserRole = req.user.role;
    const { recipientId } = req.body || {};

    if (!recipientId) {
      return res.status(400).json({
        success: false,
        message: "প্রাপকের আইডি প্রদান করা আবশ্যক।",
      });
    }

    if (String(recipientId) === String(currentUserId)) {
      return res.status(400).json({
        success: false,
        message: "নিজের সাথে কথোপকথন তৈরি করা সম্ভব নয়।",
      });
    }

    const usersCollection = getUsersCollection();
    const recipientUser = await usersCollection.findOne({
      _id: ObjectId.isValid(recipientId) ? new ObjectId(recipientId) : recipientId,
    });

    if (!recipientUser) {
      return res.status(404).json({
        success: false,
        message: "প্রাপক ব্যবহারকারী খুঁজে পাওয়া যায়নি।",
      });
    }

    // Check Contact-Approval Permission
    const isAllowed = await hasContactPermission(
      currentUserId,
      recipientId,
      currentUserRole,
      recipientUser.role
    );

    if (!isAllowed) {
      return res.status(403).json({
        success: false,
        message: "বার্তা প্রেরণের অনুমতি নেই। সুপার অ্যাডমিনের পূর্বানুমোদন আবশ্যক।",
      });
    }

    const conversationsCollection = getConversationsCollection();

    // Check if conversation already exists between the two participants
    const existing = await conversationsCollection.findOne({
      participantIds: { $all: [currentUserId, String(recipientId)] },
    });

    if (existing) {
      const otherParticipant = (existing.participants || []).find(
        (p) => String(p.userId) !== String(currentUserId)
      ) || {
        name: recipientUser.name,
        role: recipientUser.role,
        image: recipientUser.image,
      };

      return res.json({
        success: true,
        conversation: {
          id: existing._id.toString(),
          type: existing.type || "direct",
          participantIds: existing.participantIds,
          participants: existing.participants,
          recipient: otherParticipant,
          lastMessage: existing.lastMessage || null,
          unreadCount: existing.unreadCounts?.[currentUserId] || 0,
          updatedAt: existing.updatedAt || existing.createdAt,
        },
      });
    }

    // Create new conversation
    const newConv = {
      type: "direct",
      participantIds: [currentUserId, String(recipientId)],
      participants: [
        {
          userId: currentUserId,
          name: req.user.name,
          email: req.user.email,
          role: req.user.role,
          image: req.user.image || null,
        },
        {
          userId: recipientUser._id.toString(),
          name: recipientUser.name,
          email: recipientUser.email,
          role: recipientUser.role || "student",
          image: recipientUser.image || null,
        },
      ],
      lastMessage: null,
      unreadCounts: {
        [currentUserId]: 0,
        [recipientUser._id.toString()]: 0,
      },
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const insertRes = await conversationsCollection.insertOne(newConv);
    newConv._id = insertRes.insertedId;

    return res.status(201).json({
      success: true,
      conversation: {
        id: newConv._id.toString(),
        type: newConv.type,
        participantIds: newConv.participantIds,
        participants: newConv.participants,
        recipient: {
          userId: recipientUser._id.toString(),
          name: recipientUser.name,
          email: recipientUser.email,
          role: recipientUser.role || "student",
          image: recipientUser.image || null,
        },
        lastMessage: null,
        unreadCount: 0,
        updatedAt: newConv.updatedAt,
      },
    });
  } catch (error) {
    console.error("POST /api/messages/conversations error:", error);
    return res.status(500).json({
      success: false,
      message: "কথোপকথন শুরু করতে ব্যর্থ হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * GET /api/messages/:conversationId
 * Fetches messages in chronological order and resets unread count for caller
 */
async function getConversationMessages(req, res) {
  try {
    await initMessagingIndexes();
    const currentUserId = req.user.id;
    const { conversationId } = req.params;

    if (!conversationId) {
      return res.status(400).json({ success: false, message: "কথোপকথন আইডি আবশ্যক।" });
    }

    const conversationsCollection = getConversationsCollection();
    const messagesCollection = getMessagesCollection();

    const convQuery = ObjectId.isValid(conversationId)
      ? { _id: new ObjectId(conversationId) }
      : { id: conversationId };

    const conv = await conversationsCollection.findOne(convQuery);
    if (!conv) {
      return res.status(404).json({ success: false, message: "কথোপকথন খুঁজে পাওয়া যায়নি।" });
    }

    // Verify caller is a participant
    if (!conv.participantIds || !conv.participantIds.includes(currentUserId)) {
      return res.status(403).json({
        success: false,
        message: "এই কথোপকথনে প্রবেশের অনুমতি আপনার নেই।",
      });
    }

    // Fetch messages (7-day cutoff safety filter)
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const msgs = await messagesCollection
      .find({
        $or: [
          { conversationId: conv._id },
          { conversationId: conv._id.toString() },
          { conversationId: String(conversationId) },
        ],
        createdAt: { $gte: sevenDaysAgo },
      })
      .sort({ createdAt: 1 })
      .toArray();

    // Reset unread count for caller
    await conversationsCollection.updateOne(
      { _id: conv._id },
      { $set: { [`unreadCounts.${currentUserId}`]: 0 } }
    );

    // Mark messages as read by caller
    await messagesCollection.updateMany(
      {
        conversationId: conv._id,
        recipientId: currentUserId,
        isRead: false,
      },
      {
        $set: { isRead: true },
        $addToSet: { readBy: currentUserId },
      }
    );

    const formattedMessages = msgs.map((m) => ({
      id: m._id.toString(),
      conversationId: m.conversationId?.toString(),
      senderId: m.senderId,
      senderName: m.senderName,
      senderRole: m.senderRole,
      senderImage: m.senderImage || null,
      recipientId: m.recipientId,
      text: m.text,
      attachment: m.attachment || null,
      isRead: m.isRead,
      createdAt: m.createdAt,
    }));

    const otherParticipant = (conv.participants || []).find(
      (p) => String(p.userId) !== String(currentUserId)
    );

    let recipientWithPresence = otherParticipant || null;
    if (otherParticipant?.userId) {
      const otherUid = String(otherParticipant.userId);
      const otherUser = await getUsersCollection()
        .findOne(
          { _id: ObjectId.isValid(otherUid) ? new ObjectId(otherUid) : otherUid },
          { projection: { lastActiveAt: 1 } }
        )
        .catch(() => null);
      const otherLastActive = otherUser?.lastActiveAt || otherParticipant.lastActiveAt || null;
      recipientWithPresence = {
        ...otherParticipant,
        lastActiveAt: otherLastActive,
        isOnline: Boolean(
          otherLastActive && Date.now() - new Date(otherLastActive).getTime() < 90000
        ),
      };
    }

    const typingUsers = extractActiveTypers(conv, currentUserId);

    return res.json({
      success: true,
      messages: formattedMessages,
      typingUsers,
      isRecipientTyping: typingUsers.length > 0,
      conversation: {
        id: conv._id.toString(),
        type: conv.type,
        participantIds: conv.participantIds,
        recipient: recipientWithPresence,
        typingUsers,
        isRecipientTyping: typingUsers.length > 0,
      },
    });
  } catch (error) {
    console.error("GET /api/messages/:conversationId error:", error);
    return res.status(500).json({
      success: false,
      message: "বার্তা লোড করতে ব্যর্থ হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * POST /api/messages/:conversationId
 * Sends a message in the thread + increments recipient unread count.
 * Enforces Super Admin contact approval policy on each send.
 */
async function sendMessage(req, res) {
  try {
    await initMessagingIndexes();
    const currentUserId = req.user.id;
    const currentUserRole = req.user.role;
    const { conversationId } = req.params;
    const { text, attachment } = req.body || {};

    if (!text && !attachment) {
      return res.status(400).json({
        success: false,
        message: "বার্তার টেক্সট বা ফাইল সংযুক্তি আবশ্যক।",
      });
    }

    const conversationsCollection = getConversationsCollection();
    const messagesCollection = getMessagesCollection();
    const usersCollection = getUsersCollection();

    const convQuery = ObjectId.isValid(conversationId)
      ? { _id: new ObjectId(conversationId) }
      : { id: conversationId };

    const conv = await conversationsCollection.findOne(convQuery);
    if (!conv) {
      return res.status(404).json({ success: false, message: "কথোপকথন খুঁজে পাওয়া যায়নি।" });
    }

    if (!conv.participantIds || !conv.participantIds.includes(currentUserId)) {
      return res.status(403).json({
        success: false,
        message: "এই কথোপকথনে বার্তা প্রেরণের অনুমতি আপনার নেই।",
      });
    }

    // Determine recipient
    const recipientId = conv.participantIds.find((id) => String(id) !== String(currentUserId));
    if (!recipientId) {
      return res.status(400).json({ success: false, message: "প্রাপক নির্ধারণ করা যায়নি।" });
    }

    const recipientUser = await usersCollection.findOne({
      _id: ObjectId.isValid(recipientId) ? new ObjectId(recipientId) : recipientId,
    });

    // Enforce Contact Permission check
    const isAllowed = await hasContactPermission(
      currentUserId,
      recipientId,
      currentUserRole,
      recipientUser ? recipientUser.role : "student"
    );

    if (!isAllowed) {
      return res.status(403).json({
        success: false,
        message: "বার্তা প্রেরণের অনুমতি নেই। সুপার অ্যাডমিনের পূর্বানুমোদন আবশ্যক।",
      });
    }

    const newMessage = {
      conversationId: conv._id,
      senderId: currentUserId,
      senderName: req.user.name,
      senderRole: req.user.role,
      senderImage: req.user.image || null,
      recipientId: String(recipientId),
      text: text ? String(text).trim() : "",
      attachment: attachment || null,
      readBy: [currentUserId],
      isRead: false,
      createdAt: new Date(),
    };

    const insertRes = await messagesCollection.insertOne(newMessage);

    // Clear sender's typing indicator immediately on message send
    await conversationsCollection
      .updateOne(
        { _id: conv._id },
        { $unset: { [`typingStatus.${currentUserId}`]: "" } }
      )
      .catch(() => {});
    newMessage._id = insertRes.insertedId;

    // Update conversation metadata
    const snippet = newMessage.text || (attachment ? "সংযুক্ত ফাইল" : "বার্তা");
    await conversationsCollection.updateOne(
      { _id: conv._id },
      {
        $set: {
          lastMessage: {
            text: snippet,
            senderId: currentUserId,
            senderName: req.user.name,
            createdAt: newMessage.createdAt,
            attachmentUrl: attachment?.url || null,
          },
          updatedAt: new Date(),
        },
        $inc: {
          [`unreadCounts.${recipientId}`]: 1,
        },
      }
    );

    return res.status(201).json({
      success: true,
      message: {
        id: newMessage._id.toString(),
        conversationId: conv._id.toString(),
        senderId: newMessage.senderId,
        senderName: newMessage.senderName,
        senderRole: newMessage.senderRole,
        senderImage: newMessage.senderImage,
        recipientId: newMessage.recipientId,
        text: newMessage.text,
        attachment: newMessage.attachment,
        isRead: false,
        createdAt: newMessage.createdAt,
      },
    });
  } catch (error) {
    console.error("POST /api/messages/:conversationId error:", error);
    return res.status(500).json({
      success: false,
      message: "বার্তা পাঠাতে ব্যর্থ হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * GET /api/messages/admin/permissions
 * Super Admin Endpoint: List all approved contact permissions + active users list
 */
async function listContactPermissions(req, res) {
  try {
    await initMessagingIndexes();
    const permissionsCollection = getContactPermissionsCollection();
    const usersCollection = getUsersCollection();

    const [allPerms, allUsers] = await Promise.all([
      permissionsCollection.find({}).sort({ createdAt: -1 }).toArray(),
      usersCollection
        .find(
          { status: { $ne: "suspended" } },
          { projection: { password: 0, resetToken: 0 } }
        )
        .sort({ name: 1 })
        .toArray(),
    ]);

    // Create user map for fast enrichment
    const userMap = new Map();
    allUsers.forEach((u) => {
      userMap.set(u._id.toString(), {
        id: u._id.toString(),
        name: u.name,
        email: u.email,
        role: u.role || "student",
        image: u.image || null,
        studentId: u.studentId || null,
        teacherId: u.teacherId || null,
      });
    });

    const enrichedPerms = allPerms.map((p) => ({
      id: p._id.toString(),
      userA: userMap.get(String(p.userAId)) || { id: p.userAId, name: "অজানা ব্যবহারকারী", role: "user" },
      userB: userMap.get(String(p.userBId)) || { id: p.userBId, name: "অজানা ব্যবহারকারী", role: "user" },
      approvedBy: p.approvedBy,
      approvedByEmail: p.approvedByEmail || null,
      createdAt: p.createdAt,
    }));

    return res.json({
      success: true,
      permissions: enrichedPerms,
      users: Array.from(userMap.values()),
    });
  } catch (error) {
    console.error("GET /api/messages/admin/permissions error:", error);
    return res.status(500).json({
      success: false,
      message: "যোগাযোগের অনুমতির তালিকা লোড করতে ব্যর্থ হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * POST /api/messages/admin/permissions
 * Super Admin Endpoint: Grant 1-to-1 messaging permission between User A and User B
 */
async function grantContactPermission(req, res) {
  try {
    await initMessagingIndexes();
    const { userAId, userBId } = req.body || {};

    if (!userAId || !userBId) {
      return res.status(400).json({
        success: false,
        message: "উভয় ব্যবহারকারীর আইডি প্রদান করা আবশ্যক।",
      });
    }

    if (String(userAId) === String(userBId)) {
      return res.status(400).json({
        success: false,
        message: "একই ব্যবহারকারীর মধ্যে অনুমতি প্রদান প্রযোজ্য নয়।",
      });
    }

    const [minId, maxId] = [String(userAId), String(userBId)].sort();
    const pairKey = `${minId}_${maxId}`;

    const permissionsCollection = getContactPermissionsCollection();
    const existing = await permissionsCollection.findOne({ pairKey });

    if (existing) {
      return res.status(409).json({
        success: false,
        message: "এই ব্যবহারকারীদ্বয়ের মধ্যে ইতিমধ্যেই বার্তা প্রেরণের অনুমতি রয়েছে।",
      });
    }

    const usersCollection = getUsersCollection();
    const [userA, userB] = await Promise.all([
      usersCollection.findOne({
        _id: ObjectId.isValid(minId) ? new ObjectId(minId) : minId,
      }),
      usersCollection.findOne({
        _id: ObjectId.isValid(maxId) ? new ObjectId(maxId) : maxId,
      }),
    ]);

    if (!userA || !userB) {
      return res.status(404).json({
        success: false,
        message: "এক বা একাধিক ব্যবহারকারী খুঁজে পাওয়া যায়নি।",
      });
    }

    const newPerm = {
      userAId: minId,
      userBId: maxId,
      pairKey,
      approvedBy: req.user.id,
      approvedByEmail: req.user.email,
      createdAt: new Date(),
    };

    const result = await permissionsCollection.insertOne(newPerm);
    newPerm._id = result.insertedId;

    return res.status(201).json({
      success: true,
      message: `${userA.name} এবং ${userB.name}-এর মধ্যে বার্তা প্রেরণের অনুমতি সফলভাবে অনুমোদিত হয়েছে।`,
      permission: {
        id: newPerm._id.toString(),
        userA: {
          id: userA._id.toString(),
          name: userA.name,
          email: userA.email,
          role: userA.role,
        },
        userB: {
          id: userB._id.toString(),
          name: userB.name,
          email: userB.email,
          role: userB.role,
        },
        approvedBy: newPerm.approvedBy,
        createdAt: newPerm.createdAt,
      },
    });
  } catch (error) {
    console.error("POST /api/messages/admin/permissions error:", error);
    return res.status(500).json({
      success: false,
      message: "অনুমতি প্রদান করতে ব্যর্থ হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * DELETE /api/messages/admin/permissions/:permissionId
 * Super Admin Endpoint: Revoke contact permission
 */
async function revokeContactPermission(req, res) {
  try {
    await initMessagingIndexes();
    const { permissionId } = req.params;

    if (!permissionId) {
      return res.status(400).json({
        success: false,
        message: "অনুমতি আইডি আবশ্যক।",
      });
    }

    const permissionsCollection = getContactPermissionsCollection();
    const permQuery = ObjectId.isValid(permissionId)
      ? { _id: new ObjectId(permissionId) }
      : { id: permissionId };

    const deleted = await permissionsCollection.findOneAndDelete(permQuery);

    if (!deleted) {
      return res.status(404).json({
        success: false,
        message: "অনুমতি রেকর্ডটি খুঁজে পাওয়া যায়নি।",
      });
    }

    return res.json({
      success: true,
      message: "বার্তা প্রেরণের অনুমতি সফলভাবে প্রত্যাহার করা হয়েছে।",
    });
  } catch (error) {
    console.error("DELETE /api/messages/admin/permissions/:permissionId error:", error);
    return res.status(500).json({
      success: false,
      message: "অনুমতি প্রত্যাহার করতে ব্যর্থ হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * DELETE /api/messages/:conversationId
 * Manually clears all chat history for this conversation
 */
async function clearConversationHistory(req, res) {
  try {
    const currentUserId = req.user.id;
    const { conversationId } = req.params;

    if (!conversationId) {
      return res.status(400).json({ success: false, message: "কথোপকথন আইডি আবশ্যক।" });
    }

    const conversationsCollection = getConversationsCollection();
    const messagesCollection = getMessagesCollection();

    const convQuery = ObjectId.isValid(conversationId)
      ? { _id: new ObjectId(conversationId) }
      : { id: conversationId };

    const conv = await conversationsCollection.findOne(convQuery);
    if (!conv) {
      return res.status(404).json({ success: false, message: "কথোপকথন খুঁজে পাওয়া যায়নি।" });
    }

    if (!conv.participantIds || !conv.participantIds.includes(currentUserId)) {
      return res.status(403).json({
        success: false,
        message: "এই কথোপকথনের চ্যাট হিস্ট্রি মুছে ফেলার অনুমতি নেই।",
      });
    }

    await messagesCollection.deleteMany({
      $or: [
        { conversationId: conv._id },
        { conversationId: conv._id.toString() },
        { conversationId: String(conversationId) },
      ],
    });

    const resetUnread = {};
    (conv.participantIds || []).forEach((pid) => {
      resetUnread[`unreadCounts.${pid}`] = 0;
    });

    await conversationsCollection.updateOne(
      { _id: conv._id },
      {
        $set: {
          lastMessage: null,
          ...resetUnread,
          updatedAt: new Date(),
        },
      }
    );

    res.json({
      success: true,
      message: "কথোপকথনের সকল চ্যাট হিস্ট্রি সফলভাবে মুছে ফেলা হয়েছে।",
    });
  } catch (error) {
    console.error("clearConversationHistory error:", error);
    res.status(500).json({
      success: false,
      message: "চ্যাট হিস্ট্রি মুছতে সমস্যা হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * Toggle or update reaction on a message
 */
async function toggleMessageReaction(req, res) {
  try {
    const currentUserId = String(req.user.id || req.user._id);
    const { messageId, emoji } = req.body;

    if (!messageId || !emoji) {
      return res.status(400).json({
        success: false,
        message: "মেসেজ আইডি এবং ইমোজি আবশ্যক।",
      });
    }

    const messagesCollection = getMessagesCollection();
    const msgQuery = ObjectId.isValid(messageId)
      ? { _id: new ObjectId(messageId) }
      : { id: messageId };

    const message = await messagesCollection.findOne(msgQuery);
    if (!message) {
      return res.status(404).json({
        success: false,
        message: "মেসেজটি খুঁজে পাওয়া যায়নি।",
      });
    }

    const existingReactions = Array.isArray(message.reactions) ? [...message.reactions] : [];
    const existingIndex = existingReactions.findIndex(
      (r) => String(r.userId) === currentUserId
    );

    let updatedReactions;
    if (existingIndex > -1) {
      if (existingReactions[existingIndex].emoji === emoji) {
        // Toggle off
        updatedReactions = existingReactions.filter((_, idx) => idx !== existingIndex);
      } else {
        // Update emoji
        updatedReactions = existingReactions.map((r, idx) =>
          idx === existingIndex
            ? { ...r, emoji, updatedAt: new Date() }
            : r
        );
      }
    } else {
      updatedReactions = [
        ...existingReactions,
        {
          userId: currentUserId,
          userName: req.user.name || "ব্যবহারকারী",
          emoji,
          createdAt: new Date(),
        },
      ];
    }

    await messagesCollection.updateOne(
      { _id: message._id },
      { $set: { reactions: updatedReactions } }
    );

    res.json({
      success: true,
      messageId: message._id.toString(),
      reactions: updatedReactions,
    });
  } catch (error) {
    console.error("toggleMessageReaction error:", error);
    res.status(500).json({
      success: false,
      message: "রিঅ্যাকশন আপডেট করতে সমস্যা হয়েছে।",
      error: error.message,
    });
  }
}

/**
 * POST /api/messages/:conversationId/typing
 * Updates ephemeral typing status for the caller in a conversation (auto-expires in 6s).
 */
async function updateTypingStatus(req, res) {
  try {
    const currentUserId = String(req.user.id || "");
    const { conversationId } = req.params;
    const isTyping = Boolean(req.body?.isTyping);

    if (!conversationId) {
      return res.status(400).json({ success: false, message: "কথোপকথন আইডি আবশ্যক।" });
    }

    const conversationsCollection = getConversationsCollection();
    const convQuery = ObjectId.isValid(conversationId)
      ? { _id: new ObjectId(conversationId) }
      : { id: conversationId };

    const conv = await conversationsCollection.findOne(convQuery, {
      projection: { _id: 1, participantIds: 1 },
    });
    if (!conv) {
      return res.status(404).json({ success: false, message: "কথোপকথন খুঁজে পাওয়া যায়নি।" });
    }
    if (!Array.isArray(conv.participantIds) || !conv.participantIds.includes(currentUserId)) {
      return res.status(403).json({ success: false, message: "অনুমতি নেই।" });
    }

    if (isTyping) {
      const expiresAt = new Date(Date.now() + TYPING_TTL_MS);
      await conversationsCollection.updateOne(
        { _id: conv._id },
        {
          $set: {
            [`typingStatus.${currentUserId}`]: {
              userId: currentUserId,
              name: req.user.name || "ব্যবহারকারী",
              expiresAt,
            },
          },
        }
      );
      // Keep presence fresh while actively typing
      getUsersCollection()
        .updateOne(
          { _id: ObjectId.isValid(currentUserId) ? new ObjectId(currentUserId) : currentUserId },
          { $set: { lastActiveAt: new Date() } }
        )
        .catch(() => {});
    } else {
      await conversationsCollection.updateOne(
        { _id: conv._id },
        { $unset: { [`typingStatus.${currentUserId}`]: "" } }
      );
    }

    return res.json({ success: true, isTyping });
  } catch (error) {
    console.error("POST /api/messages/:conversationId/typing error:", error);
    return res.status(500).json({ success: false });
  }
}

/**
 * POST /api/messages/heartbeat
 * Updates user's lastActiveAt timestamp for online presence tracking.
 */
async function updateHeartbeat(req, res) {
  try {
    const usersCollection = getUsersCollection();
    const uid = req.user.id;
    const query = ObjectId.isValid(uid) ? { _id: new ObjectId(uid) } : { _id: uid };
    await usersCollection.updateOne(query, { $set: { lastActiveAt: new Date() } });
    return res.json({ success: true, timestamp: new Date().toISOString() });
  } catch (error) {
    console.error("POST /api/messages/heartbeat error:", error);
    return res.status(500).json({ success: false });
  }
}

/**
 * GET /api/messages/unread-count
 * Lightweight indexed count of unread direct messages for the topbar/sidebar badge.
 */
async function getUnreadMessageCount(req, res) {
  try {
    await initMessagingIndexes();
    const currentUserId = String(req.user?.id || "");
    if (!currentUserId) {
      return res.json({ success: true, unreadCount: 0, totalUnread: 0 });
    }
    const messagesCollection = getMessagesCollection();
    const unreadCount = await messagesCollection.countDocuments({
      recipientId: currentUserId,
      isRead: false,
    });
    return res.json({
      success: true,
      unreadCount,
      totalUnread: unreadCount,
    });
  } catch (error) {
    console.error("Error fetching unread message count:", error);
    return res.status(500).json({
      success: false,
      message: "অপঠিত বার্তার সংখ্যা লোড করতে সমস্যা হয়েছে।",
    });
  }
}

module.exports = {
  initMessagingIndexes,
  hasContactPermission,
  getContacts,
  getUnreadMessageCount,
  getConversations,
  getOrCreateConversation,
  getConversationMessages,
  sendMessage,
  clearConversationHistory,
  toggleMessageReaction,
  listContactPermissions,
  grantContactPermission,
  revokeContactPermission,
  updateHeartbeat,
  updateTypingStatus,
};
