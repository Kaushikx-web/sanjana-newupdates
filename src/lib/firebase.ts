import { initializeApp } from "firebase/app";
import {
  browserLocalPersistence,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signOut,
  User,
} from "firebase/auth";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getDocsFromServer,
  initializeFirestore,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";
import firebaseConfig from "../../firebase-applet-config.json";
import { ActivityEventType, ActivityRecord, CartItem, OrderSummary, ShortStory } from "../types";

export const BOOTSTRAPPED_ADMIN_EMAIL = "diyavunnam@gmail.com";

const app = initializeApp(firebaseConfig);
export const db = initializeFirestore(
  app,
  { experimentalAutoDetectLongPolling: true },
  firebaseConfig.firestoreDatabaseId
);
export const auth = getAuth(app);
void setPersistence(auth, browserLocalPersistence).catch(() => {
  // Fallback to default SDK persistence if localStorage is restricted
});

export const GMAIL_SCOPES = ["https://www.googleapis.com/auth/gmail.send"] as const;

function buildGoogleProvider(options?: {
  selectAccount?: boolean;
  loginHint?: string | null;
}): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  const params: Record<string, string> = {};
  if (options?.selectAccount) {
    params.prompt = "select_account";
  }
  if (options?.loginHint) {
    params.login_hint = options.loginHint;
  }
  if (Object.keys(params).length > 0) {
    provider.setCustomParameters(params);
  }
  return provider;
}

function buildGmailProvider(options?: {
  loginHint?: string | null;
  selectAccount?: boolean;
}): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of GMAIL_SCOPES) {
    provider.addScope(scope);
  }
  const params: Record<string, string> = {};
  if (options?.loginHint) {
    params.login_hint = options.loginHint;
  }
  if (options?.selectAccount) {
    params.prompt = "select_account";
  }
  if (Object.keys(params).length > 0) {
    provider.setCustomParameters(params);
  }
  return provider;
}

// Strictly in-memory Gmail OAuth access token cache (never persisted in Web Storage)
let isGmailSigningIn = false;
let cachedGmailAccessToken: string | null = null;
let cachedGmailEmail: string | null = null;
const gmailTokenListeners = new Set<(token: string | null, email: string | null) => void>();

function notifyGmailTokenListeners() {
  for (const listener of gmailTokenListeners) {
    listener(cachedGmailAccessToken, cachedGmailEmail);
  }
}

onAuthStateChanged(auth, (user) => {
  if (!user) {
    cachedGmailAccessToken = null;
    cachedGmailEmail = null;
    notifyGmailTokenListeners();
  } else if (!isGmailSigningIn && cachedGmailEmail && user.email !== cachedGmailEmail) {
    cachedGmailAccessToken = null;
    cachedGmailEmail = null;
    notifyGmailTokenListeners();
  }
});

export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write",
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error("Firestore Error: ", JSON.stringify(errInfo));
  const wrapped = new Error(JSON.stringify(errInfo)) as Error & { __firestoreHandled?: boolean };
  wrapped.__firestoreHandled = true;
  throw wrapped;
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, "test", "connection"));
  } catch (error) {
    if (error instanceof Error && error.message.includes("the client is offline")) {
      console.error("Please check your Firebase configuration.");
    }
  }
}
void testConnection();

// --- Helpers strictly synced with firebase-blueprint.json & firestore.rules ---
function clampStr(val: unknown, maxLen: number, fallback = ""): string {
  const s = String(val ?? "").trim();
  if (!s) return fallback;
  return s.slice(0, maxLen);
}

function sanitizeDocId(raw: string, fallbackPrefix = "doc"): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_\-]/g, "_").slice(0, 128);
  return cleaned.length > 0 ? cleaned : `${fallbackPrefix}_${Date.now()}`;
}

export function isFirebaseAdminUser(user: User | null): boolean {
  return Boolean(
    user &&
      user.emailVerified &&
      user.email &&
      user.email.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()
  );
}

export function subscribeAuthState(callback: (user: User | null) => void) {
  return onAuthStateChanged(auth, callback);
}

export async function signInWithGoogle(options?: {
  selectAccount?: boolean;
  loginHint?: string | null;
}): Promise<User> {
  const provider = buildGoogleProvider(options);
  const result = await signInWithPopup(auth, provider);
  return result.user;
}

export async function signOutGoogle(): Promise<void> {
  cachedGmailAccessToken = null;
  cachedGmailEmail = null;
  notifyGmailTokenListeners();
  await signOut(auth);
}

export function getGmailAccessToken(): string | null {
  return cachedGmailAccessToken;
}

export function getGmailConnectedEmail(): string | null {
  return cachedGmailEmail;
}

export function clearGmailAccessToken(): void {
  cachedGmailAccessToken = null;
  cachedGmailEmail = null;
  notifyGmailTokenListeners();
}

export function subscribeGmailToken(
  callback: (token: string | null, email: string | null) => void
): () => void {
  gmailTokenListeners.add(callback);
  callback(cachedGmailAccessToken, cachedGmailEmail);
  return () => {
    gmailTokenListeners.delete(callback);
  };
}

export async function connectGmailForSending(options?: {
  loginHint?: string | null;
  selectAccount?: boolean;
}): Promise<{
  user: User;
  accessToken: string;
}> {
  isGmailSigningIn = true;
  try {
    const provider = buildGmailProvider({
      loginHint: options?.loginHint ?? auth.currentUser?.email ?? BOOTSTRAPPED_ADMIN_EMAIL,
      selectAccount: options?.selectAccount,
    });
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error(
        "Gmail send permission was not returned by Google. Please approve Gmail access in the popup."
      );
    }
    cachedGmailAccessToken = credential.accessToken;
    cachedGmailEmail = result.user.email || null;
    notifyGmailTokenListeners();
    return { user: result.user, accessToken: credential.accessToken };
  } finally {
    isGmailSigningIn = false;
  }
}

function utf8ToBase64(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

function utf8ToBase64Url(input: string): string {
  return utf8ToBase64(input).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function sanitizeHeaderValue(val: string): string {
  return val.replace(/[\r\n]+/g, " ").trim();
}

export async function sendEmailViaGmailApi(params: {
  accessToken: string;
  to: string;
  subject: string;
  textBody: string;
  htmlBody?: string;
  replyTo?: string;
}): Promise<{ id: string }> {
  const to = sanitizeHeaderValue(params.to);
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    throw new Error("Invalid recipient email address.");
  }

  const cleanSubject = sanitizeHeaderValue(params.subject);
  const encodedSubject = `=?UTF-8?B?${utf8ToBase64(cleanSubject)}?=`;
  const replyTo = params.replyTo ? sanitizeHeaderValue(params.replyTo) : "";
  const boundary = `vsanjana_mime_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

  const headers: string[] = [
    `To: ${to}`,
    ...(replyTo && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyTo) ? [`Reply-To: ${replyTo}`] : []),
    `Subject: ${encodedSubject}`,
    "MIME-Version: 1.0",
  ];

  let mimeMessage: string;
  if (params.htmlBody) {
    headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);
    mimeMessage = [
      ...headers,
      "",
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      "Content-Transfer-Encoding: base64",
      "",
      utf8ToBase64(params.textBody),
      "",
      `--${boundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      "Content-Transfer-Encoding: base64",
      "",
      utf8ToBase64(params.htmlBody),
      "",
      `--${boundary}--`,
    ].join("\r\n");
  } else {
    headers.push('Content-Type: text/plain; charset="UTF-8"');
    headers.push("Content-Transfer-Encoding: base64");
    mimeMessage = [...headers, "", utf8ToBase64(params.textBody)].join("\r\n");
  }

  const raw = utf8ToBase64Url(mimeMessage);
  const res = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ raw }),
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403) {
      clearGmailAccessToken();
      throw new Error(
        "Gmail permission expired or was not granted. Please click Connect Gmail again to re-authorize."
      );
    }
    throw new Error(
      errData?.error?.message || `Gmail API failed to send email (HTTP ${res.status}).`
    );
  }

  const data = await res.json().catch(() => ({}));
  return { id: String(data.id || "sent") };
}

const USER_PROFILE_ALLOWED_KEYS = new Set([
  "uid",
  "name",
  "email",
  "phone",
  "createdAt",
  "updatedAt",
]);

function isConformingUserProfileDoc(data: Record<string, unknown>, uid: string): boolean {
  const keys = Object.keys(data);
  if (!keys.every((k) => USER_PROFILE_ALLOWED_KEYS.has(k))) return false;
  return (
    data.uid === uid &&
    typeof data.name === "string" &&
    data.name.length >= 1 &&
    data.name.length <= 120 &&
    typeof data.email === "string" &&
    data.email.length >= 3 &&
    data.email.length <= 200 &&
    (data.phone === undefined || (typeof data.phone === "string" && data.phone.length <= 20)) &&
    data.createdAt instanceof Timestamp &&
    data.updatedAt instanceof Timestamp
  );
}

export async function upsertUserProfile(user: User, phone?: string): Promise<void> {
  const uid = sanitizeDocId(user.uid, "usr");
  const path = `users/${uid}`;
  const ref = doc(db, "users", uid);
  const name = clampStr(user.displayName || user.email?.split("@")[0], 120, "Reader");
  const email = clampStr(user.email, 200, "reader@example.com");
  const cleanPhone = clampStr(phone, 20);

  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) {
      const payload: Record<string, unknown> = {
        uid,
        name,
        email,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (cleanPhone) payload.phone = cleanPhone;
      await setDoc(ref, payload);
    } else {
      const existingData = snap.data() as Record<string, unknown>;
      if (isConformingUserProfileDoc(existingData, uid)) {
        const updatePayload: Record<string, unknown> = {
          name,
          email,
          updatedAt: serverTimestamp(),
        };
        if (cleanPhone) updatePayload.phone = cleanPhone;
        await updateDoc(ref, updatePayload);
      } else {
        // Cleanly migrate any legacy profile document into the strict UserProfile schema
        const preservedPhone = cleanPhone || clampStr(existingData.phone, 20);
        const migratedPayload: Record<string, unknown> = {
          uid,
          name,
          email,
          createdAt:
            existingData.createdAt instanceof Timestamp
              ? existingData.createdAt
              : serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        if (preservedPhone) migratedPayload.phone = preservedPhone;
        await setDoc(ref, migratedPayload);
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function upsertFirestoreCartItem(userId: string, item: CartItem): Promise<void> {
  const uid = sanitizeDocId(userId, "usr");
  const bookId = sanitizeDocId(item.bookId, "book").slice(0, 64);
  const path = `users/${uid}/cart/${bookId}`;
  const ref = doc(db, "users", uid, "cart", bookId);

  const payload = {
    userId: uid,
    bookId,
    title: clampStr(item.title, 120, "Book"),
    subtitle: clampStr(item.subtitle, 200),
    priceCents: Math.max(0, Math.min(10_000_000, Math.round(Number(item.priceCents || 0)))),
    quantity: Math.max(1, Math.min(99, Math.round(Number(item.quantity || 1)))),
    coverImage: clampStr(item.coverImage, 500),
    updatedAt: serverTimestamp(),
  };

  try {
    await setDoc(ref, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteFirestoreCartItem(userId: string, bookId: string): Promise<void> {
  const uid = sanitizeDocId(userId, "usr");
  const safeBookId = sanitizeDocId(bookId, "book").slice(0, 64);
  const path = `users/${uid}/cart/${safeBookId}`;
  try {
    await deleteDoc(doc(db, "users", uid, "cart", safeBookId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeUserCart(
  userId: string,
  onItems: (items: CartItem[]) => void
): () => void {
  const uid = sanitizeDocId(userId, "usr");
  const path = `users/${uid}/cart`;
  const q = query(collection(db, "users", uid, "cart"), where("userId", "==", uid));
  return onSnapshot(
    q,
    (snapshot) => {
      const items: CartItem[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          bookId: String(data.bookId || d.id),
          title: String(data.title || "Book"),
          subtitle: String(data.subtitle || ""),
          priceCents: Number(data.priceCents || 19900),
          quantity: Math.max(1, Math.min(99, Number(data.quantity || 1))),
          coverImage: String(data.coverImage || ""),
        };
      });
      onItems(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

const ALLOWED_FULFILLMENT = new Set([
  "CONFIRMED",
  "PACKED",
  "SHIPPED",
  "OUT FOR DELIVERY",
  "DELIVERED",
  "CANCELLED",
]);

const ALLOWED_PAYMENT_STATUS = new Set([
  "paid",
  "authorized",
  "captured",
  "refunded",
  "failed",
]);

const ORDER_ALLOWED_KEYS = new Set([
  "orderId",
  "userId",
  "buyerName",
  "buyerEmail",
  "buyerPhone",
  "shippingAddress",
  "bookSummary",
  "totalItems",
  "totalCents",
  "status",
  "paymentProvider",
  "razorpayOrderId",
  "razorpayPaymentId",
  "paymentStatus",
  "paymentMethod",
  "fulfillmentStatus",
  "statusNote",
  "lastEmailedStatus",
  "lastEmailedAtIso",
  "adminNotifiedEmail",
  "adminNotifiedAtIso",
  "createdAtIso",
  "createdAt",
  "updatedAt",
]);

const VALID_ID_REGEX = /^[a-zA-Z0-9_\-]+$/;

function isValidRuleId(val: unknown): val is string {
  return typeof val === "string" && val.length >= 1 && val.length <= 128 && VALID_ID_REGEX.test(val);
}

function isOptionalStringMax(data: Record<string, unknown>, key: string, maxLen: number): boolean {
  if (!(key in data)) return true;
  const val = data[key];
  return typeof val === "string" && val.length <= maxLen;
}

function isConformingOrderDoc(data: Record<string, unknown>, orderId: string): boolean {
  const keys = Object.keys(data);
  if (!keys.every((k) => ORDER_ALLOWED_KEYS.has(k))) return false;
  if ("paymentProvider" in data && data.paymentProvider !== "razorpay") return false;
  if (
    "paymentStatus" in data &&
    (typeof data.paymentStatus !== "string" || !ALLOWED_PAYMENT_STATUS.has(data.paymentStatus))
  ) {
    return false;
  }
  return (
    data.orderId === orderId &&
    isValidRuleId(data.orderId) &&
    isValidRuleId(data.userId) &&
    typeof data.buyerName === "string" &&
    data.buyerName.length >= 1 &&
    data.buyerName.length <= 120 &&
    typeof data.buyerEmail === "string" &&
    data.buyerEmail.length >= 3 &&
    data.buyerEmail.length <= 200 &&
    isOptionalStringMax(data, "buyerPhone", 20) &&
    typeof data.shippingAddress === "string" &&
    data.shippingAddress.length >= 5 &&
    data.shippingAddress.length <= 500 &&
    typeof data.bookSummary === "string" &&
    data.bookSummary.length >= 1 &&
    data.bookSummary.length <= 300 &&
    typeof data.totalItems === "number" &&
    data.totalItems >= 1 &&
    data.totalItems <= 99 &&
    typeof data.totalCents === "number" &&
    data.totalCents >= 0 &&
    data.totalCents <= 100_000_000 &&
    data.status === "confirmed" &&
    isOptionalStringMax(data, "razorpayOrderId", 128) &&
    isOptionalStringMax(data, "razorpayPaymentId", 128) &&
    isOptionalStringMax(data, "paymentMethod", 32) &&
    typeof data.fulfillmentStatus === "string" &&
    ALLOWED_FULFILLMENT.has(data.fulfillmentStatus) &&
    isOptionalStringMax(data, "statusNote", 300) &&
    isOptionalStringMax(data, "lastEmailedStatus", 60) &&
    isOptionalStringMax(data, "lastEmailedAtIso", 40) &&
    isOptionalStringMax(data, "adminNotifiedEmail", 200) &&
    isOptionalStringMax(data, "adminNotifiedAtIso", 40) &&
    typeof data.createdAtIso === "string" &&
    data.createdAtIso.length <= 40 &&
    data.createdAt instanceof Timestamp &&
    data.updatedAt instanceof Timestamp
  );
}

function buildCleanOrderPayload(
  order: Record<string, unknown>,
  orderId: string,
  ownerUid: string,
  createdAtValue: unknown
): Record<string, unknown> {
  const fulfillmentRaw = clampStr(order.fulfillmentStatus, 40, "CONFIRMED").toUpperCase();
  const fulfillmentStatus = ALLOWED_FULFILLMENT.has(fulfillmentRaw) ? fulfillmentRaw : "CONFIRMED";
  const rawAddress = clampStr(order.shippingAddress, 500, "Address on file");
  const safeAddress = rawAddress.length >= 5 ? rawAddress : "Address on file";

  const payload: Record<string, unknown> = {
    orderId,
    userId: ownerUid,
    buyerName: clampStr(order.buyerName, 120, "Reader"),
    buyerEmail: clampStr(order.buyerEmail, 200, "reader@example.com").toLowerCase(),
    shippingAddress: safeAddress,
    bookSummary: clampStr(order.bookSummary, 300, "Book Order"),
    totalItems: Math.max(1, Math.min(99, Math.round(Number(order.totalItems || 1)))),
    totalCents: Math.max(0, Math.min(100_000_000, Math.round(Number(order.totalCents || 0)))),
    status: "confirmed",
    fulfillmentStatus,
    createdAtIso: clampStr(order.createdAtIso, 40, new Date().toISOString()),
    createdAt: createdAtValue,
    updatedAt: serverTimestamp(),
  };

  if (order.buyerPhone) payload.buyerPhone = clampStr(order.buyerPhone, 20);
  if (order.paymentProvider === "razorpay") payload.paymentProvider = "razorpay";
  if (order.razorpayOrderId) payload.razorpayOrderId = clampStr(order.razorpayOrderId, 128);
  if (order.razorpayPaymentId) payload.razorpayPaymentId = clampStr(order.razorpayPaymentId, 128);
  if (typeof order.paymentStatus === "string" && ALLOWED_PAYMENT_STATUS.has(order.paymentStatus)) {
    payload.paymentStatus = order.paymentStatus;
  }
  if (order.paymentMethod) payload.paymentMethod = clampStr(order.paymentMethod, 32);
  if (order.statusNote) payload.statusNote = clampStr(order.statusNote, 300);
  if (order.lastEmailedStatus) payload.lastEmailedStatus = clampStr(order.lastEmailedStatus, 60);
  if (order.lastEmailedAtIso) payload.lastEmailedAtIso = clampStr(order.lastEmailedAtIso, 40);
  if (order.adminNotifiedEmail) payload.adminNotifiedEmail = clampStr(order.adminNotifiedEmail, 200);
  if (order.adminNotifiedAtIso) payload.adminNotifiedAtIso = clampStr(order.adminNotifiedAtIso, 40);

  return payload;
}

async function getOrderDocLatest(ref: ReturnType<typeof doc>) {
  try {
    return await getDocFromServer(ref);
  } catch {
    return await getDoc(ref);
  }
}

export async function saveOrderToFirestore(
  order: OrderSummary,
  ownerUid: string,
  options?: { isNewOrder?: boolean; createOnly?: boolean }
): Promise<void> {
  const orderId = sanitizeDocId(order.orderId, "ord");
  const uid = sanitizeDocId(ownerUid, "usr");
  const path = `orders/${orderId}`;
  const ref = doc(db, "orders", orderId);

  try {
    // For brand-new customer orders right after payment, create directly in 1 atomic write
    if (options?.isNewOrder) {
      const payload = buildCleanOrderPayload(
        {
          ...(order as unknown as Record<string, unknown>),
          fulfillmentStatus: "CONFIRMED",
        },
        orderId,
        uid,
        serverTimestamp()
      );
      await setDoc(ref, payload);
      return;
    }

    const snap = await getOrderDocLatest(ref);
    if (!snap.exists()) {
      const payload = buildCleanOrderPayload(
        order as unknown as Record<string, unknown>,
        orderId,
        uid,
        serverTimestamp()
      );
      await setDoc(ref, payload);
      return;
    }

    // In createOnly sync mode, never overwrite or trigger an update on already-stored cloud orders
    if (options?.createOnly) {
      return;
    }

    const existingData = snap.data() as Record<string, unknown>;
    if (isConformingOrderDoc(existingData, orderId)) {
      if (isFirebaseAdminUser(auth.currentUser)) {
        await updateOrderInFirestore(
          orderId,
          {
            fulfillmentStatus: order.fulfillmentStatus,
            statusNote: order.statusNote,
            paymentStatus: order.paymentStatus,
            paymentMethod: order.paymentMethod,
            lastEmailedStatus: order.lastEmailedStatus,
            lastEmailedAtIso: order.lastEmailedAtIso,
            adminNotifiedEmail: order.adminNotifiedEmail,
            adminNotifiedAtIso: order.adminNotifiedAtIso,
          },
          order
        );
      }
      return;
    }

    // Legacy order doc normalization (admin only)
    if (isFirebaseAdminUser(auth.currentUser)) {
      const cleanOrderRecord = Object.fromEntries(
        Object.entries(order as unknown as Record<string, unknown>).filter(
          ([, v]) => v !== undefined
        )
      );
      const migrated = buildCleanOrderPayload(
        { ...existingData, ...cleanOrderRecord },
        orderId,
        sanitizeDocId(String(existingData.userId || uid), "usr"),
        existingData.createdAt instanceof Timestamp ? existingData.createdAt : serverTimestamp()
      );
      await setDoc(ref, migrated);
    }
  } catch (error) {
    if ((error as { __firestoreHandled?: boolean })?.__firestoreHandled) {
      throw error;
    }
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateOrderInFirestore(
  orderIdRaw: string,
  patch: {
    fulfillmentStatus?: string;
    statusNote?: string;
    paymentStatus?: string;
    paymentMethod?: string;
    lastEmailedStatus?: string;
    lastEmailedAtIso?: string;
    adminNotifiedEmail?: string;
    adminNotifiedAtIso?: string;
  },
  fallbackOrderSnapshot?: OrderSummary
): Promise<void> {
  if (!isFirebaseAdminUser(auth.currentUser)) return;

  const orderId = sanitizeDocId(orderIdRaw, "ord");
  const path = `orders/${orderId}`;
  const ref = doc(db, "orders", orderId);

  try {
    const snap = await getOrderDocLatest(ref);
    if (!snap.exists()) {
      if (fallbackOrderSnapshot) {
        const cleanPatch = Object.fromEntries(
          Object.entries(patch).filter(([, v]) => v !== undefined)
        );
        const mergedSnapshot = {
          ...fallbackOrderSnapshot,
          ...cleanPatch,
          orderId,
        } as OrderSummary;
        await saveOrderToFirestore(
          mergedSnapshot,
          fallbackOrderSnapshot.userId || auth.currentUser?.uid || "usr"
        );
      }
      return;
    }

    const existingData = snap.data() as Record<string, unknown>;
    const cleanPatch = Object.fromEntries(
      Object.entries(patch).filter(([, v]) => v !== undefined)
    ) as typeof patch;

    if (isConformingOrderDoc(existingData, orderId)) {
      const updatePayload: Record<string, unknown> = {
        updatedAt: serverTimestamp(),
      };

      if (cleanPatch.fulfillmentStatus) {
        const upper = clampStr(cleanPatch.fulfillmentStatus, 40, "CONFIRMED").toUpperCase();
        if (ALLOWED_FULFILLMENT.has(upper)) {
          updatePayload.fulfillmentStatus = upper;
        }
      }
      if (cleanPatch.statusNote !== undefined) {
        updatePayload.statusNote = clampStr(cleanPatch.statusNote, 300);
      }
      if (cleanPatch.paymentStatus && ALLOWED_PAYMENT_STATUS.has(cleanPatch.paymentStatus)) {
        updatePayload.paymentStatus = cleanPatch.paymentStatus;
      }
      if (cleanPatch.paymentMethod !== undefined) {
        updatePayload.paymentMethod = clampStr(cleanPatch.paymentMethod, 32);
      }
      if (cleanPatch.lastEmailedStatus !== undefined) {
        updatePayload.lastEmailedStatus = clampStr(cleanPatch.lastEmailedStatus, 60);
      }
      if (cleanPatch.lastEmailedAtIso !== undefined) {
        updatePayload.lastEmailedAtIso = clampStr(cleanPatch.lastEmailedAtIso, 40);
      }
      if (cleanPatch.adminNotifiedEmail !== undefined) {
        updatePayload.adminNotifiedEmail = clampStr(cleanPatch.adminNotifiedEmail, 200);
      }
      if (cleanPatch.adminNotifiedAtIso !== undefined) {
        updatePayload.adminNotifiedAtIso = clampStr(cleanPatch.adminNotifiedAtIso, 40);
      }

      try {
        await updateDoc(ref, updatePayload);
      } catch (updateErr) {
        // Fallback to full schema-conforming write if the server doc had any subtle legacy drift
        const merged = buildCleanOrderPayload(
          { ...existingData, ...cleanPatch },
          orderId,
          sanitizeDocId(String(existingData.userId || auth.currentUser?.uid || "usr"), "usr"),
          existingData.createdAt instanceof Timestamp ? existingData.createdAt : serverTimestamp()
        );
        if (typeof existingData.buyerEmail === "string" && existingData.buyerEmail.length >= 3) {
          merged.buyerEmail = existingData.buyerEmail;
        }
        try {
          await setDoc(ref, merged);
        } catch {
          throw updateErr;
        }
      }
    } else {
      // Cleanly migrate legacy/non-conforming order document while applying patch
      const merged = buildCleanOrderPayload(
        { ...existingData, ...cleanPatch },
        orderId,
        sanitizeDocId(String(existingData.userId || auth.currentUser?.uid || "usr"), "usr"),
        existingData.createdAt instanceof Timestamp ? existingData.createdAt : serverTimestamp()
      );
      await setDoc(ref, merged);
    }
  } catch (error) {
    if ((error as { __firestoreHandled?: boolean })?.__firestoreHandled) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

function docToOrderSummary(docId: string, data: Record<string, any>): OrderSummary {
  return {
    orderId: String(data.orderId || docId),
    userId: String(data.userId || ""),
    buyerName: String(data.buyerName || "Reader"),
    buyerEmail: String(data.buyerEmail || ""),
    buyerPhone: data.buyerPhone ? String(data.buyerPhone) : undefined,
    shippingAddress: String(data.shippingAddress || ""),
    bookSummary: String(data.bookSummary || "Book Order"),
    totalItems: Number(data.totalItems || 1),
    totalCents: Number(data.totalCents || 0),
    status: "confirmed",
    paymentProvider: data.paymentProvider === "razorpay" ? "razorpay" : undefined,
    razorpayOrderId: data.razorpayOrderId ? String(data.razorpayOrderId) : undefined,
    razorpayPaymentId: data.razorpayPaymentId ? String(data.razorpayPaymentId) : undefined,
    paymentStatus: data.paymentStatus || undefined,
    paymentMethod: data.paymentMethod ? String(data.paymentMethod) : undefined,
    fulfillmentStatus: data.fulfillmentStatus ? String(data.fulfillmentStatus) : "CONFIRMED",
    statusNote: data.statusNote ? String(data.statusNote) : undefined,
    lastEmailedStatus: data.lastEmailedStatus ? String(data.lastEmailedStatus) : undefined,
    lastEmailedAtIso: data.lastEmailedAtIso ? String(data.lastEmailedAtIso) : undefined,
    adminNotifiedEmail: data.adminNotifiedEmail ? String(data.adminNotifiedEmail) : undefined,
    adminNotifiedAtIso: data.adminNotifiedAtIso ? String(data.adminNotifiedAtIso) : undefined,
    createdAtIso: String(data.createdAtIso || new Date().toISOString()),
    updatedAtIso:
      data.updatedAt instanceof Timestamp
        ? data.updatedAt.toDate().toISOString()
        : typeof data.updatedAtIso === "string"
        ? data.updatedAtIso
        : undefined,
  };
}

export function subscribeUserOrders(
  userId: string,
  onOrders: (orders: OrderSummary[]) => void,
  userEmail?: string | null
): () => void {
  const uid = sanitizeDocId(userId, "usr");
  const cleanEmail = (userEmail || "").trim().toLowerCase();
  const path = "orders";

  let uidOrders: OrderSummary[] = [];
  let emailOrders: OrderSummary[] = [];

  const emitMerged = () => {
    const map = new Map<string, OrderSummary>();
    for (const o of emailOrders) {
      map.set(o.orderId, o);
    }
    for (const o of uidOrders) {
      map.set(o.orderId, o);
    }
    const merged = Array.from(map.values()).sort(
      (a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime()
    );
    onOrders(merged);
  };

  const qUid = query(collection(db, "orders"), where("userId", "==", uid));
  const unsubUid = onSnapshot(
    qUid,
    (snapshot) => {
      uidOrders = snapshot.docs.map((d) => docToOrderSummary(d.id, d.data()));
      emitMerged();
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );

  let unsubEmail: (() => void) | null = null;
  if (cleanEmail && cleanEmail.includes("@")) {
    const qEmail = query(collection(db, "orders"), where("buyerEmail", "==", cleanEmail));
    unsubEmail = onSnapshot(
      qEmail,
      (snapshot) => {
        emailOrders = snapshot.docs.map((d) => docToOrderSummary(d.id, d.data()));
        emitMerged();
      },
      () => {
        // Non-blocking fallback if email query is temporarily unavailable
      }
    );
  }

  return () => {
    unsubUid();
    if (unsubEmail) unsubEmail();
  };
}

export function subscribeAllOrdersForAdmin(
  onOrders: (orders: OrderSummary[]) => void
): () => void {
  const path = "orders";
  return onSnapshot(
    collection(db, "orders"),
    (snapshot) => {
      const orders = snapshot.docs
        .map((d) => docToOrderSummary(d.id, d.data()))
        .sort((a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime());
      onOrders(orders);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function logActivityToFirestore(
  user: User,
  input: {
    activityId?: string;
    eventType: ActivityEventType;
    bookTitle: string;
    quantity: number;
    originalPrice: string;
    discountedPrice: string;
    totalAmount: string;
    shippingAddress?: string;
    orderId?: string;
    status: string;
  }
): Promise<void> {
  const activityId = sanitizeDocId(
    input.activityId || `act_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    "act"
  );
  const uid = sanitizeDocId(user.uid, "usr");
  const path = `activityLogs/${activityId}`;

  const payload = {
    activityId,
    userId: uid,
    eventType: input.eventType,
    userName: clampStr(user.displayName || user.email?.split("@")[0], 120, "Reader"),
    userEmail: clampStr(user.email, 200, "—"),
    bookTitle: clampStr(input.bookTitle, 120, "Book"),
    quantity: Math.max(0, Math.min(99, Math.round(Number(input.quantity || 0)))),
    originalPrice: clampStr(input.originalPrice, 32, "₹399"),
    discountedPrice: clampStr(input.discountedPrice, 32, "₹199"),
    totalAmount: clampStr(input.totalAmount, 32, "—"),
    shippingAddress: clampStr(input.shippingAddress, 500, "—"),
    orderId: clampStr(input.orderId, 128),
    status: clampStr(input.status, 60, "RECORDED"),
    syncedToSheet: false,
    createdAtIso: new Date().toISOString(),
    createdAt: serverTimestamp(),
  };

  try {
    await setDoc(doc(db, "activityLogs", activityId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export function subscribeAllActivityLogsForAdmin(
  onLogs: (logs: ActivityRecord[]) => void
): () => void {
  const path = "activityLogs";
  return onSnapshot(
    collection(db, "activityLogs"),
    (snapshot) => {
      const logs: ActivityRecord[] = snapshot.docs
        .map((d) => {
          const data = d.data();
          return {
            activityId: String(data.activityId || d.id),
            userId: String(data.userId || ""),
            eventType: (data.eventType || "ADD_TO_CART") as ActivityEventType,
            userName: String(data.userName || "—"),
            userEmail: String(data.userEmail || "—"),
            bookTitle: String(data.bookTitle || "—"),
            quantity: Number(data.quantity || 0),
            originalPrice: String(data.originalPrice || "₹399"),
            discountedPrice: String(data.discountedPrice || "₹199"),
            totalAmount: String(data.totalAmount || "—"),
            shippingAddress: String(data.shippingAddress || "—"),
            orderId: String(data.orderId || ""),
            status: String(data.status || "RECORDED"),
            syncedToSheet: Boolean(data.syncedToSheet),
            createdAtIso: String(data.createdAtIso || new Date().toISOString()),
          };
        })
        .sort((a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime());
      onLogs(logs);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

const DEFAULT_STORY_IMAGE =
  "https://images.unsplash.com/photo-1519681393784-d120267933ba?auto=format&fit=crop&q=80&w=1000";

function sanitizeStoryId(raw: string): string {
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9_\-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug.length > 0 ? slug : `story-${Date.now()}`;
}

function docToShortStory(docId: string, data: Record<string, any>): ShortStory {
  return {
    id: String(data.id || docId),
    title: String(data.title || "UNTITLED STORY"),
    subtitle: String(data.subtitle || "A Short Story"),
    length: String(data.length || "5 MIN READ"),
    excerpt: String(data.excerpt || ""),
    content: String(data.content || ""),
    atmosphere: String(data.atmosphere || "Atmospheric"),
    image: String(data.image || DEFAULT_STORY_IMAGE),
    edition: data.edition ? String(data.edition) : "EDITION I",
    sourceFileName: data.sourceFileName ? String(data.sourceFileName) : undefined,
    createdAtIso: String(data.createdAtIso || new Date().toISOString()),
    updatedAtIso:
      data.updatedAt instanceof Timestamp
        ? data.updatedAt.toDate().toISOString()
        : typeof data.updatedAtIso === "string"
        ? data.updatedAtIso
        : undefined,
    isBuiltIn: false,
  };
}

export async function saveShortStoryToFirestore(story: ShortStory): Promise<ShortStory> {
  if (!isFirebaseAdminUser(auth.currentUser)) {
    throw new Error(
      `Admin Google account (${BOOTSTRAPPED_ADMIN_EMAIL}) must be signed in to publish short stories.`
    );
  }

  const storyId = sanitizeStoryId(story.id || story.title);
  const path = `shortStories/${storyId}`;
  const ref = doc(db, "shortStories", storyId);
  const createdAtIso = clampStr(story.createdAtIso, 40, new Date().toISOString());

  try {
    let createdAtValue: unknown = serverTimestamp();
    try {
      const existingSnap = await getDocFromServer(ref);
      if (existingSnap.exists()) {
        const existingData = existingSnap.data() as Record<string, unknown>;
        if (existingData.createdAt instanceof Timestamp) {
          createdAtValue = existingData.createdAt;
        }
      }
    } catch {
      // Proceed with serverTimestamp() for new story creation
    }

    const cleanContent = String(story.content ?? "").trim().slice(0, 120_000);
    if (cleanContent.length < 20) {
      throw new Error("Short story content must be at least 20 characters long.");
    }

    const payload: Record<string, unknown> = {
      id: storyId,
      title: clampStr(story.title, 160, "UNTITLED STORY").toUpperCase(),
      subtitle: clampStr(story.subtitle, 240, "A Short Story"),
      length: clampStr(story.length, 40, "5 MIN READ").toUpperCase(),
      excerpt: clampStr(story.excerpt, 600, cleanContent.slice(0, 180)),
      content: cleanContent,
      atmosphere: clampStr(story.atmosphere, 80, "Atmospheric & Intimate"),
      image: clampStr(story.image, 500, DEFAULT_STORY_IMAGE),
      edition: clampStr(story.edition, 40, "EDITION I").toUpperCase(),
      createdAtIso,
      createdAt: createdAtValue,
      updatedAt: serverTimestamp(),
    };

    if (story.sourceFileName) {
      payload.sourceFileName = clampStr(story.sourceFileName, 200);
    }

    await setDoc(ref, payload);

    return {
      ...story,
      id: storyId,
      title: String(payload.title),
      subtitle: String(payload.subtitle),
      length: String(payload.length),
      excerpt: String(payload.excerpt),
      content: String(payload.content),
      atmosphere: String(payload.atmosphere),
      image: String(payload.image),
      edition: String(payload.edition),
      sourceFileName: payload.sourceFileName ? String(payload.sourceFileName) : undefined,
      createdAtIso,
      updatedAtIso: new Date().toISOString(),
      isBuiltIn: false,
    };
  } catch (error) {
    if ((error as { __firestoreHandled?: boolean })?.__firestoreHandled) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteShortStoryFromFirestore(storyIdRaw: string): Promise<void> {
  if (!isFirebaseAdminUser(auth.currentUser)) {
    throw new Error(
      `Admin Google account (${BOOTSTRAPPED_ADMIN_EMAIL}) must be signed in to delete short stories.`
    );
  }
  const storyId = sanitizeStoryId(storyIdRaw);
  const path = `shortStories/${storyId}`;
  try {
    await deleteDoc(doc(db, "shortStories", storyId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeShortStories(
  onStories: (stories: ShortStory[]) => void,
  onError?: (err: unknown) => void
): () => void {
  return onSnapshot(
    collection(db, "shortStories"),
    (snapshot) => {
      const stories = snapshot.docs
        .map((d) => docToShortStory(d.id, d.data()))
        .sort(
          (a, b) =>
            new Date(a.createdAtIso || 0).getTime() - new Date(b.createdAtIso || 0).getTime()
        );
      onStories(stories);
    },
    (error) => {
      if (onError) {
        onError(error);
      } else {
        console.warn("Short stories live subscription warning:", error);
      }
    }
  );
}

export async function deleteOrderFromFirestore(orderIdRaw: string): Promise<void> {
  if (!isFirebaseAdminUser(auth.currentUser)) {
    throw new Error(
      `Admin Google account (${BOOTSTRAPPED_ADMIN_EMAIL}) must be signed in to delete orders.`
    );
  }
  const orderId = sanitizeDocId(orderIdRaw, "ord");
  const path = `orders/${orderId}`;
  try {
    await deleteDoc(doc(db, "orders", orderId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function clearAllOrdersAndLogsFromFirestore(options?: {
  knownOrderIds?: string[];
  knownLogIds?: string[];
}): Promise<{
  deletedOrders: number;
  deletedLogs: number;
  failedOrders: number;
  failedLogs: number;
}> {
  if (!isFirebaseAdminUser(auth.currentUser)) {
    throw new Error(
      `Admin Google account (${BOOTSTRAPPED_ADMIN_EMAIL}) must be signed in to clear cloud database records.`
    );
  }

  let deletedOrders = 0;
  let deletedLogs = 0;
  let failedOrders = 0;
  let failedLogs = 0;

  // 1) Collect all order doc IDs directly from server (fallback to cache) + any known UI IDs
  const orderIdSet = new Set<string>(options?.knownOrderIds || []);
  try {
    const ordersSnap = await getDocsFromServer(collection(db, "orders")).catch(() =>
      getDocs(collection(db, "orders"))
    );
    for (const d of ordersSnap.docs) {
      orderIdSet.add(d.id);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, "orders");
  }

  const orderIds = Array.from(orderIdSet).filter(Boolean);
  for (let i = 0; i < orderIds.length; i += 350) {
    const chunk = orderIds.slice(i, i + 350);
    try {
      const batch = writeBatch(db);
      for (const id of chunk) {
        batch.delete(doc(db, "orders", id));
      }
      await batch.commit();
      deletedOrders += chunk.length;
    } catch {
      // Fall back to per-document deletion so one malformed doc never blocks clearing the rest
      const results = await Promise.allSettled(
        chunk.map((id) => deleteDoc(doc(db, "orders", id)))
      );
      for (const r of results) {
        if (r.status === "fulfilled") deletedOrders += 1;
        else failedOrders += 1;
      }
    }
  }

  // 2) Collect all activityLog doc IDs directly from server (fallback to cache) + any known UI IDs
  const logIdSet = new Set<string>(options?.knownLogIds || []);
  try {
    const logsSnap = await getDocsFromServer(collection(db, "activityLogs")).catch(() =>
      getDocs(collection(db, "activityLogs"))
    );
    for (const d of logsSnap.docs) {
      logIdSet.add(d.id);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, "activityLogs");
  }

  const logIds = Array.from(logIdSet).filter(Boolean);
  for (let i = 0; i < logIds.length; i += 350) {
    const chunk = logIds.slice(i, i + 350);
    try {
      const batch = writeBatch(db);
      for (const id of chunk) {
        batch.delete(doc(db, "activityLogs", id));
      }
      await batch.commit();
      deletedLogs += chunk.length;
    } catch {
      const results = await Promise.allSettled(
        chunk.map((id) => deleteDoc(doc(db, "activityLogs", id)))
      );
      for (const r of results) {
        if (r.status === "fulfilled") deletedLogs += 1;
        else failedLogs += 1;
      }
    }
  }

  return { deletedOrders, deletedLogs, failedOrders, failedLogs };
}



