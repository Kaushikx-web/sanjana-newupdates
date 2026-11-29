import "dotenv/config";
import express from "express";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import nodemailer from "nodemailer";
import mammoth from "mammoth";
import { GoogleGenAI, Type } from "@google/genai";

const ADMIN_ID = (process.env.ADMIN_ID || "sanjana.admin").trim();
const ENV_ADMIN_PASSWORD = (process.env.ADMIN_PASSWORD || "").trim();

// Server-side authoritative book pricing (in paise: ₹199 = 19900 paise, 50% off ₹399)
const SERVER_BOOK_CATALOG: Record<string, { title: string; pricePaise: number }> = {
  "dhruv-tara": {
    title: "DHRUV TARA",
    pricePaise: 19900,
  },
};

type PaymentStatus = "paid" | "authorized" | "captured" | "refunded" | "failed";

interface OrderStatusHistoryEntry {
  status: string;
  note?: string;
  emailed: boolean;
  updatedAtIso: string;
}

interface OrderItemDetail {
  bookId: string;
  title: string;
  quantity: number;
  unitPriceCents: number;
  subtotalCents: number;
}

interface StoredOrder {
  orderId: string;
  userId: string;
  buyerName: string;
  buyerEmail: string;
  buyerPhone?: string;
  shippingAddress: string;
  bookSummary: string;
  items?: OrderItemDetail[];
  totalItems: number;
  totalCents: number;
  status: "confirmed";
  paymentProvider?: "razorpay";
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  paymentStatus?: PaymentStatus;
  paymentMethod?: string;
  lastEmailedStatus?: string;
  lastEmailedAtIso?: string;
  adminNotifiedEmail?: string;
  adminNotifiedAtIso?: string;
  fulfillmentStatus?: string;
  statusNote?: string;
  statusHistory?: OrderStatusHistoryEntry[];
  createdAtIso: string;
  updatedAtIso?: string;
}

interface StoredActivityRecord {
  activityId: string;
  userId: string;
  eventType: "ADD_TO_CART" | "UPDATE_CART" | "REMOVE_FROM_CART" | "ORDER_PLACED";
  userName: string;
  userEmail: string;
  bookTitle: string;
  quantity: number;
  originalPrice: string;
  discountedPrice: string;
  totalAmount: string;
  shippingAddress: string;
  orderId: string;
  status: string;
  syncedToSheet: boolean;
  createdAtIso: string;
}

interface StoredShortStory {
  id: string;
  title: string;
  subtitle: string;
  length: string;
  excerpt: string;
  content: string;
  atmosphere: string;
  image: string;
  edition?: string;
  sourceFileName?: string;
  createdAtIso: string;
  updatedAtIso?: string;
}

interface StoreDatabase {
  orders: StoredOrder[];
  activityLogs: StoredActivityRecord[];
  shortStories: StoredShortStory[];
  sheetWebhookUrl: string;
  adminPasswordHash?: string;
  adminNotifyEmail?: string;
  lastClearedAtEpoch?: number;
  activeAdminSession?: {
    token: string;
    adminId: string;
    expiresAt: number;
  } | null;
}

const DATA_DIR = path.join(process.cwd(), "data");
const STORE_FILE = path.join(DATA_DIR, "store.json");

function loadStore(): StoreDatabase {
  try {
    if (fs.existsSync(STORE_FILE)) {
      const raw = fs.readFileSync(STORE_FILE, "utf8");
      const parsed = JSON.parse(raw);
      return {
        orders: Array.isArray(parsed?.orders) ? parsed.orders : [],
        activityLogs: Array.isArray(parsed?.activityLogs) ? parsed.activityLogs : [],
        shortStories: Array.isArray(parsed?.shortStories) ? parsed.shortStories : [],
        sheetWebhookUrl: typeof parsed?.sheetWebhookUrl === "string" ? parsed.sheetWebhookUrl : "",
        adminPasswordHash:
          typeof parsed?.adminPasswordHash === "string" ? parsed.adminPasswordHash : undefined,
        adminNotifyEmail:
          typeof parsed?.adminNotifyEmail === "string" ? parsed.adminNotifyEmail : undefined,
        lastClearedAtEpoch:
          typeof parsed?.lastClearedAtEpoch === "number" ? parsed.lastClearedAtEpoch : undefined,
        activeAdminSession:
          parsed?.activeAdminSession &&
          typeof parsed.activeAdminSession.token === "string" &&
          typeof parsed.activeAdminSession.expiresAt === "number" &&
          parsed.activeAdminSession.expiresAt >= Date.now()
            ? parsed.activeAdminSession
            : null,
      };
    }
  } catch (err) {
    console.error("Failed to read local store.json, starting fresh:", err);
  }
  return { orders: [], activityLogs: [], shortStories: [], sheetWebhookUrl: "" };
}

let storeDb: StoreDatabase = loadStore();

function saveStore() {
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpFile = `${STORE_FILE}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(storeDb, null, 2), "utf8");
    fs.renameSync(tmpFile, STORE_FILE);
  } catch (err) {
    console.error("Failed to persist local store.json:", err);
  }
}

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

function verifyHashedPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, keyHex] = parts;
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(password, salt, 64);
  const storedBuf = Buffer.from(keyHex, "hex");
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

function needsAdminPasswordSetup(): boolean {
  return !ENV_ADMIN_PASSWORD && !storeDb.adminPasswordHash;
}

// Enforce single-person active admin session (persisted across server restarts until expiry/logout)
let activeAdminSession: {
  token: string;
  adminId: string;
  expiresAt: number;
} | null = storeDb.activeAdminSession || null;

// Per-order cooldown map (60 seconds) for customer self-service status email requests
const customerResendCooldown = new Map<string, number>();

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function extractBearerToken(req: express.Request): string | null {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith("Bearer ")) {
    return authHeader.slice(7).trim();
  }
  if (req.body && typeof req.body.token === "string" && req.body.token.trim()) {
    return req.body.token.trim();
  }
  return null;
}

function isValidAdminToken(token: string | null): boolean {
  return Boolean(
    token &&
      activeAdminSession &&
      activeAdminSession.expiresAt >= Date.now() &&
      safeEqual(token, activeAdminSession.token)
  );
}

function cleanEnvSecret(raw: string | undefined): string {
  return (raw || "").trim().replace(/^["']|["']$/g, "").trim();
}

function getRazorpayCredentials(): {
  keyId: string;
  keySecret: string;
  configured: boolean;
  mode: "live" | "test" | "unconfigured";
  keyPrefix: string;
} {
  // Prefer explicit live env vars if provided; otherwise standard RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET
  const liveId = cleanEnvSecret(process.env.RAZORPAY_LIVE_KEY_ID);
  const liveSecret = cleanEnvSecret(process.env.RAZORPAY_LIVE_KEY_SECRET);
  const stdId = cleanEnvSecret(process.env.RAZORPAY_KEY_ID);
  const stdSecret = cleanEnvSecret(process.env.RAZORPAY_KEY_SECRET);

  const keyId = liveId && liveSecret ? liveId : stdId;
  const keySecret = liveId && liveSecret ? liveSecret : stdSecret;
  const configured = Boolean(keyId && keySecret);
  const mode: "live" | "test" | "unconfigured" = !configured
    ? "unconfigured"
    : keyId.startsWith("rzp_live_")
    ? "live"
    : "test";

  return {
    keyId,
    keySecret,
    configured,
    mode,
    keyPrefix: keyId ? keyId.slice(0, 9) : "",
  };
}

function sanitizeStr(val: unknown, maxLen: number, fallback = ""): string {
  const trimmed = String(val ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim();
  if (!trimmed) return fallback;
  return trimmed.slice(0, maxLen);
}

function sanitizeEmail(val: unknown): string {
  const clean = String(val ?? "")
    .replace(/[\r\n\s]/g, "")
    .trim()
    .slice(0, 200);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) ? clean : "";
}

function formatRupees(cents: number): string {
  const val = cents / 100;
  return cents % 100 === 0 ? `₹${val.toFixed(0)}` : `₹${val.toFixed(2)}`;
}

function isAllowedGoogleAppsScriptUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return host === "script.google.com" || host === "script.googleusercontent.com";
  } catch {
    return false;
  }
}

function appendOrderHistory(
  order: StoredOrder,
  status: string,
  note: string | undefined,
  emailed: boolean
) {
  const nowIso = new Date().toISOString();
  const entry: OrderStatusHistoryEntry = {
    status,
    note: note || undefined,
    emailed,
    updatedAtIso: nowIso,
  };
  const existing = Array.isArray(order.statusHistory) ? order.statusHistory : [];
  order.statusHistory = [entry, ...existing].slice(0, 30);
  order.updatedAtIso = nowIso;
}

function findOrHydrateOrder(orderId: string, snapshot?: Record<string, any>): StoredOrder | null {
  const existing = storeDb.orders.find((o) => o.orderId === orderId);
  if (existing) return existing;
  if (!snapshot || typeof snapshot !== "object") return null;

  const buyerEmail = sanitizeEmail(snapshot.buyerEmail);
  if (!buyerEmail) return null;

  const hydrated: StoredOrder = {
    orderId,
    userId: sanitizeStr(snapshot.userId, 128, "cloud_reader"),
    buyerName: sanitizeStr(snapshot.buyerName, 120, "Reader"),
    buyerEmail,
    buyerPhone: snapshot.buyerPhone ? sanitizeStr(snapshot.buyerPhone, 20) : undefined,
    shippingAddress: sanitizeStr(snapshot.shippingAddress, 500, "Address on file"),
    bookSummary: sanitizeStr(snapshot.bookSummary, 300, "Book Order"),
    totalItems: Math.max(1, Math.min(99, Math.round(Number(snapshot.totalItems || 1)))),
    totalCents: Math.max(0, Math.min(100_000_000, Math.round(Number(snapshot.totalCents || 0)))),
    status: "confirmed",
    paymentProvider: snapshot.paymentProvider === "razorpay" ? "razorpay" : undefined,
    razorpayOrderId: snapshot.razorpayOrderId ? sanitizeStr(snapshot.razorpayOrderId, 128) : undefined,
    razorpayPaymentId: snapshot.razorpayPaymentId
      ? sanitizeStr(snapshot.razorpayPaymentId, 128)
      : undefined,
    paymentStatus: snapshot.paymentStatus
      ? normalizeRazorpayPaymentStatus(snapshot.paymentStatus)
      : "paid",
    paymentMethod: snapshot.paymentMethod ? sanitizeStr(snapshot.paymentMethod, 32) : undefined,
    fulfillmentStatus: sanitizeStr(snapshot.fulfillmentStatus, 40, "CONFIRMED").toUpperCase(),
    statusNote: snapshot.statusNote ? sanitizeStr(snapshot.statusNote, 300) : undefined,
    lastEmailedStatus: snapshot.lastEmailedStatus
      ? sanitizeStr(snapshot.lastEmailedStatus, 60)
      : undefined,
    lastEmailedAtIso: snapshot.lastEmailedAtIso
      ? sanitizeStr(snapshot.lastEmailedAtIso, 40)
      : undefined,
    adminNotifiedEmail: snapshot.adminNotifiedEmail
      ? sanitizeStr(snapshot.adminNotifiedEmail, 200)
      : undefined,
    adminNotifiedAtIso: snapshot.adminNotifiedAtIso
      ? sanitizeStr(snapshot.adminNotifiedAtIso, 40)
      : undefined,
    createdAtIso: sanitizeStr(snapshot.createdAtIso, 40, new Date().toISOString()),
  };

  storeDb.orders.unshift(hydrated);
  saveStore();
  return hydrated;
}

// In-memory store of recent Razorpay webhook payment state transitions
const recentWebhookPaymentUpdates = new Map<
  string,
  { status: string; method?: string; orderId?: string; updatedAt: number }
>();

function recordWebhookPaymentUpdate(
  paymentId: string,
  status: string,
  method?: string,
  orderId?: string
) {
  if (!paymentId || !status) return;
  if (recentWebhookPaymentUpdates.size >= 1000) {
    const oldestKey = recentWebhookPaymentUpdates.keys().next().value;
    if (oldestKey) recentWebhookPaymentUpdates.delete(oldestKey);
  }
  recentWebhookPaymentUpdates.set(paymentId, {
    status,
    method,
    orderId,
    updatedAt: Date.now(),
  });
}

function normalizeRazorpayPaymentStatus(
  rawStatus: unknown,
  amountPaise?: unknown,
  amountRefundedPaise?: unknown
): PaymentStatus {
  const amt = Number(amountPaise || 0);
  const refunded = Number(amountRefundedPaise || 0);
  if (amt > 0 && refunded >= amt) {
    return "refunded";
  }
  const s = typeof rawStatus === "string" ? rawStatus.toLowerCase().trim() : "";
  if (s === "authorized" || s === "captured" || s === "refunded" || s === "failed" || s === "paid") {
    return s;
  }
  return "paid";
}

function formatPaymentActivityStatus(
  paymentStatus: string,
  paymentRef: string,
  paymentMethod?: string
): string {
  const statusUpper = sanitizeStr(paymentStatus, 12, "PAID").toUpperCase();
  const methodTag = paymentMethod
    ? `(${sanitizeStr(paymentMethod, 8).toUpperCase()})`
    : "";
  const ref = sanitizeStr(paymentRef, 28);
  return sanitizeStr(
    ref ? `${statusUpper}${methodTag} • ${ref}` : `${statusUpper}${methodTag}`,
    40,
    statusUpper
  );
}

function isGenericPaymentActivityStatus(status: string): boolean {
  const s = (status || "").trim().toUpperCase();
  if (!s) return true;
  return (
    s.startsWith("PAID") ||
    s.startsWith("CAPTURED") ||
    s.startsWith("AUTHORIZED") ||
    s.startsWith("REFUNDED") ||
    s.startsWith("FAILED") ||
    s.startsWith("RECORDED")
  );
}

function escapeHtml(raw: unknown): string {
  return String(raw ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getEmailTransportConfig() {
  const resendApiKey = (process.env.RESEND_API_KEY || "").trim();
  const smtpUser = (process.env.SMTP_USER || "").trim();
  const smtpPass = (process.env.SMTP_PASS || "").trim();
  const smtpHost = (process.env.SMTP_HOST || "smtp.gmail.com").trim();
  const parsedPort = Number(process.env.SMTP_PORT || 465);
  const smtpPort = Number.isFinite(parsedPort) && parsedPort > 0 ? parsedPort : 465;
  const smtpFrom =
    (process.env.SMTP_FROM || "").trim() ||
    (smtpUser
      ? `V Sanjana Editions <${smtpUser}>`
      : "V Sanjana Editions <orders@vsanjana.com>");

  if (resendApiKey) {
    return {
      configured: true as const,
      provider: "resend" as const,
      resendApiKey,
      from: smtpFrom,
    };
  }
  if (smtpUser && smtpPass) {
    return {
      configured: true as const,
      provider: "smtp" as const,
      host: smtpHost,
      port: smtpPort,
      user: smtpUser,
      pass: smtpPass,
      from: smtpFrom,
    };
  }
  return {
    configured: false as const,
    provider: null,
    from: smtpFrom,
  };
}

const DEFAULT_ADMIN_NOTIFY_EMAIL = "diyavunnam@gmail.com";

function getAdminNotifyEmailInfo(): {
  email: string;
  source: "portal" | "env" | "smtp_user" | "default";
} {
  const fromPortal = sanitizeEmail(storeDb.adminNotifyEmail);
  if (fromPortal) return { email: fromPortal, source: "portal" };
  const fromEnv = sanitizeEmail(process.env.ADMIN_NOTIFY_EMAIL);
  if (fromEnv) return { email: fromEnv, source: "env" };
  const fromSmtp = sanitizeEmail(process.env.SMTP_USER);
  if (fromSmtp) return { email: fromSmtp, source: "smtp_user" };
  return { email: DEFAULT_ADMIN_NOTIFY_EMAIL, source: "default" };
}

function buildOrderEmailContent(params: {
  orderId: string;
  buyerName: string;
  buyerEmail: string;
  shippingAddress: string;
  bookSummary: string;
  totalAmount: string;
  razorpayPaymentId?: string;
  orderStatus?: string;
  statusNote?: string;
  isStatusUpdate?: boolean;
}) {
  const statusDisplay = sanitizeStr(params.orderStatus, 40, "CONFIRMED").toUpperCase();
  const noteTrimmed = sanitizeStr(params.statusNote, 300);
  const isUpdate = Boolean(params.isStatusUpdate);

  const safeOrderId = escapeHtml(params.orderId);
  const safeName = escapeHtml(params.buyerName || "Reader");
  const safeBookSummary = escapeHtml(params.bookSummary || "Dhruv Tara");
  const safeTotal = escapeHtml(params.totalAmount || "₹199");
  const safeAddress = escapeHtml(params.shippingAddress || "—");
  const safePaymentId = escapeHtml(params.razorpayPaymentId || "Verified");
  const safeStatus = escapeHtml(statusDisplay);
  const safeNote = escapeHtml(noteTrimmed);

  const stages = ["CONFIRMED", "PACKED", "SHIPPED", "OUT FOR DELIVERY", "DELIVERED"];
  const stageIdx = stages.findIndex((st) => statusDisplay.includes(st));
  const resolvedIdx = stageIdx >= 0 ? stageIdx : statusDisplay.includes("CANCEL") ? -1 : 0;

  const progressCells = stages
    .map((stage, idx) => {
      const done = resolvedIdx >= 0 && idx <= resolvedIdx;
      const isCurrent = idx === resolvedIdx;
      const bg = done ? "#2C0C0E" : "#E6DDD0";
      const textColor = isCurrent ? "#2C0C0E" : done ? "#5C2A2E" : "#9E8B8D";
      return `<td style="width:20%;text-align:center;vertical-align:top;padding:0 3px;">
        <div style="height:5px;background-color:${bg};margin-bottom:6px;"></div>
        <span style="font-family:monospace;font-size:9px;letter-spacing:0.06em;font-weight:${
          isCurrent ? "700" : "500"
        };color:${textColor};">${stage}</span>
      </td>`;
    })
    .join("");

  const subject = isUpdate
    ? `Order Status Update: ${statusDisplay} — ${params.orderId} | V Sanjana Editions`
    : `Order Confirmed — ${params.orderId} | V Sanjana Editions`;

  const eyebrow = isUpdate
    ? "V SANJANA EDITIONS // ORDER STATUS UPDATE"
    : "V SANJANA EDITIONS // ORDER CONFIRMATION";
  const heading = isUpdate ? `Order Status: ${safeStatus}` : "Your Order Is Confirmed";
  const introLine = isUpdate
    ? `We are writing to share the latest status update on your edition order (${safeOrderId}).`
    : "Thank you for your order. Your payment has been verified and your edition is now confirmed for fulfillment.";

  const textBody = [
    `Dear ${params.buyerName || "Reader"},`,
    "",
    isUpdate
      ? `Your order (${params.orderId}) status is now: ${statusDisplay}`
      : `Your order (${params.orderId}) has been confirmed!`,
    noteTrimmed ? `Note / Tracking Info: ${noteTrimmed}` : "",
    "",
    `Book(s): ${params.bookSummary}`,
    `Total Paid: ${params.totalAmount}`,
    `Order Status: ${statusDisplay}`,
    params.razorpayPaymentId ? `Razorpay Payment ID: ${params.razorpayPaymentId}` : "",
    params.shippingAddress ? `Shipping Address: ${params.shippingAddress}` : "",
    "",
    "Thank you for reading with V Sanjana Editions.",
  ]
    .filter(Boolean)
    .join("\n");

  const noteHtmlBlock = safeNote
    ? `<div style="background-color:#EFE6D6;border-left:3px solid #6E262B;padding:12px 16px;margin-bottom:20px;font-family:Arial,sans-serif;font-size:13px;line-height:1.55;color:#2C0C0E;">
        <strong style="display:block;font-family:monospace;font-size:10px;letter-spacing:0.15em;text-transform:uppercase;color:#6E262B;margin-bottom:4px;">Tracking / Delivery Note</strong>
        ${safeNote}
      </div>`
    : "";

  const progressHtmlBlock =
    resolvedIdx >= 0
      ? `<table style="width:100%;border-collapse:collapse;margin-bottom:22px;"><tr>${progressCells}</tr></table>`
      : "";

  const htmlBody = `
  <div style="margin:0;padding:32px 16px;background-color:#F6F0E4;font-family:Georgia,'Times New Roman',serif;color:#2C0C0E;">
    <div style="max-width:560px;margin:0 auto;background-color:#FAF6EE;border:1px solid rgba(44,12,14,0.15);padding:36px 32px;">
      <p style="margin:0 0 8px 0;font-family:monospace;font-size:11px;letter-spacing:0.22em;text-transform:uppercase;color:#6E262B;">
        ${eyebrow}
      </p>
      <h1 style="margin:0 0 18px 0;font-size:26px;font-weight:400;letter-spacing:0.04em;color:#2C0C0E;">
        ${heading}
      </h1>
      <p style="margin:0 0 20px 0;font-family:Arial,sans-serif;font-size:14px;line-height:1.6;color:#3E1B1D;">
        Dear ${safeName},<br/><br/>
        ${introLine}
      </p>
      ${progressHtmlBlock}
      ${noteHtmlBlock}
      <div style="background-color:#F3ECE0;border:1px solid rgba(44,12,14,0.12);padding:18px 20px;margin-bottom:24px;">
        <table style="width:100%;border-collapse:collapse;font-family:Arial,sans-serif;font-size:13px;color:#2C0C0E;">
          <tr>
            <td style="padding:6px 0;color:#6E262B;font-weight:600;">Order ID</td>
            <td style="padding:6px 0;text-align:right;font-family:monospace;">${safeOrderId}</td>
          </tr>
          <tr>
            <td style="padding:6px 0;color:#6E262B;font-weight:600;">Edition</td>
            <td style="padding:6px 0;text-align:right;">${safeBookSummary}</td>
          </tr>
          <tr>
            <td style="padding:6px 0;color:#6E262B;font-weight:600;">Total Paid</td>
            <td style="padding:6px 0;text-align:right;font-weight:700;">${safeTotal}</td>
          </tr>
          <tr>
            <td style="padding:6px 0;color:#6E262B;font-weight:600;">Payment ID</td>
            <td style="padding:6px 0;text-align:right;font-family:monospace;">${safePaymentId}</td>
          </tr>
          <tr>
            <td style="padding:6px 0;color:#6E262B;font-weight:600;">Order Status</td>
            <td style="padding:6px 0;text-align:right;font-family:monospace;font-weight:700;color:#14532D;">${safeStatus}</td>
          </tr>
          <tr>
            <td style="padding:8px 0 2px 0;color:#6E262B;font-weight:600;vertical-align:top;">Shipping Address</td>
            <td style="padding:8px 0 2px 0;text-align:right;line-height:1.45;">${safeAddress}</td>
          </tr>
        </table>
      </div>
      <p style="margin:0;font-family:Arial,sans-serif;font-size:12px;line-height:1.6;color:#6B4A4C;">
        Please retain your Order ID (<strong>${safeOrderId}</strong>) for future reference. We appreciate your support for independent literature.
      </p>
    </div>
  </div>`;

  return { subject, textBody, htmlBody };
}

async function sendOrderEmailViaServer(params: {
  orderId: string;
  buyerName: string;
  buyerEmail: string;
  shippingAddress: string;
  bookSummary: string;
  totalAmount: string;
  razorpayPaymentId?: string;
  paymentStatus?: string;
  orderStatus?: string;
  statusNote?: string;
  isStatusUpdate?: boolean;
}): Promise<{
  sent: boolean;
  configured: boolean;
  provider?: string | null;
  reason?: string;
  subject: string;
  textBody: string;
  htmlBody: string;
}> {
  const safeRecipient = sanitizeEmail(params.buyerEmail);
  if (!safeRecipient) {
    throw new Error("Invalid customer email address.");
  }

  const { subject, textBody, htmlBody } = buildOrderEmailContent({
    orderId: params.orderId,
    buyerName: params.buyerName,
    buyerEmail: safeRecipient,
    shippingAddress: params.shippingAddress,
    bookSummary: params.bookSummary,
    totalAmount: params.totalAmount,
    razorpayPaymentId: params.razorpayPaymentId,
    orderStatus: params.orderStatus || (params.paymentStatus || "CONFIRMED").toUpperCase(),
    statusNote: params.statusNote,
    isStatusUpdate: params.isStatusUpdate,
  });

  const cfg = getEmailTransportConfig();
  if (!cfg.configured) {
    return {
      sent: false,
      configured: false,
      provider: null,
      reason:
        "Server SMTP is not configured. Connect your Gmail account below to send this email directly in 1 click, or open it in Gmail.",
      subject,
      textBody,
      htmlBody,
    };
  }

  if (cfg.provider === "resend") {
    const resendRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.resendApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: cfg.from,
        to: [safeRecipient],
        subject,
        text: textBody,
        html: htmlBody,
      }),
    });
    if (!resendRes.ok) {
      const errTxt = await resendRes.text();
      throw new Error(`Resend API error: ${errTxt}`);
    }
    return { sent: true, configured: true, provider: "resend", subject, textBody, htmlBody };
  }

  const transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.port === 465,
    auth: {
      user: cfg.user,
      pass: cfg.pass,
    },
  });

  await transporter.sendMail({
    from: cfg.from,
    to: safeRecipient,
    subject,
    text: textBody,
    html: htmlBody,
  });

  return { sent: true, configured: true, provider: "smtp", subject, textBody, htmlBody };
}

function formatIstTimestamp(isoString: string): string {
  try {
    return new Date(isoString).toLocaleString("en-IN", {
      timeZone: "Asia/Kolkata",
      dateStyle: "medium",
      timeStyle: "short",
    }) + " IST";
  } catch {
    return isoString;
  }
}

function buildAdminNewOrderEmailContent(order: StoredOrder, isTest = false) {
  const totalFormatted = formatRupees(order.totalCents);
  const paymentStatusDisplay = sanitizeStr(order.paymentStatus, 24, "PAID").toUpperCase();
  const paymentMethodDisplay = sanitizeStr(order.paymentMethod, 32, "Razorpay").toUpperCase();
  const fulfillmentDisplay = sanitizeStr(order.fulfillmentStatus, 40, "CONFIRMED").toUpperCase();
  const orderedAtIst = formatIstTimestamp(order.createdAtIso);

  const items: OrderItemDetail[] =
    Array.isArray(order.items) && order.items.length > 0
      ? order.items
      : [
          {
            bookId: "edition",
            title: order.bookSummary || "Book Order",
            quantity: Math.max(1, order.totalItems || 1),
            unitPriceCents:
              order.totalItems > 0 ? Math.round(order.totalCents / order.totalItems) : order.totalCents,
            subtotalCents: order.totalCents,
          },
        ];

  const subjectPrefix = isTest ? "[TEST ALERT] " : "";
  const subject = `${subjectPrefix}New Paid Order: ${order.orderId} — ${totalFormatted} (${order.buyerName}) | V Sanjana Editions`;

  const appUrl = (process.env.APP_URL || "").trim().replace(/\/+$/, "");
  const adminUrl = appUrl && /^https?:\/\//i.test(appUrl) ? `${appUrl}/#admin` : "";

  const textLines = [
    isTest
      ? "TEST OWNER ORDER NOTIFICATION — V SANJANA EDITIONS"
      : "NEW PAID ORDER RECEIVED — V SANJANA EDITIONS",
    "==================================================",
    "",
    "ORDER & PAYMENT SUMMARY",
    `Order ID:            ${order.orderId}`,
    `Placed At:           ${orderedAtIst} (${order.createdAtIso})`,
    `Total Paid:          ${totalFormatted} (${order.totalItems} ${order.totalItems === 1 ? "copy" : "copies"})`,
    `Payment Status:      ${paymentStatusDisplay}`,
    `Payment Method:      ${paymentMethodDisplay}`,
    `Fulfillment Status:  ${fulfillmentDisplay}`,
    `Razorpay Payment ID: ${order.razorpayPaymentId || "—"}`,
    `Razorpay Order ID:   ${order.razorpayOrderId || "—"}`,
    "",
    "CUSTOMER DETAILS",
    `Customer Name:       ${order.buyerName}`,
    `Customer Email:      ${order.buyerEmail}`,
    `Mobile Number:       ${order.buyerPhone || "Not provided"}`,
    `Shipping Address:    ${order.shippingAddress}`,
    "",
    "ITEMIZED BOOKS ORDERED",
    ...items.map(
      (item, idx) =>
        `${idx + 1}. ${item.title} — Qty: ${item.quantity} × ${formatRupees(item.unitPriceCents)} = ${formatRupees(item.subtotalCents)}`
    ),
    `Grand Total:         ${totalFormatted}`,
    order.statusNote ? `\nDelivery / Tracking Note: ${order.statusNote}` : "",
    adminUrl ? `\nManage & Ship This Order in Admin Portal:\n${adminUrl}` : "",
  ].filter(Boolean);

  const textBody = textLines.join("\n");

  const safeOrderId = escapeHtml(order.orderId);
  const safeName = escapeHtml(order.buyerName || "Reader");
  const safeEmail = escapeHtml(order.buyerEmail || "—");
  const safePhone = escapeHtml(order.buyerPhone || "Not provided");
  const safeAddress = escapeHtml(order.shippingAddress || "—");
  const safeTotal = escapeHtml(totalFormatted);
  const safePayStatus = escapeHtml(paymentStatusDisplay);
  const safePayMethod = escapeHtml(paymentMethodDisplay);
  const safeFulfillment = escapeHtml(fulfillmentDisplay);
  const safeRzpPaymentId = escapeHtml(order.razorpayPaymentId || "—");
  const safeRzpOrderId = escapeHtml(order.razorpayOrderId || "—");
  const safeOrderedAt = escapeHtml(orderedAtIst);
  const safeNote = escapeHtml(order.statusNote || "");

  const itemRowsHtml = items
    .map(
      (item) => `
      <tr>
        <td style="padding:10px 8px;border-bottom:1px solid rgba(44,12,14,0.1);font-family:Georgia,'Times New Roman',serif;font-size:14px;color:#2C0C0E;">
          ${escapeHtml(item.title)}
        </td>
        <td style="padding:10px 8px;border-bottom:1px solid rgba(44,12,14,0.1);text-align:center;font-family:monospace;font-size:12px;color:#2C0C0E;">
          ${item.quantity}
        </td>
        <td style="padding:10px 8px;border-bottom:1px solid rgba(44,12,14,0.1);text-align:right;font-family:monospace;font-size:12px;color:#6B4A4C;">
          ${escapeHtml(formatRupees(item.unitPriceCents))}
        </td>
        <td style="padding:10px 8px;border-bottom:1px solid rgba(44,12,14,0.1);text-align:right;font-family:monospace;font-size:12px;font-weight:700;color:#2C0C0E;">
          ${escapeHtml(formatRupees(item.subtotalCents))}
        </td>
      </tr>`
    )
    .join("");

  const adminButtonHtml = adminUrl
    ? `<div style="margin-top:24px;text-align:center;">
        <a href="${escapeHtml(adminUrl)}" style="display:inline-block;background-color:#2C0C0E;color:#FAF6EE;text-decoration:none;padding:12px 24px;font-family:monospace;font-size:11px;letter-spacing:0.18em;text-transform:uppercase;">
          Open Admin Portal to Ship &amp; Update Status
        </a>
      </div>`
    : "";

  const htmlBody = `
  <div style="margin:0;padding:28px 16px;background-color:#F6F0E4;font-family:Arial,sans-serif;color:#2C0C0E;">
    <div style="max-width:600px;margin:0 auto;background-color:#FAF6EE;border:1px solid rgba(44,12,14,0.18);padding:32px;">
      <p style="margin:0 0 6px 0;font-family:monospace;font-size:11px;letter-spacing:0.2em;text-transform:uppercase;color:#14532D;font-weight:700;">
        ${isTest ? "TEST OWNER NOTIFICATION // " : ""}NEW PAID ORDER RECEIVED
      </p>
      <h1 style="margin:0 0 6px 0;font-family:Georgia,'Times New Roman',serif;font-size:26px;font-weight:400;color:#2C0C0E;">
        ${safeTotal} Paid by ${safeName}
      </h1>
      <p style="margin:0 0 22px 0;font-family:monospace;font-size:11px;color:#6E262B;">
        Order ${safeOrderId} &bull; ${safeOrderedAt}
      </p>

      <div style="background-color:#F3ECE0;border:1px solid rgba(44,12,14,0.12);padding:16px 18px;margin-bottom:18px;">
        <p style="margin:0 0 10px 0;font-family:monospace;font-size:10px;letter-spacing:0.18em;text-transform:uppercase;color:#6E262B;font-weight:700;">
          Customer &amp; Shipping Details
        </p>
        <table style="width:100%;border-collapse:collapse;font-size:13px;color:#2C0C0E;">
          <tr>
            <td style="padding:5px 0;color:#6E262B;font-weight:600;width:36%;">Customer Name</td>
            <td style="padding:5px 0;text-align:right;font-weight:600;">${safeName}</td>
          </tr>
          <tr>
            <td style="padding:5px 0;color:#6E262B;font-weight:600;">Email Address</td>
            <td style="padding:5px 0;text-align:right;font-family:monospace;font-size:12px;">${safeEmail}</td>
          </tr>
          <tr>
            <td style="padding:5px 0;color:#6E262B;font-weight:600;">Mobile Number</td>
            <td style="padding:5px 0;text-align:right;font-family:monospace;font-size:12px;">${safePhone}</td>
          </tr>
          <tr>
            <td style="padding:7px 0 2px 0;color:#6E262B;font-weight:600;vertical-align:top;">Shipping Address</td>
            <td style="padding:7px 0 2px 0;text-align:right;line-height:1.5;">${safeAddress}</td>
          </tr>
        </table>
      </div>

      <div style="border:1px solid rgba(44,12,14,0.12);background-color:#FFFFFF;padding:16px 18px;margin-bottom:18px;">
        <p style="margin:0 0 10px 0;font-family:monospace;font-size:10px;letter-spacing:0.18em;text-transform:uppercase;color:#6E262B;font-weight:700;">
          Itemized Order Details
        </p>
        <table style="width:100%;border-collapse:collapse;">
          <thead>
            <tr style="border-bottom:2px solid rgba(44,12,14,0.15);font-family:monospace;font-size:10px;text-transform:uppercase;color:#6E262B;">
              <th style="padding:6px 8px;text-align:left;">Book Edition</th>
              <th style="padding:6px 8px;text-align:center;">Qty</th>
              <th style="padding:6px 8px;text-align:right;">Price</th>
              <th style="padding:6px 8px;text-align:right;">Subtotal</th>
            </tr>
          </thead>
          <tbody>
            ${itemRowsHtml}
          </tbody>
          <tfoot>
            <tr>
              <td colspan="3" style="padding:12px 8px 4px 8px;text-align:right;font-family:monospace;font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:#6E262B;font-weight:700;">
                Total Paid (${order.totalItems} ${order.totalItems === 1 ? "copy" : "copies"})
              </td>
              <td style="padding:12px 8px 4px 8px;text-align:right;font-family:monospace;font-size:15px;font-weight:700;color:#14532D;">
                ${safeTotal}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      <div style="background-color:#F3ECE0;border:1px solid rgba(44,12,14,0.12);padding:16px 18px;">
        <p style="margin:0 0 10px 0;font-family:monospace;font-size:10px;letter-spacing:0.18em;text-transform:uppercase;color:#6E262B;font-weight:700;">
          Razorpay Payment Verification
        </p>
        <table style="width:100%;border-collapse:collapse;font-size:12px;color:#2C0C0E;">
          <tr>
            <td style="padding:4px 0;color:#6E262B;font-weight:600;">Payment Status</td>
            <td style="padding:4px 0;text-align:right;font-family:monospace;font-weight:700;color:#14532D;">${safePayStatus}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;color:#6E262B;font-weight:600;">Payment Method</td>
            <td style="padding:4px 0;text-align:right;font-family:monospace;">${safePayMethod}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;color:#6E262B;font-weight:600;">Razorpay Payment ID</td>
            <td style="padding:4px 0;text-align:right;font-family:monospace;">${safeRzpPaymentId}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;color:#6E262B;font-weight:600;">Razorpay Order ID</td>
            <td style="padding:4px 0;text-align:right;font-family:monospace;">${safeRzpOrderId}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;color:#6E262B;font-weight:600;">Fulfillment Status</td>
            <td style="padding:4px 0;text-align:right;font-family:monospace;">${safeFulfillment}</td>
          </tr>
          ${
            safeNote
              ? `<tr><td style="padding:6px 0 2px 0;color:#6E262B;font-weight:600;">Note</td><td style="padding:6px 0 2px 0;text-align:right;">${safeNote}</td></tr>`
              : ""
          }
        </table>
      </div>

      ${adminButtonHtml}

      <p style="margin:18px 0 0 0;font-size:11px;line-height:1.5;color:#6B4A4C;">
        Tip: Replying directly to this email will address the customer (${safeEmail}).
      </p>
    </div>
  </div>`;

  return { subject, textBody, htmlBody };
}

async function sendAdminOrderAlertViaServer(
  order: StoredOrder,
  options?: { overrideRecipient?: string; isTest?: boolean }
): Promise<{
  sent: boolean;
  configured: boolean;
  recipient: string;
  provider?: string | null;
  reason?: string;
  subject: string;
  textBody: string;
  htmlBody: string;
}> {
  const recipient = sanitizeEmail(options?.overrideRecipient) || getAdminNotifyEmailInfo().email;
  const { subject, textBody, htmlBody } = buildAdminNewOrderEmailContent(
    order,
    Boolean(options?.isTest)
  );

  if (!recipient) {
    return {
      sent: false,
      configured: getEmailTransportConfig().configured,
      recipient: "",
      provider: getEmailTransportConfig().provider,
      reason:
        "No owner notification email is set yet. Save your email in Admin Portal → Owner Order Alerts (or set ADMIN_NOTIFY_EMAIL in Settings → Secrets).",
      subject,
      textBody,
      htmlBody,
    };
  }

  const cfg = getEmailTransportConfig();
  if (!cfg.configured) {
    return {
      sent: false,
      configured: false,
      recipient,
      provider: null,
      reason:
        "Server SMTP is not configured. Connect your Gmail account to send immediately, or add SMTP_USER + SMTP_PASS in Settings → Secrets for automated alerts.",
      subject,
      textBody,
      htmlBody,
    };
  }

  const replyToEmail = sanitizeEmail(order.buyerEmail);

  if (cfg.provider === "resend") {
    const resendRes = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.resendApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: cfg.from,
        to: [recipient],
        ...(replyToEmail ? { reply_to: replyToEmail } : {}),
        subject,
        text: textBody,
        html: htmlBody,
      }),
    });
    if (!resendRes.ok) {
      const errTxt = await resendRes.text();
      throw new Error(`Resend API error: ${errTxt}`);
    }
    return {
      sent: true,
      configured: true,
      recipient,
      provider: "resend",
      subject,
      textBody,
      htmlBody,
    };
  }

  const transporter = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.port === 465,
    auth: {
      user: cfg.user,
      pass: cfg.pass,
    },
  });

  await transporter.sendMail({
    from: cfg.from,
    to: recipient,
    ...(replyToEmail ? { replyTo: replyToEmail } : {}),
    subject,
    text: textBody,
    html: htmlBody,
  });

  return { sent: true, configured: true, recipient, provider: "smtp", subject, textBody, htmlBody };
}

async function pushOrdersToSheetWebhook(orders: StoredOrder[]): Promise<{
  pushed: number;
  error?: string;
}> {
  const webhookUrl = (storeDb.sheetWebhookUrl || "").trim();
  if (!webhookUrl || orders.length === 0) {
    return { pushed: 0 };
  }
  if (!isAllowedGoogleAppsScriptUrl(webhookUrl)) {
    return {
      pushed: 0,
      error: "Webhook URL must be a valid https://script.google.com/ URL.",
    };
  }

  try {
    const rows = orders.map((o) => ({
      timestampUtc: o.createdAtIso,
      eventType: "ORDER_PLACED",
      buyerName: o.buyerName,
      buyerEmail: o.buyerEmail,
      bookTitle: o.bookSummary,
      quantity: o.totalItems,
      originalPrice: "₹399",
      discountedPrice: "₹199",
      totalAmount: formatRupees(o.totalCents),
      shippingAddress: o.shippingAddress,
      orderId: o.orderId,
      status: o.fulfillmentStatus || (o.paymentStatus ? o.paymentStatus.toUpperCase() : "CONFIRMED"),
      razorpayPaymentId: o.razorpayPaymentId || "",
      statusNote: o.statusNote || "",
    }));

    const res = await fetch(webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ eventType: "ORDER_PLACED", orders: rows }),
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => "");
      return { pushed: 0, error: `Sheet webhook responded ${res.status}: ${txt.slice(0, 150)}` };
    }

    const syncedOrderIds = new Set(orders.map((o) => o.orderId));
    for (const act of storeDb.activityLogs) {
      if (act.eventType === "ORDER_PLACED" && syncedOrderIds.has(act.orderId)) {
        act.syncedToSheet = true;
      }
    }
    saveStore();
    return { pushed: orders.length };
  } catch (err: any) {
    return { pushed: 0, error: err?.message || "Failed to reach Google Sheet webhook." };
  }
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.set("trust proxy", 1);

  app.use(
    express.json({
      limit: "16mb",
      verify: (req: express.Request & { rawBody?: Buffer }, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );

  app.get("/api/health", (_req, res) => {
    const rzpCfg = getRazorpayCredentials();
    return res.json({
      ok: true,
      env: process.env.NODE_ENV || "development",
      razorpayConfigured: rzpCfg.configured,
      razorpayMode: rzpCfg.mode,
    });
  });

  // --- Single-Person Admin Portal Auth Endpoints ---
  app.get("/api/admin/auth-status", (_req, res) => {
    return res.json({
      needsSetup: needsAdminPasswordSetup(),
      adminIdHint: ADMIN_ID,
    });
  });

  // One-time first-run admin password claim (locked permanently once claimed or when ADMIN_PASSWORD env is set)
  app.post("/api/admin/setup", (req, res) => {
    if (!needsAdminPasswordSetup()) {
      return res.status(403).json({
        error: "Admin password is already configured. Please sign in normally.",
      });
    }

    const adminId = String(req.body?.adminId || "").trim();
    const password = String(req.body?.password || "");

    if (!adminId || !safeEqual(adminId, ADMIN_ID)) {
      return res.status(400).json({ error: `Admin ID must be "${ADMIN_ID}".` });
    }
    if (password.length < 8 || password.length > 128) {
      return res
        .status(400)
        .json({ error: "Please choose an Admin Password between 8 and 128 characters." });
    }

    storeDb.adminPasswordHash = hashPassword(password);
    saveStore();

    const token = crypto.randomBytes(32).toString("hex");
    activeAdminSession = {
      token,
      adminId: ADMIN_ID,
      expiresAt: Date.now() + 1000 * 60 * 60 * 8,
    };

    return res.json({
      token,
      adminId: ADMIN_ID,
      expiresAt: activeAdminSession.expiresAt,
    });
  });

  app.post("/api/admin/login", (req, res) => {
    if (needsAdminPasswordSetup()) {
      return res.status(409).json({
        needsSetup: true,
        error: "No admin password has been claimed yet. Please set your Admin Password first.",
      });
    }

    const adminId = String(req.body?.adminId || "").trim();
    const password = String(req.body?.password || "");

    if (!adminId || !password) {
      return res.status(400).json({ error: "Admin ID and Password are required." });
    }

    const idMatches = safeEqual(adminId, ADMIN_ID);
    const passwordMatches = ENV_ADMIN_PASSWORD
      ? safeEqual(password, ENV_ADMIN_PASSWORD)
      : Boolean(storeDb.adminPasswordHash && verifyHashedPassword(password, storeDb.adminPasswordHash));

    if (!idMatches || !passwordMatches) {
      return res.status(401).json({ error: "Invalid Admin ID or Password." });
    }

    const token = crypto.randomBytes(32).toString("hex");
    activeAdminSession = {
      token,
      adminId: ADMIN_ID,
      expiresAt: Date.now() + 1000 * 60 * 60 * 8,
    };
    storeDb.activeAdminSession = activeAdminSession;
    saveStore();

    return res.json({
      token,
      adminId: ADMIN_ID,
      expiresAt: activeAdminSession.expiresAt,
    });
  });

  app.get("/api/admin/verify", (req, res) => {
    const token = extractBearerToken(req);
    if (!isValidAdminToken(token)) {
      return res.status(401).json({ valid: false });
    }

    return res.json({
      valid: true,
      adminId: activeAdminSession!.adminId,
      expiresAt: activeAdminSession!.expiresAt,
    });
  });

  app.post("/api/admin/logout", (req, res) => {
    const token = extractBearerToken(req);
    if (token && activeAdminSession && safeEqual(token, activeAdminSession.token)) {
      activeAdminSession = null;
      storeDb.activeAdminSession = null;
      saveStore();
    }
    return res.json({ success: true });
  });

  // --- Public Customer Orders & Activity Endpoints ---
  app.get("/api/orders", (req, res) => {
    const emailParam = String(req.query.email || "").trim().toLowerCase();
    const orderIdsParam = String(req.query.orderIds || "").trim();
    const requestedIds = new Set(
      orderIdsParam
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean)
    );

    if (!emailParam && requestedIds.size === 0) {
      return res.json({ orders: [] });
    }

    const matched = storeDb.orders
      .filter((o) => {
        if (emailParam && o.buyerEmail.toLowerCase() === emailParam) return true;
        if (requestedIds.size > 0 && requestedIds.has(o.orderId)) return true;
        return false;
      })
      .sort((a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime());

    return res.json({ orders: matched });
  });

  // Customer self-service: request a fresh copy of their order status email (strictly to the order's recorded buyerEmail)
  app.post("/api/orders/:orderId/request-status-email", async (req, res) => {
    try {
      const orderId = sanitizeStr(req.params.orderId, 128);
      const suppliedEmail = sanitizeEmail(req.body?.email);
      if (!orderId || !suppliedEmail) {
        return res.status(400).json({ error: "Valid order ID and order email are required." });
      }

      const order = storeDb.orders.find((o) => o.orderId === orderId);
      if (!order || order.buyerEmail.toLowerCase() !== suppliedEmail.toLowerCase()) {
        return res.status(404).json({ error: "Order not found for that email address." });
      }

      const lastSentAt = customerResendCooldown.get(orderId) || 0;
      const elapsedMs = Date.now() - lastSentAt;
      if (elapsedMs < 60_000) {
        const waitSec = Math.ceil((60_000 - elapsedMs) / 1000);
        return res.status(429).json({
          error: `Please wait ${waitSec}s before requesting another status email for this order.`,
        });
      }

      const currentStatus = (order.fulfillmentStatus || "CONFIRMED").toUpperCase();
      const emailResult = await sendOrderEmailViaServer({
        orderId: order.orderId,
        buyerName: order.buyerName,
        buyerEmail: order.buyerEmail,
        shippingAddress: order.shippingAddress,
        bookSummary: order.bookSummary,
        totalAmount: formatRupees(order.totalCents),
        razorpayPaymentId: order.razorpayPaymentId,
        paymentStatus: order.paymentStatus,
        orderStatus: currentStatus,
        statusNote: order.statusNote,
        isStatusUpdate: currentStatus !== "CONFIRMED",
      });

      if (emailResult.sent) {
        customerResendCooldown.set(orderId, Date.now());
        order.lastEmailedStatus = currentStatus;
        order.lastEmailedAtIso = new Date().toISOString();
        appendOrderHistory(order, currentStatus, order.statusNote, true);
        saveStore();
      }

      return res.json({
        sent: emailResult.sent,
        configured: emailResult.configured,
        message: emailResult.sent
          ? `Current order status (${currentStatus}) has been emailed to ${order.buyerEmail}.`
          : "Automated email delivery is not yet enabled by the store admin. Your live order status is shown above.",
        order,
      });
    } catch (err: any) {
      console.error("Customer status email request error:", err);
      return res.status(500).json({
        sent: false,
        error: err?.message || "Unable to send order status email right now.",
      });
    }
  });

  app.post("/api/activity", (req, res) => {
    const rawEvent = String(req.body?.eventType || "").trim();
    if (
      rawEvent !== "ADD_TO_CART" &&
      rawEvent !== "UPDATE_CART" &&
      rawEvent !== "REMOVE_FROM_CART"
    ) {
      return res.status(400).json({ error: "Unsupported activity eventType." });
    }

    const record: StoredActivityRecord = {
      activityId: `act_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
      userId: sanitizeStr(req.body?.userId, 128, "guest"),
      eventType: rawEvent,
      userName: sanitizeStr(req.body?.userName, 120, "Guest Visitor"),
      userEmail: sanitizeStr(req.body?.userEmail, 200, "—"),
      bookTitle: sanitizeStr(req.body?.bookTitle, 120, "Book"),
      quantity: Math.max(0, Math.min(99, Math.round(Number(req.body?.quantity || 0)))),
      originalPrice: sanitizeStr(req.body?.originalPrice, 32, "₹399"),
      discountedPrice: sanitizeStr(req.body?.discountedPrice, 32, "₹199"),
      totalAmount: sanitizeStr(req.body?.totalAmount, 32, "—"),
      shippingAddress: "—",
      orderId: "",
      status: sanitizeStr(req.body?.status, 40, "RECORDED"),
      syncedToSheet: false,
      createdAtIso: new Date().toISOString(),
    };

    storeDb.activityLogs.unshift(record);
    if (storeDb.activityLogs.length > 500) {
      storeDb.activityLogs = storeDb.activityLogs.slice(0, 500);
    }
    saveStore();
    return res.json({ record });
  });

  // Pending checkout metadata cache keyed by razorpayOrderId so payments can be finalized
  // reliably even if Razorpay iframe JS handler is interrupted by UPI QR / app redirects.
  const pendingRazorpayCheckouts = new Map<
    string,
    {
      items: Array<{ bookId: string; quantity: number }>;
      buyerName: string;
      buyerEmail: string;
      buyerPhone?: string;
      shippingAddress: string;
      createdAtMs: number;
    }
  >();

  async function ensureCapturedRazorpayPayment(paymentData: any, authHeader: string): Promise<any> {
    if (paymentData?.status === "authorized" && typeof paymentData.amount === "number") {
      try {
        const captureRes = await fetch(
          `https://api.razorpay.com/v1/payments/${encodeURIComponent(String(paymentData.id))}/capture`,
          {
            method: "POST",
            headers: {
              Authorization: authHeader,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              amount: paymentData.amount,
              currency: paymentData.currency || "INR",
            }),
          }
        );
        if (captureRes.ok) {
          const captured = await captureRes.json().catch(() => null);
          if (captured && captured.status) {
            return captured;
          }
        }
      } catch (captureErr) {
        console.warn("Razorpay capture attempt failed:", captureErr);
      }
    }
    return paymentData;
  }

  function parseCompactItems(rawCompact: unknown): Array<{ bookId: string; quantity: number }> {
    const str = String(rawCompact || "").trim();
    if (!str) return [];
    const parsed: Array<{ bookId: string; quantity: number }> = [];
    for (const part of str.split(",")) {
      const [idRaw, qtyRaw] = part.split(":");
      const bookId = sanitizeStr(idRaw, 64);
      if (!bookId || !SERVER_BOOK_CATALOG[bookId]) continue;
      const qty = Math.max(1, Math.min(99, Math.round(Number(qtyRaw || 1))));
      parsed.push({ bookId, quantity: qty });
    }
    return parsed;
  }

  async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<T>((resolve) => {
          timer = setTimeout(() => resolve(fallback), timeoutMs);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function recordPaidOrderFromRazorpay(params: {
    razorpayOrderId: string;
    razorpayPaymentId: string;
    paymentStatus: PaymentStatus;
    paymentMethod?: string;
    items: Array<{ bookId: string; quantity: number }>;
    buyerName: string;
    buyerEmail: string;
    buyerPhone?: string;
    shippingAddress: string;
    createdAtIso?: string;
    sendEmails?: boolean;
  }): Promise<{
    order: StoredOrder;
    activityId?: string;
    emailSent: boolean;
    emailConfigured: boolean;
    emailReason?: string;
    adminNotified: boolean;
    createdNew: boolean;
  }> {
    const existing = storeDb.orders.find(
      (o) =>
        (params.razorpayPaymentId && o.razorpayPaymentId === params.razorpayPaymentId) ||
        (params.razorpayOrderId && o.razorpayOrderId === params.razorpayOrderId)
    );
    if (existing) {
      let updatedExisting = false;
      if (params.razorpayPaymentId && !existing.razorpayPaymentId) {
        existing.razorpayPaymentId = params.razorpayPaymentId;
        updatedExisting = true;
      }
      if (params.paymentStatus && existing.paymentStatus !== params.paymentStatus) {
        existing.paymentStatus = params.paymentStatus;
        updatedExisting = true;
      }
      if (params.paymentMethod && !existing.paymentMethod) {
        existing.paymentMethod = params.paymentMethod;
        updatedExisting = true;
      }
      if (updatedExisting) saveStore();
      return {
        order: existing,
        emailSent: Boolean(existing.lastEmailedStatus),
        emailConfigured: getEmailTransportConfig().configured,
        adminNotified: Boolean(existing.adminNotifiedAtIso),
        createdNew: false,
      };
    }

    const rawItems =
      Array.isArray(params.items) && params.items.length > 0
        ? params.items
        : [{ bookId: "dhruv-tara", quantity: 1 }];

    let totalItems = 0;
    let totalCents = 0;
    const summaryParts: string[] = [];
    const orderItems: OrderItemDetail[] = [];

    for (const item of rawItems) {
      const bookId = sanitizeStr(item?.bookId, 64);
      const catalogEntry = SERVER_BOOK_CATALOG[bookId];
      if (!catalogEntry) {
        throw new Error(`Unknown book item: ${bookId}`);
      }
      const qty = Math.max(1, Math.min(99, Math.round(Number(item?.quantity || 1))));
      const subtotalCents = catalogEntry.pricePaise * qty;
      totalItems += qty;
      totalCents += subtotalCents;
      summaryParts.push(`${catalogEntry.title} x${qty}`);
      orderItems.push({
        bookId,
        title: catalogEntry.title,
        quantity: qty,
        unitPriceCents: catalogEntry.pricePaise,
        subtotalCents,
      });
    }

    const buyerName = sanitizeStr(params.buyerName, 120, "Reader");
    const buyerEmail = sanitizeEmail(params.buyerEmail) || "reader@vsanjana.com";
    const buyerPhone = sanitizeStr(params.buyerPhone, 20);
    const rawAddr = sanitizeStr(params.shippingAddress, 500, "Address on file");
    const shippingAddress = rawAddr.length >= 5 ? rawAddr : "Address on file";

    const orderId = `ord_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const activityId = `act_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;
    const createdAtIso = params.createdAtIso || new Date().toISOString();
    const bookSummary = sanitizeStr(summaryParts.join(", "), 300, "Book Order");
    const totalFormatted = formatRupees(totalCents);

    const newOrder: StoredOrder = {
      orderId,
      userId: `reader_${crypto
        .createHash("sha256")
        .update(buyerEmail.toLowerCase())
        .digest("hex")
        .slice(0, 12)}`,
      buyerName,
      buyerEmail,
      buyerPhone: buyerPhone || undefined,
      shippingAddress,
      bookSummary,
      items: orderItems,
      totalItems,
      totalCents,
      status: "confirmed",
      paymentProvider: "razorpay",
      razorpayOrderId: params.razorpayOrderId || undefined,
      razorpayPaymentId: params.razorpayPaymentId || undefined,
      paymentStatus: params.paymentStatus,
      paymentMethod: params.paymentMethod || undefined,
      fulfillmentStatus: "CONFIRMED",
      statusHistory: [
        {
          status: "CONFIRMED",
          emailed: false,
          updatedAtIso: createdAtIso,
        },
      ],
      createdAtIso,
    };

    const newActivity: StoredActivityRecord = {
      activityId,
      userId: newOrder.userId,
      eventType: "ORDER_PLACED",
      userName: buyerName,
      userEmail: buyerEmail,
      bookTitle: sanitizeStr(bookSummary, 120, "Book Order"),
      quantity: Math.min(99, totalItems),
      originalPrice: "₹399",
      discountedPrice: "₹199",
      totalAmount: totalFormatted,
      shippingAddress,
      orderId,
      status: formatPaymentActivityStatus(
        params.paymentStatus,
        params.razorpayPaymentId,
        params.paymentMethod
      ),
      syncedToSheet: false,
      createdAtIso,
    };

    storeDb.orders.unshift(newOrder);
    storeDb.activityLogs.unshift(newActivity);
    saveStore();
    if (params.razorpayOrderId) {
      pendingRazorpayCheckouts.delete(params.razorpayOrderId);
    }

    let emailSent = false;
    let emailConfigured = getEmailTransportConfig().configured;
    let emailReason: string | undefined;
    let adminNotified = false;

    if (params.sendEmails !== false && buyerEmail !== "reader@vsanjana.com") {
      const customerMailPromise = sendOrderEmailViaServer({
        orderId,
        buyerName,
        buyerEmail,
        shippingAddress,
        bookSummary,
        totalAmount: totalFormatted,
        razorpayPaymentId: params.razorpayPaymentId,
        paymentStatus: params.paymentStatus,
        orderStatus: "CONFIRMED",
        isStatusUpdate: false,
      })
        .then((emailResult) => {
          if (emailResult.sent) {
            newOrder.lastEmailedStatus = "CONFIRMED";
            newOrder.lastEmailedAtIso = new Date().toISOString();
            if (newOrder.statusHistory && newOrder.statusHistory[0]) {
              newOrder.statusHistory[0].emailed = true;
            }
            saveStore();
          }
          return emailResult;
        })
        .catch((emailErr: any) => {
          console.error("Automatic confirmation email failed:", emailErr);
          return {
            sent: false,
            configured: getEmailTransportConfig().configured,
            reason: emailErr?.message || "Email dispatch failed.",
          };
        });

      const adminMailPromise = sendAdminOrderAlertViaServer(newOrder)
        .then((adminResult) => {
          if (adminResult.sent) {
            newOrder.adminNotifiedEmail = adminResult.recipient;
            newOrder.adminNotifiedAtIso = new Date().toISOString();
            saveStore();
          }
          return adminResult;
        })
        .catch((adminMailErr) => {
          console.error("Automatic owner order notification email failed:", adminMailErr);
          return { sent: false };
        });

      const [custRes, admRes] = await withTimeout(
        Promise.all([customerMailPromise, adminMailPromise]),
        4000,
        [
          {
            sent: false,
            configured: emailConfigured,
            reason: "Order confirmation email is dispatching in the background.",
          },
          { sent: false },
        ]
      );

      emailSent = Boolean(custRes?.sent);
      emailConfigured = Boolean(custRes?.configured ?? emailConfigured);
      emailReason = custRes?.reason;
      adminNotified = Boolean(admRes?.sent);
    }

    if (storeDb.sheetWebhookUrl) {
      void pushOrdersToSheetWebhook([newOrder]);
    }

    return {
      order: newOrder,
      activityId,
      emailSent,
      emailConfigured,
      emailReason,
      adminNotified,
      createdNew: true,
    };
  }

  app.post("/api/orders", async (req, res) => {
    try {
      const { keySecret } = getRazorpayCredentials();
      const razorpayOrderId = sanitizeStr(req.body?.razorpayOrderId, 128);
      const razorpayPaymentId = sanitizeStr(req.body?.razorpayPaymentId, 128);
      const razorpaySignature = sanitizeStr(req.body?.razorpaySignature, 256);

      if (!keySecret || !razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
        return res.status(400).json({
          error: "Verified Razorpay payment details are required to record an order.",
        });
      }

      const expectedSignature = crypto
        .createHmac("sha256", keySecret)
        .update(`${razorpayOrderId}|${razorpayPaymentId}`)
        .digest("hex");

      if (!safeEqual(expectedSignature, razorpaySignature)) {
        return res.status(401).json({ error: "Invalid Razorpay payment signature." });
      }

      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      if (rawItems.length === 0) {
        return res.status(400).json({ error: "Order items are required." });
      }

      const buyerName = sanitizeStr(req.body?.buyerName, 120, "Reader");
      const buyerEmail = sanitizeEmail(req.body?.buyerEmail);
      const buyerPhone = sanitizeStr(req.body?.buyerPhone, 20);
      const shippingAddress = sanitizeStr(req.body?.shippingAddress, 500);

      if (!buyerEmail || shippingAddress.length < 5) {
        return res.status(400).json({
          error: "Valid buyer email and complete shipping address are required.",
        });
      }

      const paymentStatus = normalizeRazorpayPaymentStatus(req.body?.paymentStatus);
      const paymentMethod = req.body?.paymentMethod
        ? sanitizeStr(req.body.paymentMethod, 32)
        : undefined;

      const recorded = await recordPaidOrderFromRazorpay({
        razorpayOrderId,
        razorpayPaymentId,
        paymentStatus,
        paymentMethod,
        items: rawItems,
        buyerName,
        buyerEmail,
        buyerPhone: buyerPhone || undefined,
        shippingAddress,
      });

      return res.json({
        order: recorded.order,
        activityId: recorded.activityId,
        emailSent: recorded.emailSent,
        emailConfigured: recorded.emailConfigured,
        emailReason: recorded.emailReason,
        adminNotified: recorded.adminNotified,
      });
    } catch (err: any) {
      console.error("Create order error:", err);
      const statusCode =
        typeof err?.message === "string" && err.message.startsWith("Unknown book item:")
          ? 400
          : 500;
      return res.status(statusCode).json({ error: err?.message || "Failed to record order." });
    }
  });

  // --- Admin Store, Owner Alert Settings, Order Status, Quick Mailer, Bulk Mail & Sheet Webhook Endpoints ---
  app.get("/api/admin/store", (req, res) => {
    const adminToken = extractBearerToken(req);
    if (!isValidAdminToken(adminToken)) {
      return res.status(401).json({ error: "Valid Admin session token is required." });
    }
    const emailCfg = getEmailTransportConfig();
    const adminNotifyInfo = getAdminNotifyEmailInfo();
    const rzpCfg = getRazorpayCredentials();

    return res.json({
      orders: storeDb.orders,
      activityLogs: storeDb.activityLogs,
      sheetWebhookUrl: storeDb.sheetWebhookUrl,
      emailConfig: {
        configured: emailCfg.configured,
        provider: emailCfg.provider,
        from: emailCfg.from,
        adminNotifyEmail: adminNotifyInfo.email,
        adminNotifyEmailSource: adminNotifyInfo.source,
      },
      razorpayConfig: {
        configured: rzpCfg.configured,
        mode: rzpCfg.mode,
        keyPrefix: rzpCfg.keyPrefix,
      },
    });
  });

  // Admin: Clear all test/old orders and activity logs from server store (preserves short stories & settings)
  app.post("/api/admin/clear-test-data", (req, res) => {
    const adminToken = extractBearerToken(req);
    if (!isValidAdminToken(adminToken)) {
      return res.status(401).json({ error: "Valid Admin session token is required." });
    }
    const clearedOrders = storeDb.orders.length;
    const clearedLogs = storeDb.activityLogs.length;
    storeDb.orders = [];
    storeDb.activityLogs = [];
    storeDb.lastClearedAtEpoch = Math.floor(Date.now() / 1000);
    recentWebhookPaymentUpdates.clear();
    pendingRazorpayCheckouts.clear();
    saveStore();
    return res.json({
      cleared: true,
      clearedOrders,
      clearedLogs,
    });
  });

  app.delete("/api/admin/orders/:orderId", (req, res) => {
    const adminToken = extractBearerToken(req);
    if (!isValidAdminToken(adminToken)) {
      return res.status(401).json({ error: "Valid Admin session token is required." });
    }
    const orderId = sanitizeStr(req.params.orderId, 128);
    if (!orderId) {
      return res.status(400).json({ error: "Order ID is required." });
    }
    const before = storeDb.orders.length;
    storeDb.orders = storeDb.orders.filter((o) => o.orderId !== orderId);
    storeDb.activityLogs = storeDb.activityLogs.filter((r) => r.orderId !== orderId);
    if (storeDb.orders.length !== before) {
      saveStore();
    }
    return res.json({ deleted: true, orderId });
  });

  // Admin: Save or clear the store owner email that automatically receives full paid order details
  app.put("/api/admin/notify-email", (req, res) => {
    const adminToken = extractBearerToken(req);
    if (!isValidAdminToken(adminToken)) {
      return res.status(401).json({ error: "Valid Admin session token is required." });
    }

    const raw = String(req.body?.adminNotifyEmail ?? "").trim();
    if (!raw) {
      storeDb.adminNotifyEmail = "";
      saveStore();
      const effective = getAdminNotifyEmailInfo();
      return res.json({
        adminNotifyEmail: effective.email,
        adminNotifyEmailSource: effective.source,
      });
    }

    const clean = sanitizeEmail(raw);
    if (!clean) {
      return res.status(400).json({ error: "Please enter a valid owner email address." });
    }

    storeDb.adminNotifyEmail = clean;
    saveStore();
    return res.json({
      adminNotifyEmail: clean,
      adminNotifyEmailSource: "portal",
    });
  });

  // Admin: Send a test paid-order notification email to the owner's email address
  app.post("/api/admin/notify-email/test", async (req, res) => {
    try {
      const adminToken = extractBearerToken(req);
      if (!isValidAdminToken(adminToken)) {
        return res.status(401).json({ error: "Valid Admin session token is required." });
      }

      const overrideRecipient = sanitizeEmail(req.body?.email);
      const sampleOrder: StoredOrder = {
        orderId: `ord_test_${Date.now().toString().slice(-6)}`,
        userId: "sample_reader",
        buyerName: "Aarav Sharma (Sample Customer)",
        buyerEmail: "reader.sample@example.com",
        buyerPhone: "+919876543210",
        shippingAddress: "42, Jubilee Hills, Road No. 12, Hyderabad, Telangana 500033, India",
        bookSummary: "DHRUV TARA x2",
        items: [
          {
            bookId: "dhruv-tara",
            title: "DHRUV TARA",
            quantity: 2,
            unitPriceCents: 19900,
            subtotalCents: 39800,
          },
        ],
        totalItems: 2,
        totalCents: 39800,
        status: "confirmed",
        paymentProvider: "razorpay",
        razorpayOrderId: "order_SampleTest123",
        razorpayPaymentId: "pay_SampleTest456",
        paymentStatus: "captured",
        paymentMethod: "upi",
        fulfillmentStatus: "CONFIRMED",
        createdAtIso: new Date().toISOString(),
      };

      const result = await sendAdminOrderAlertViaServer(sampleOrder, {
        overrideRecipient: overrideRecipient || undefined,
        isTest: true,
      });

      return res.json(result);
    } catch (err: any) {
      console.error("Test admin alert email error:", err);
      return res.status(500).json({
        sent: false,
        configured: getEmailTransportConfig().configured,
        error: err?.message || "Failed to send test order notification email.",
      });
    }
  });

  // Admin: Resend full itemized details of any existing order to the store owner's email
  app.post("/api/admin/orders/:orderId/mail-admin", async (req, res) => {
    try {
      const adminToken = extractBearerToken(req);
      if (!isValidAdminToken(adminToken)) {
        return res.status(401).json({ error: "Valid Admin session token is required." });
      }

      const orderId = sanitizeStr(req.params.orderId, 128);
      const order = findOrHydrateOrder(orderId, req.body?.orderSnapshot);
      if (!order) {
        return res.status(404).json({ error: "Order not found." });
      }

      const result = await sendAdminOrderAlertViaServer(order);
      if (result.sent) {
        order.adminNotifiedEmail = result.recipient;
        order.adminNotifiedAtIso = new Date().toISOString();
        saveStore();
      }

      return res.json({
        order,
        ...result,
      });
    } catch (err: any) {
      console.error("Admin resend order alert error:", err);
      return res.status(500).json({
        sent: false,
        configured: getEmailTransportConfig().configured,
        error: err?.message || "Failed to email order details to owner.",
      });
    }
  });

  // Admin: Direct Order Status Mailer (creates/updates an order record if requested and mails the customer)
  app.post("/api/admin/orders/direct-mail-status", async (req, res) => {
    try {
      const adminToken = extractBearerToken(req);
      if (!isValidAdminToken(adminToken)) {
        return res.status(401).json({ error: "Valid Admin session token is required." });
      }

      const buyerEmail = sanitizeEmail(req.body?.buyerEmail);
      const buyerName = sanitizeStr(req.body?.buyerName, 120, "Reader");
      const bookSummary = sanitizeStr(req.body?.bookSummary, 250, "DHRUV TARA x1");
      const shippingAddress = sanitizeStr(req.body?.shippingAddress, 500, "—");
      const orderStatus = sanitizeStr(req.body?.orderStatus, 40, "CONFIRMED").toUpperCase();
      const statusNote = sanitizeStr(req.body?.statusNote, 300);
      const totalRupees = Number(req.body?.totalRupees ?? 199);
      const safeTotalCents = Number.isFinite(totalRupees)
        ? Math.max(0, Math.min(10_000_000, Math.round(totalRupees * 100)))
        : 19900;
      const saveToOrders = req.body?.saveToOrders !== false;

      if (!buyerEmail) {
        return res.status(400).json({ error: "Please enter a valid customer email address." });
      }

      const requestedOrderId = sanitizeStr(req.body?.orderId, 128);
      const orderId =
        requestedOrderId || `ord_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`;

      let order = storeDb.orders.find((o) => o.orderId === orderId);
      const isStatusUpdate = Boolean(order?.lastEmailedStatus) || orderStatus !== "CONFIRMED";

      if (saveToOrders) {
        const nowIso = new Date().toISOString();
        if (!order) {
          order = {
            orderId,
            userId: `reader_${crypto
              .createHash("sha256")
              .update(buyerEmail.toLowerCase())
              .digest("hex")
              .slice(0, 12)}`,
            buyerName,
            buyerEmail,
            shippingAddress,
            bookSummary,
            totalItems: 1,
            totalCents: safeTotalCents,
            status: "confirmed",
            paymentStatus: "paid",
            fulfillmentStatus: orderStatus,
            statusNote: statusNote || undefined,
            statusHistory: [],
            createdAtIso: nowIso,
          };
          storeDb.orders.unshift(order);

          storeDb.activityLogs.unshift({
            activityId: `act_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`,
            userId: order.userId,
            eventType: "ORDER_PLACED",
            userName: buyerName,
            userEmail: buyerEmail,
            bookTitle: sanitizeStr(bookSummary, 120, "Book Order"),
            quantity: 1,
            originalPrice: "₹399",
            discountedPrice: "₹199",
            totalAmount: formatRupees(safeTotalCents),
            shippingAddress,
            orderId,
            status: orderStatus,
            syncedToSheet: false,
            createdAtIso: nowIso,
          });
        } else {
          order.buyerName = buyerName;
          order.buyerEmail = buyerEmail;
          order.bookSummary = bookSummary;
          if (shippingAddress && shippingAddress !== "—") {
            order.shippingAddress = shippingAddress;
          }
          order.fulfillmentStatus = orderStatus;
          order.statusNote = statusNote;
          const matchingActivity = storeDb.activityLogs.find(
            (r) => r.eventType === "ORDER_PLACED" && r.orderId === order!.orderId
          );
          if (matchingActivity) {
            matchingActivity.status = orderStatus;
            matchingActivity.syncedToSheet = false;
          }
        }
      }

      const emailResult = await sendOrderEmailViaServer({
        orderId,
        buyerName,
        buyerEmail,
        shippingAddress,
        bookSummary,
        totalAmount: formatRupees(order ? order.totalCents : safeTotalCents),
        razorpayPaymentId: order?.razorpayPaymentId,
        paymentStatus: order?.paymentStatus || "paid",
        orderStatus,
        statusNote: statusNote || undefined,
        isStatusUpdate,
      });

      if (order) {
        if (emailResult.sent) {
          order.lastEmailedStatus = orderStatus;
          order.lastEmailedAtIso = new Date().toISOString();
        }
        appendOrderHistory(order, orderStatus, statusNote || undefined, emailResult.sent);
        saveStore();
        if (storeDb.sheetWebhookUrl) {
          void pushOrdersToSheetWebhook([order]);
        }
      }

      return res.json({
        order: order || {
          orderId,
          userId: "direct",
          buyerName,
          buyerEmail,
          shippingAddress,
          bookSummary,
          totalItems: 1,
          totalCents: safeTotalCents,
          status: "confirmed",
          fulfillmentStatus: orderStatus,
          statusNote,
          createdAtIso: new Date().toISOString(),
        },
        ...emailResult,
      });
    } catch (err: any) {
      console.error("Admin direct-mail-status error:", err);
      return res.status(500).json({
        sent: false,
        configured: getEmailTransportConfig().configured,
        error: err?.message || "Failed to send order status email.",
      });
    }
  });

  // Admin: Bulk send pending order status emails when server SMTP/Resend is configured
  app.post("/api/admin/orders/mail-all-pending", async (req, res) => {
    try {
      const adminToken = extractBearerToken(req);
      if (!isValidAdminToken(adminToken)) {
        return res.status(401).json({ error: "Valid Admin session token is required." });
      }

      const cfg = getEmailTransportConfig();
      if (!cfg.configured) {
        return res.status(400).json({
          configured: false,
          error:
            "Bulk auto-email requires SMTP_USER & SMTP_PASS (Gmail App Password) or RESEND_API_KEY in Settings → Secrets. You can still send individual order emails using Open in Gmail.",
        });
      }

      const pendingOrders = storeDb.orders.filter((o) => {
        const cur = (o.fulfillmentStatus || "CONFIRMED").trim().toUpperCase();
        const emailed = (o.lastEmailedStatus || "").trim().toUpperCase();
        return Boolean(sanitizeEmail(o.buyerEmail)) && (!emailed || emailed !== cur);
      });

      let sentCount = 0;
      const failures: string[] = [];

      for (const order of pendingOrders) {
        const curStatus = (order.fulfillmentStatus || "CONFIRMED").trim().toUpperCase();
        const isUpdate = Boolean(order.lastEmailedStatus) || curStatus !== "CONFIRMED";
        try {
          const result = await sendOrderEmailViaServer({
            orderId: order.orderId,
            buyerName: order.buyerName,
            buyerEmail: order.buyerEmail,
            shippingAddress: order.shippingAddress,
            bookSummary: order.bookSummary,
            totalAmount: formatRupees(order.totalCents),
            razorpayPaymentId: order.razorpayPaymentId,
            paymentStatus: order.paymentStatus,
            orderStatus: curStatus,
            statusNote: order.statusNote,
            isStatusUpdate: isUpdate,
          });
          if (result.sent) {
            order.lastEmailedStatus = curStatus;
            order.lastEmailedAtIso = new Date().toISOString();
            appendOrderHistory(order, curStatus, order.statusNote, true);
            sentCount += 1;
          }
        } catch (err: any) {
          failures.push(`${order.buyerEmail} (${order.orderId}): ${err?.message || "Failed"}`);
        }
      }

      saveStore();
      return res.json({
        sentCount,
        totalPending: pendingOrders.length,
        failures,
        orders: storeDb.orders,
      });
    } catch (err: any) {
      console.error("Bulk mail pending error:", err);
      return res.status(500).json({ error: err?.message || "Bulk email send failed." });
    }
  });

  app.patch("/api/admin/orders/:orderId/status", async (req, res) => {
    const adminToken = extractBearerToken(req);
    if (!isValidAdminToken(adminToken)) {
      return res.status(401).json({ error: "Valid Admin session token is required." });
    }

    const orderId = sanitizeStr(req.params.orderId, 128);
    const order = findOrHydrateOrder(orderId, req.body?.orderSnapshot);
    if (!order) {
      return res.status(404).json({ error: "Order not found." });
    }

    const newStatus = sanitizeStr(
      req.body?.fulfillmentStatus,
      40,
      order.fulfillmentStatus || "CONFIRMED"
    ).toUpperCase();
    order.fulfillmentStatus = newStatus;
    if (req.body?.statusNote !== undefined) {
      order.statusNote = sanitizeStr(req.body.statusNote, 300);
    }
    appendOrderHistory(order, newStatus, order.statusNote, false);

    const matchingActivity = storeDb.activityLogs.find(
      (r) => r.eventType === "ORDER_PLACED" && r.orderId === order.orderId
    );
    if (matchingActivity) {
      matchingActivity.status = newStatus;
      matchingActivity.syncedToSheet = false;
    }

    saveStore();

    if (storeDb.sheetWebhookUrl) {
      void pushOrdersToSheetWebhook([order]);
    }

    return res.json({ order });
  });

  app.post("/api/admin/orders/:orderId/mail-status", async (req, res) => {
    try {
      const adminToken = extractBearerToken(req);
      if (!isValidAdminToken(adminToken)) {
        return res.status(401).json({ error: "Valid Admin session token is required." });
      }

      const orderId = sanitizeStr(req.params.orderId, 128);
      const order = findOrHydrateOrder(orderId, req.body?.orderSnapshot);
      if (!order) {
        return res.status(404).json({ error: "Order not found." });
      }

      const cleanStatus = sanitizeStr(
        req.body?.orderStatus,
        40,
        order.fulfillmentStatus || "CONFIRMED"
      ).toUpperCase();
      const cleanNote =
        req.body?.statusNote !== undefined
          ? sanitizeStr(req.body.statusNote, 300)
          : order.statusNote || "";

      const isStatusUpdate =
        Boolean(order.lastEmailedStatus) || cleanStatus !== "CONFIRMED";

      order.fulfillmentStatus = cleanStatus;
      order.statusNote = cleanNote;

      const matchingActivity = storeDb.activityLogs.find(
        (r) => r.eventType === "ORDER_PLACED" && r.orderId === order.orderId
      );
      if (matchingActivity) {
        matchingActivity.status = cleanStatus;
        matchingActivity.syncedToSheet = false;
      }

      const emailResult = await sendOrderEmailViaServer({
        orderId: order.orderId,
        buyerName: order.buyerName,
        buyerEmail: order.buyerEmail,
        shippingAddress: order.shippingAddress,
        bookSummary: order.bookSummary,
        totalAmount: formatRupees(order.totalCents),
        razorpayPaymentId: order.razorpayPaymentId,
        paymentStatus: order.paymentStatus,
        orderStatus: cleanStatus,
        statusNote: cleanNote || undefined,
        isStatusUpdate,
      });

      if (emailResult.sent) {
        order.lastEmailedStatus = cleanStatus;
        order.lastEmailedAtIso = new Date().toISOString();
      }
      appendOrderHistory(order, cleanStatus, cleanNote || undefined, emailResult.sent);
      saveStore();

      if (storeDb.sheetWebhookUrl) {
        void pushOrdersToSheetWebhook([order]);
      }

      return res.json({
        order,
        ...emailResult,
      });
    } catch (err: any) {
      console.error("Admin mail-status error:", err);
      return res.status(500).json({
        sent: false,
        configured: getEmailTransportConfig().configured,
        error: err?.message || "Failed to send order status email.",
      });
    }
  });

  app.post("/api/admin/orders/:orderId/mark-emailed", (req, res) => {
    const adminToken = extractBearerToken(req);
    if (!isValidAdminToken(adminToken)) {
      return res.status(401).json({ error: "Valid Admin session token is required." });
    }

    const orderId = sanitizeStr(req.params.orderId, 128);
    const order = findOrHydrateOrder(orderId, req.body?.orderSnapshot);
    if (!order) {
      return res.status(404).json({ error: "Order not found." });
    }

    const emailedStatus = sanitizeStr(
      req.body?.emailedStatus,
      60,
      order.fulfillmentStatus || "CONFIRMED"
    ).toUpperCase();
    order.lastEmailedStatus = emailedStatus;
    order.lastEmailedAtIso = new Date().toISOString();
    if (order.statusHistory && order.statusHistory[0]) {
      order.statusHistory[0].emailed = true;
    } else {
      appendOrderHistory(order, emailedStatus, order.statusNote, true);
    }
    saveStore();
    return res.json({ order });
  });

  app.put("/api/admin/sheet-webhook", (req, res) => {
    const adminToken = extractBearerToken(req);
    if (!isValidAdminToken(adminToken)) {
      return res.status(401).json({ error: "Valid Admin session token is required." });
    }
    const rawUrl = String(req.body?.sheetWebhookUrl || "").trim();
    if (rawUrl && !isAllowedGoogleAppsScriptUrl(rawUrl)) {
      return res.status(400).json({
        error:
          "Please enter a valid Google Apps Script Web App URL starting with https://script.google.com/.",
      });
    }
    storeDb.sheetWebhookUrl = rawUrl;
    saveStore();
    return res.json({ sheetWebhookUrl: storeDb.sheetWebhookUrl });
  });

  app.post("/api/admin/sheet-webhook/sync", async (req, res) => {
    const adminToken = extractBearerToken(req);
    if (!isValidAdminToken(adminToken)) {
      return res.status(401).json({ error: "Valid Admin session token is required." });
    }
    if (!storeDb.sheetWebhookUrl) {
      return res.status(400).json({ error: "No Google Sheet webhook URL configured." });
    }
    const result = await pushOrdersToSheetWebhook(storeDb.orders);
    if (result.error) {
      return res.status(502).json({ error: result.error });
    }
    return res.json({ pushed: result.pushed });
  });

  // --- Razorpay Payment Gateway Endpoints ---
  app.get("/api/payments/razorpay/mode", (_req, res) => {
    const rzpCfg = getRazorpayCredentials();
    return res.json({
      configured: rzpCfg.configured,
      mode: rzpCfg.mode,
      keyPrefix: rzpCfg.keyPrefix,
    });
  });

  app.post("/api/payments/razorpay/create-order", async (req, res) => {
    try {
      const { keyId, keySecret } = getRazorpayCredentials();

      if (!keyId || !keySecret) {
        return res.status(500).json({
          error:
            "Razorpay credentials are not configured on the server. Set RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET.",
        });
      }

      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      if (rawItems.length === 0) {
        return res.status(400).json({ error: "No book items provided for payment." });
      }

      let amountPaise = 0;
      const summaryParts: string[] = [];

      for (const item of rawItems) {
        const bookId = String(item?.bookId || "").trim();
        const catalogEntry = SERVER_BOOK_CATALOG[bookId];
        if (!catalogEntry) {
          return res.status(400).json({ error: `Unknown book item: ${bookId}` });
        }
        const qty = Math.max(1, Math.min(99, Math.round(Number(item?.quantity || 1))));
        amountPaise += catalogEntry.pricePaise * qty;
        summaryParts.push(`${catalogEntry.title} x${qty}`);
      }

      if (amountPaise < 100) {
        return res.status(400).json({ error: "Order amount must be at least ₹1." });
      }

      const receipt = `rcpt_${Date.now()}_${crypto.randomBytes(3).toString("hex")}`.slice(0, 40);
      const authHeader = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`;

      const buyerEmailClean = sanitizeEmail(req.body?.buyerEmail);
      const buyerNameClean = sanitizeStr(req.body?.buyerName, 120);
      const buyerPhoneClean = sanitizeStr(req.body?.buyerPhone, 20);
      const shippingAddressClean = sanitizeStr(req.body?.shippingAddress, 250);
      const normalizedItems = rawItems
        .map((item: any) => ({
          bookId: sanitizeStr(item?.bookId, 64),
          quantity: Math.max(1, Math.min(99, Math.round(Number(item?.quantity || 1)))),
        }))
        .filter((item: { bookId: string; quantity: number }) => Boolean(SERVER_BOOK_CATALOG[item.bookId]));
      const itemsCompact = normalizedItems
        .map((i: { bookId: string; quantity: number }) => `${i.bookId}:${i.quantity}`)
        .join(",")
        .slice(0, 200);

      const rzpResponse = await fetch("https://api.razorpay.com/v1/orders", {
        method: "POST",
        headers: {
          Authorization: authHeader,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          amount: amountPaise,
          currency: "INR",
          receipt,
          payment_capture: 1,
          notes: {
            buyerEmail: buyerEmailClean || String(req.body?.buyerEmail || "").slice(0, 200),
            buyerName: buyerNameClean,
            buyerPhone: buyerPhoneClean,
            shippingAddress: shippingAddressClean,
            bookSummary: summaryParts.join(", ").slice(0, 250),
            itemsCompact,
          },
        }),
      });

      const rzpData = await rzpResponse.json().catch(() => ({}));
      if (!rzpResponse.ok || !rzpData.id) {
        const message =
          rzpData?.error?.description ||
          rzpData?.error?.reason ||
          "Failed to create Razorpay order.";
        return res.status(rzpResponse.status || 502).json({ error: message });
      }

      if (pendingRazorpayCheckouts.size >= 500) {
        const oldestKey = pendingRazorpayCheckouts.keys().next().value;
        if (oldestKey) pendingRazorpayCheckouts.delete(oldestKey);
      }
      pendingRazorpayCheckouts.set(String(rzpData.id), {
        items: normalizedItems,
        buyerName: buyerNameClean || "Reader",
        buyerEmail: buyerEmailClean || "",
        buyerPhone: buyerPhoneClean || undefined,
        shippingAddress: shippingAddressClean || "",
        createdAtMs: Date.now(),
      });

      return res.json({
        keyId,
        razorpayOrderId: rzpData.id,
        amount: rzpData.amount,
        currency: rzpData.currency || "INR",
      });
    } catch (err: any) {
      console.error("Razorpay create-order error:", err);
      return res
        .status(500)
        .json({ error: err?.message || "Internal server error creating Razorpay order." });
    }
  });

  app.post("/api/payments/razorpay/verify", async (req, res) => {
    try {
      const { keyId, keySecret } = getRazorpayCredentials();

      if (!keyId || !keySecret) {
        return res.status(500).json({
          error: "Razorpay credentials are not configured on the server.",
        });
      }

      const razorpayOrderId = String(req.body?.razorpay_order_id || "").trim();
      const razorpayPaymentId = String(req.body?.razorpay_payment_id || "").trim();
      const razorpaySignature = String(req.body?.razorpay_signature || "").trim();

      if (!razorpayOrderId || !razorpayPaymentId || !razorpaySignature) {
        return res.status(400).json({ error: "Incomplete Razorpay payment verification payload." });
      }

      const expectedSignature = crypto
        .createHmac("sha256", keySecret)
        .update(`${razorpayOrderId}|${razorpayPaymentId}`)
        .digest("hex");

      if (!safeEqual(expectedSignature, razorpaySignature)) {
        return res.status(400).json({ error: "Invalid Razorpay payment signature." });
      }

      let paymentStatus: PaymentStatus = "paid";
      let paymentMethod: string | undefined;

      const authHeader = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`;
      const paymentRes = await fetch(
        `https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}`,
        {
          headers: { Authorization: authHeader },
        }
      );

      if (paymentRes.ok) {
        let paymentData = await paymentRes.json();
        if (paymentData.order_id && paymentData.order_id !== razorpayOrderId) {
          return res.status(400).json({ error: "Razorpay payment order ID mismatch." });
        }
        if (paymentData.status === "failed") {
          return res.status(400).json({ error: "Payment failed at Razorpay gateway." });
        }

        // Guarantee capture: if Razorpay left the payment in "authorized" state, explicitly capture it now
        // so funds settle directly into Sanjana's linked Razorpay bank account instead of auto-refunding.
        if (paymentData.status === "authorized" && typeof paymentData.amount === "number") {
          try {
            const captureRes = await fetch(
              `https://api.razorpay.com/v1/payments/${encodeURIComponent(razorpayPaymentId)}/capture`,
              {
                method: "POST",
                headers: {
                  Authorization: authHeader,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({
                  amount: paymentData.amount,
                  currency: paymentData.currency || "INR",
                }),
              }
            );
            if (captureRes.ok) {
              const capturedData = await captureRes.json().catch(() => null);
              if (capturedData && capturedData.status) {
                paymentData = capturedData;
              }
            } else {
              const errBody = await captureRes.text().catch(() => "");
              console.warn("Razorpay explicit capture returned non-OK:", captureRes.status, errBody.slice(0, 200));
            }
          } catch (captureErr) {
            console.warn("Razorpay explicit capture error:", captureErr);
          }
        }

        paymentStatus = normalizeRazorpayPaymentStatus(
          paymentData.status,
          paymentData.amount,
          paymentData.amount_refunded
        );
        paymentMethod = paymentData.method ? String(paymentData.method) : undefined;
        recordWebhookPaymentUpdate(razorpayPaymentId, paymentStatus, paymentMethod, razorpayOrderId);
      }

      return res.json({
        verified: true,
        razorpayOrderId,
        razorpayPaymentId,
        paymentStatus,
        paymentMethod,
      });
    } catch (err: any) {
      console.error("Razorpay verify error:", err);
      return res
        .status(500)
        .json({ error: err?.message || "Internal server error verifying Razorpay payment." });
    }
  });

  // Razorpay Webhook receiver for real-time asynchronous payment updates
  app.post("/api/payments/razorpay/webhook", (req: express.Request & { rawBody?: Buffer }, res) => {
    try {
      const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET || "";
      if (webhookSecret) {
        const signature = String(req.headers["x-razorpay-signature"] || "").trim();
        const rawPayload = req.rawBody || Buffer.from(JSON.stringify(req.body || {}), "utf8");
        const expectedSignature = crypto
          .createHmac("sha256", webhookSecret)
          .update(rawPayload)
          .digest("hex");

        if (!signature || !safeEqual(expectedSignature, signature)) {
          return res.status(400).json({ error: "Invalid Razorpay webhook signature." });
        }
      }

      const event = String(req.body?.event || "").trim();
      const paymentEntity = req.body?.payload?.payment?.entity;
      const refundEntity = req.body?.payload?.refund?.entity;

      let updatedPaymentId = "";
      let updatedStatus: PaymentStatus | null = null;
      let updatedMethod: string | undefined;

      if (event.startsWith("refund.") && refundEntity?.payment_id) {
        updatedPaymentId = String(refundEntity.payment_id);
        updatedStatus = "refunded";
        updatedMethod = paymentEntity?.method ? String(paymentEntity.method) : undefined;
        recordWebhookPaymentUpdate(
          updatedPaymentId,
          updatedStatus,
          updatedMethod,
          paymentEntity?.order_id ? String(paymentEntity.order_id) : undefined
        );
      } else if (paymentEntity?.id) {
        updatedPaymentId = String(paymentEntity.id);
        updatedStatus = normalizeRazorpayPaymentStatus(
          paymentEntity.status ||
            (event === "payment.captured" || event === "order.paid"
              ? "captured"
              : event === "payment.authorized"
              ? "authorized"
              : event === "payment.failed"
              ? "failed"
              : "paid"),
          paymentEntity.amount,
          paymentEntity.amount_refunded
        );
        updatedMethod = paymentEntity.method ? String(paymentEntity.method) : undefined;
        recordWebhookPaymentUpdate(
          updatedPaymentId,
          updatedStatus,
          updatedMethod,
          paymentEntity.order_id ? String(paymentEntity.order_id) : undefined
        );
      }

      if (updatedPaymentId && updatedStatus) {
        const matchedOrder = storeDb.orders.find(
          (o) => o.razorpayPaymentId === updatedPaymentId
        );
        if (matchedOrder) {
          matchedOrder.paymentStatus = updatedStatus;
          const matchingActivity = storeDb.activityLogs.find(
            (r) => r.eventType === "ORDER_PLACED" && r.orderId === matchedOrder.orderId
          );
          if (
            matchingActivity &&
            (isGenericPaymentActivityStatus(matchingActivity.status) ||
              updatedStatus === "refunded" ||
              updatedStatus === "failed")
          ) {
            matchingActivity.status = formatPaymentActivityStatus(
              updatedStatus,
              updatedPaymentId,
              updatedMethod
            );
            matchingActivity.syncedToSheet = false;
          }
          saveStore();
          if (storeDb.sheetWebhookUrl) {
            void pushOrdersToSheetWebhook([matchedOrder]);
          }
        }
      }

      return res.json({ received: true });
    } catch (err: any) {
      console.error("Razorpay webhook error:", err);
      return res.status(500).json({ error: err?.message || "Webhook processing failed." });
    }
  });

  // Direct server-side Razorpay Order verification & finalization fallback.
  // Used when UPI QR / mobile redirects or modal dismissal prevent Razorpay JS handler from firing.
  app.post("/api/payments/razorpay/finalize-by-order", async (req, res) => {
    try {
      const razorpayOrderId = sanitizeStr(req.body?.razorpayOrderId, 128);
      if (!razorpayOrderId) {
        return res.status(400).json({ error: "razorpayOrderId is required." });
      }

      // Fast path: already recorded in storeDb
      const existing = storeDb.orders.find((o) => o.razorpayOrderId === razorpayOrderId);
      if (existing) {
        return res.json({
          paid: true,
          order: existing,
          razorpayOrderId,
          razorpayPaymentId: existing.razorpayPaymentId || "",
          paymentStatus: existing.paymentStatus || "captured",
          paymentMethod: existing.paymentMethod,
          emailSent: Boolean(existing.lastEmailedStatus),
          emailConfigured: getEmailTransportConfig().configured,
          adminNotified: Boolean(existing.adminNotifiedAtIso),
        });
      }

      const { keyId, keySecret } = getRazorpayCredentials();
      if (!keyId || !keySecret) {
        return res.status(500).json({ error: "Razorpay credentials are not configured." });
      }

      const authHeader = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`;
      const paymentsRes = await fetch(
        `https://api.razorpay.com/v1/orders/${encodeURIComponent(razorpayOrderId)}/payments`,
        { headers: { Authorization: authHeader } }
      );
      const paymentsJson = await paymentsRes.json().catch(() => ({}));
      if (!paymentsRes.ok) {
        return res.status(paymentsRes.status || 502).json({
          paid: false,
          error: paymentsJson?.error?.description || "Unable to query Razorpay order payments.",
        });
      }

      const paymentList: any[] = (Array.isArray(paymentsJson?.items) ? paymentsJson.items : [])
        .slice()
        .sort((a: any, b: any) => Number(b?.created_at || 0) - Number(a?.created_at || 0));
      const winningPayment =
        paymentList.find((p) => p?.status === "captured") ||
        paymentList.find((p) => p?.status === "authorized");

      if (!winningPayment) {
        const failedPayment = paymentList.find((p) => p?.status === "failed");
        return res.json({
          paid: false,
          latestStatus: failedPayment ? "failed" : paymentList[0]?.status || "created",
          error: failedPayment?.error_description || undefined,
          errorCode: failedPayment?.error_code || undefined,
          errorReason: failedPayment?.error_reason || undefined,
        });
      }

      const finalPayment = await ensureCapturedRazorpayPayment(winningPayment, authHeader);
      const paymentStatus = normalizeRazorpayPaymentStatus(
        finalPayment.status,
        finalPayment.amount,
        finalPayment.amount_refunded
      );
      const paymentMethod = finalPayment.method ? String(finalPayment.method) : undefined;
      const razorpayPaymentId = String(finalPayment.id || "");
      recordWebhookPaymentUpdate(razorpayPaymentId, paymentStatus, paymentMethod, razorpayOrderId);

      // Resolve buyer & items from request -> pending cache -> Razorpay order notes
      const pending = pendingRazorpayCheckouts.get(razorpayOrderId);
      let notes: Record<string, any> = {};
      if (!pending || !req.body?.buyerEmail) {
        try {
          const rzpOrderRes = await fetch(
            `https://api.razorpay.com/v1/orders/${encodeURIComponent(razorpayOrderId)}`,
            { headers: { Authorization: authHeader } }
          );
          if (rzpOrderRes.ok) {
            const rzpOrderData = await rzpOrderRes.json().catch(() => ({}));
            if (rzpOrderData?.notes && typeof rzpOrderData.notes === "object") {
              notes = rzpOrderData.notes;
            }
          }
        } catch {
          // Non-fatal
        }
      }

      const rawItems =
        Array.isArray(req.body?.items) && req.body.items.length > 0
          ? req.body.items
          : pending?.items && pending.items.length > 0
          ? pending.items
          : parseCompactItems(notes.itemsCompact);

      const buyerEmail =
        sanitizeEmail(req.body?.buyerEmail) ||
        sanitizeEmail(pending?.buyerEmail) ||
        sanitizeEmail(notes.buyerEmail) ||
        sanitizeEmail(finalPayment.email) ||
        "reader@vsanjana.com";
      const buyerName =
        sanitizeStr(req.body?.buyerName, 120) ||
        pending?.buyerName ||
        sanitizeStr(notes.buyerName, 120) ||
        buyerEmail.split("@")[0] ||
        "Reader";
      const buyerPhone =
        sanitizeStr(req.body?.buyerPhone, 20) ||
        pending?.buyerPhone ||
        sanitizeStr(notes.buyerPhone, 20) ||
        sanitizeStr(finalPayment.contact, 20) ||
        undefined;
      const shippingAddress =
        sanitizeStr(req.body?.shippingAddress, 500) ||
        pending?.shippingAddress ||
        sanitizeStr(notes.shippingAddress, 500) ||
        "Address on file";

      const recorded = await recordPaidOrderFromRazorpay({
        razorpayOrderId,
        razorpayPaymentId,
        paymentStatus,
        paymentMethod,
        items: rawItems.length > 0 ? rawItems : [{ bookId: "dhruv-tara", quantity: 1 }],
        buyerName,
        buyerEmail,
        buyerPhone,
        shippingAddress,
        createdAtIso:
          typeof finalPayment.created_at === "number"
            ? new Date(finalPayment.created_at * 1000).toISOString()
            : undefined,
      });

      return res.json({
        paid: true,
        order: recorded.order,
        razorpayOrderId,
        razorpayPaymentId,
        paymentStatus,
        paymentMethod,
        emailSent: recorded.emailSent,
        emailConfigured: recorded.emailConfigured,
        emailReason: recorded.emailReason,
        adminNotified: recorded.adminNotified,
      });
    } catch (err: any) {
      console.error("Razorpay finalize-by-order error:", err);
      return res.status(500).json({
        paid: false,
        error: err?.message || "Failed to verify Razorpay order payment status.",
      });
    }
  });

  // Admin-only batch payment status refresh + live Razorpay order reconciliation
  app.post("/api/payments/razorpay/sync-statuses", async (req, res) => {
    try {
      const adminToken = extractBearerToken(req);
      if (!isValidAdminToken(adminToken)) {
        return res.status(401).json({ error: "Valid Admin session token is required." });
      }

      const { keyId, keySecret } = getRazorpayCredentials();
      if (!keyId || !keySecret) {
        return res.status(500).json({
          error: "Razorpay credentials are not configured on the server.",
        });
      }

      const authHeader = `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`;
      const statuses: Record<string, { status: PaymentStatus; method?: string }> = {};
      let updatedCount = 0;
      let importedCount = 0;
      const changedOrders: StoredOrder[] = [];

      // 1) Refresh statuses for orders already stored locally
      const ordersWithPayments = storeDb.orders.filter((o) => Boolean(o.razorpayPaymentId));
      const uniqueIds = Array.from(
        new Set(
          ordersWithPayments
            .map((o) => o.razorpayPaymentId || "")
            .filter((id) => id.length > 0 && /^[a-zA-Z0-9_\-]+$/.test(id))
        )
      ).slice(0, 50);

      const batchSize = 5;
      for (let i = 0; i < uniqueIds.length; i += batchSize) {
        const chunk = uniqueIds.slice(i, i + batchSize);
        await Promise.all(
          chunk.map(async (paymentId) => {
            try {
              const paymentRes = await fetch(
                `https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`,
                { headers: { Authorization: authHeader } }
              );
              if (paymentRes.ok) {
                const rawPaymentData = await paymentRes.json();
                const paymentData = await ensureCapturedRazorpayPayment(rawPaymentData, authHeader);
                const status = normalizeRazorpayPaymentStatus(
                  paymentData.status,
                  paymentData.amount,
                  paymentData.amount_refunded
                );
                const method = paymentData.method ? String(paymentData.method) : undefined;
                statuses[paymentId] = { status, method };
                recordWebhookPaymentUpdate(
                  paymentId,
                  status,
                  method,
                  paymentData.order_id ? String(paymentData.order_id) : undefined
                );
                return;
              }
            } catch {
              // Fall back to webhook cache below
            }

            const cached = recentWebhookPaymentUpdates.get(paymentId);
            if (cached) {
              statuses[paymentId] = {
                status: normalizeRazorpayPaymentStatus(cached.status),
                method: cached.method,
              };
            }
          })
        );
      }

      for (const order of ordersWithPayments) {
        const pid = order.razorpayPaymentId;
        if (!pid || !statuses[pid]) continue;
        const live = statuses[pid];
        if (order.paymentStatus !== live.status || (live.method && order.paymentMethod !== live.method)) {
          order.paymentStatus = live.status;
          if (live.method) order.paymentMethod = live.method;
          updatedCount += 1;
          changedOrders.push(order);

          const matchingActivity = storeDb.activityLogs.find(
            (r) => r.eventType === "ORDER_PLACED" && r.orderId === order.orderId
          );
          if (
            matchingActivity &&
            (isGenericPaymentActivityStatus(matchingActivity.status) ||
              live.status === "refunded" ||
              live.status === "failed")
          ) {
            matchingActivity.status = formatPaymentActivityStatus(
              live.status,
              pid,
              live.method
            );
            matchingActivity.syncedToSheet = false;
          }
        }
      }

      // 2) Reconcile any recent live Razorpay payments that succeeded after last clear
      //    (e.g. customer paid via UPI QR/app and closed tab before browser handler ran)
      let blockedRiskCount = 0;
      let lastBlockedReason: string | undefined;

      try {
        const minEpoch =
          typeof storeDb.lastClearedAtEpoch === "number"
            ? storeDb.lastClearedAtEpoch
            : Math.floor(Date.now() / 1000) - 7200;
        const listRes = await fetch(
          `https://api.razorpay.com/v1/payments?count=30`,
          { headers: { Authorization: authHeader } }
        );
        const listJson = await listRes.json().catch(() => ({}));
        if (listRes.ok) {
          const allPayments: any[] = Array.isArray(listJson?.items) ? listJson.items : [];
          const recentPayments = allPayments.filter(
            (p) => typeof p?.created_at !== "number" || p.created_at >= minEpoch
          );

          for (const rawPay of recentPayments) {
            if (rawPay?.status === "failed" && rawPay?.error_reason === "payment_risk_check_failed") {
              blockedRiskCount += 1;
              if (!lastBlockedReason && rawPay?.error_description) {
                lastBlockedReason = String(rawPay.error_description);
              }
            }
            if (rawPay?.status !== "captured" && rawPay?.status !== "authorized") continue;
            const pid = String(rawPay.id || "").trim();
            const rzpOrderId = String(rawPay.order_id || "").trim();
            if (!pid) continue;
            const alreadyRecorded = storeDb.orders.some(
              (o) => o.razorpayPaymentId === pid || (rzpOrderId && o.razorpayOrderId === rzpOrderId)
            );
            if (alreadyRecorded) continue;

            const capturedPay = await ensureCapturedRazorpayPayment(rawPay, authHeader);
            const payStatus = normalizeRazorpayPaymentStatus(
              capturedPay.status,
              capturedPay.amount,
              capturedPay.amount_refunded
            );
            const payMethod = capturedPay.method ? String(capturedPay.method) : undefined;
            statuses[pid] = { status: payStatus, method: payMethod };

            const pending = rzpOrderId ? pendingRazorpayCheckouts.get(rzpOrderId) : undefined;
            let notes: Record<string, any> =
              capturedPay?.notes && typeof capturedPay.notes === "object" ? capturedPay.notes : {};
            if (rzpOrderId && (!notes.buyerEmail || !notes.buyerName)) {
              try {
                const ordRes = await fetch(
                  `https://api.razorpay.com/v1/orders/${encodeURIComponent(rzpOrderId)}`,
                  { headers: { Authorization: authHeader } }
                );
                if (ordRes.ok) {
                  const ordJson = await ordRes.json().catch(() => ({}));
                  if (ordJson?.notes && typeof ordJson.notes === "object") {
                    notes = { ...ordJson.notes, ...notes };
                  }
                }
              } catch {
                // Non-fatal
              }
            }

            const parsedItems =
              pending?.items && pending.items.length > 0
                ? pending.items
                : parseCompactItems(notes.itemsCompact);
            const unitPaise = SERVER_BOOK_CATALOG["dhruv-tara"]?.pricePaise || 19900;
            const qtyFallback =
              typeof capturedPay.amount === "number" && capturedPay.amount >= unitPaise
                ? Math.max(1, Math.min(99, Math.round(capturedPay.amount / unitPaise)))
                : 1;
            const resolvedItems =
              parsedItems.length > 0
                ? parsedItems
                : [{ bookId: "dhruv-tara", quantity: qtyFallback }];

            const buyerEmail =
              sanitizeEmail(pending?.buyerEmail) ||
              sanitizeEmail(notes.buyerEmail) ||
              sanitizeEmail(capturedPay.email) ||
              "reader@vsanjana.com";
            const buyerName =
              pending?.buyerName ||
              sanitizeStr(notes.buyerName, 120) ||
              buyerEmail.split("@")[0] ||
              "Reader";
            const buyerPhone =
              pending?.buyerPhone ||
              sanitizeStr(notes.buyerPhone, 20) ||
              sanitizeStr(capturedPay.contact, 20) ||
              undefined;
            const shippingAddress =
              pending?.shippingAddress ||
              sanitizeStr(notes.shippingAddress, 500) ||
              "Address on file";

            const recorded = await recordPaidOrderFromRazorpay({
              razorpayOrderId: rzpOrderId,
              razorpayPaymentId: pid,
              paymentStatus: payStatus,
              paymentMethod: payMethod,
              items: resolvedItems,
              buyerName,
              buyerEmail,
              buyerPhone,
              shippingAddress,
              createdAtIso:
                typeof capturedPay.created_at === "number"
                  ? new Date(capturedPay.created_at * 1000).toISOString()
                  : undefined,
              sendEmails: false,
            });
            if (recorded.createdNew) {
              importedCount += 1;
              changedOrders.push(recorded.order);
            }
          }
        }
      } catch (reconcileErr: any) {
        console.warn("Razorpay live payment reconciliation warning:", reconcileErr);
      }

      if (updatedCount > 0 || importedCount > 0) {
        saveStore();
        if (storeDb.sheetWebhookUrl && changedOrders.length > 0) {
          void pushOrdersToSheetWebhook(changedOrders);
        }
      }

      return res.json({
        statuses,
        updatedCount,
        importedCount,
        blockedRiskCount,
        lastBlockedReason,
        orders: storeDb.orders,
        activityLogs: storeDb.activityLogs,
      });
    } catch (err: any) {
      console.error("Razorpay sync-statuses error:", err);
      return res
        .status(500)
        .json({ error: err?.message || "Failed to sync payment statuses from Razorpay." });
    }
  });

  // --- Email Transport Status Endpoint ---
  app.get("/api/orders/email-status", (req, res) => {
    const adminToken = extractBearerToken(req);
    if (!isValidAdminToken(adminToken)) {
      return res.status(401).json({ error: "Valid Admin session token is required." });
    }
    const cfg = getEmailTransportConfig();
    return res.json({
      configured: cfg.configured,
      provider: cfg.provider,
      from: cfg.from,
    });
  });

  // --- Short Stories Helpers & Endpoints (Public Read, Admin-Only Extract / Publish / Delete) ---
  const CURATED_STORY_IMAGES = [
    "https://images.unsplash.com/photo-1519681393784-d120267933ba?auto=format&fit=crop&q=80&w=1000",
    "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?auto=format&fit=crop&q=80&w=1000",
    "https://images.unsplash.com/photo-1474932430478-367dbb6832c1?auto=format&fit=crop&q=80&w=1000",
    "https://images.unsplash.com/photo-1507842217343-583bb7270b66?auto=format&fit=crop&q=80&w=1000",
  ];

  function slugifyStoryId(title: string, fallback = "story"): string {
    const base = title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64);
    const clean = base || `${fallback}-${Date.now()}`;
    return clean;
  }

  function countWords(text: string): number {
    return text
      .trim()
      .split(/\s+/)
      .filter(Boolean).length;
  }

  function estimateReadLength(text: string): string {
    const words = countWords(text);
    const mins = Math.max(1, Math.round(words / 200));
    return `${mins} MIN READ`;
  }

  function stripRtfFormatting(rtf: string): string {
    return rtf
      .replace(/\\par[d]?/g, "\n\n")
      .replace(/\\line/g, "\n")
      .replace(/\\'([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
      .replace(/\{\\\*?[^{}]*\}/g, "")
      .replace(/\\[a-zA-Z]+-?\d* ?/g, "")
      .replace(/[{}]/g, "")
      .trim();
  }

  function stripHtmlFormatting(html: string): string {
    return html
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<\/(p|div|h1|h2|h3|h4|h5|h6|li|blockquote|section|article)>/gi, "\n\n")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<hr\s*\/?>/gi, "\n\n***\n\n")
      .replace(/<[^>]+>/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .trim();
  }

  function normalizeStoryContent(raw: string): string {
    const normalizedNewlines = raw
      .replace(/^\uFEFF/, "")
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .trim();
    if (!normalizedNewlines) return "";

    const rawBlocks = normalizedNewlines.split(/\n{2,}/);
    const paragraphs: string[] = [];

    for (const block of rawBlocks) {
      const trimmedBlock = block.trim();
      if (!trimmedBlock) continue;

      if (/^(\*{3,}|-{3,}|_{3,}|~\s*~\s*~|\*\s+\*\s+\*)$/.test(trimmedBlock)) {
        paragraphs.push("***");
        continue;
      }

      const lines = trimmedBlock
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);

      if (lines.length === 1) {
        const cleanedLine = lines[0].replace(/^#{1,6}\s+/, "").trim();
        if (cleanedLine) paragraphs.push(cleanedLine);
      } else {
        // Preserve short dialogue / poetic lines as separate paragraphs; join hard-wrapped prose lines
        const avgLen = lines.reduce((sum, l) => sum + l.length, 0) / lines.length;
        const looksLikeHardWrap =
          lines.length >= 3 &&
          avgLen >= 52 &&
          lines.slice(0, -1).every((l) => l.length >= 42 && !/[.!?…"”]$/.test(l));

        if (looksLikeHardWrap) {
          paragraphs.push(lines.join(" ").replace(/\s+/g, " ").trim());
        } else {
          for (const line of lines) {
            if (/^(\*{3,}|-{3,}|_{3,}|\*\s+\*\s+\*)$/.test(line)) {
              paragraphs.push("***");
            } else {
              const cleaned = line.replace(/^#{1,6}\s+/, "").trim();
              if (cleaned) paragraphs.push(cleaned);
            }
          }
        }
      }
    }

    return paragraphs.join("\n\n").slice(0, 120_000);
  }

  function pickDefaultStoryImage(seed: string): string {
    let hash = 0;
    for (let i = 0; i < seed.length; i += 1) {
      hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
    }
    return CURATED_STORY_IMAGES[hash % CURATED_STORY_IMAGES.length];
  }

  function buildDeterministicStoryDraft(rawText: string, fileName: string): StoredShortStory {
    const cleanedRawText = rawText.replace(/^\uFEFF/, "");
    const baseFileTitle = fileName
      .replace(/\.[^/.]+$/, "")
      .replace(/[_\-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    // Check if the uploaded file is structured JSON containing story fields
    if (fileName.toLowerCase().endsWith(".json") || cleanedRawText.trim().startsWith("{")) {
      try {
        const parsed = JSON.parse(cleanedRawText);
        if (parsed && typeof parsed === "object" && typeof parsed.content === "string") {
          const content = normalizeStoryContent(parsed.content);
          const title = sanitizeStr(parsed.title || baseFileTitle || "UNTITLED STORY", 160).toUpperCase();
          const subtitle = sanitizeStr(parsed.subtitle || "A Short Story by V Sanjana", 240);
          const excerpt = sanitizeStr(
            parsed.excerpt || content.split("\n\n")[0] || title,
            600
          );
          const atmosphere = sanitizeStr(parsed.atmosphere || "Atmospheric & Intimate", 80);
          const length = sanitizeStr(parsed.length || estimateReadLength(content), 40).toUpperCase();
          const edition = sanitizeStr(parsed.edition || "EDITION I", 40).toUpperCase();
          return {
            id: slugifyStoryId(parsed.id || title),
            title,
            subtitle,
            length,
            excerpt,
            content,
            atmosphere,
            image: sanitizeStr(parsed.image || pickDefaultStoryImage(title), 500),
            edition,
            sourceFileName: sanitizeStr(fileName, 200),
            createdAtIso: new Date().toISOString(),
          };
        }
      } catch {
        // Fall through to plain text parser
      }
    }

    const lines = cleanedRawText
      .replace(/\r\n/g, "\n")
      .replace(/\r/g, "\n")
      .split("\n");

    let title = "";
    let subtitle = "";
    let bodyStartIdx = 0;

    // Detect optional Title / Subtitle lines at the very top of the manuscript
    for (let i = 0; i < Math.min(lines.length, 6); i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed) {
        if (title) {
          bodyStartIdx = i + 1;
          break;
        }
        continue;
      }

      if (!title) {
        if (/^#\s+/.test(trimmed)) {
          title = trimmed.replace(/^#+\s+/, "").trim();
          bodyStartIdx = i + 1;
          continue;
        }
        if (/^title\s*:/i.test(trimmed)) {
          title = trimmed.replace(/^title\s*:/i, "").trim();
          bodyStartIdx = i + 1;
          continue;
        }
        if (trimmed.length <= 75 && !/[.!?]$/.test(trimmed) && lines.length > 2) {
          title = trimmed;
          bodyStartIdx = i + 1;
          continue;
        }
        break;
      } else if (!subtitle) {
        if (/^subtitle\s*:/i.test(trimmed)) {
          subtitle = trimmed.replace(/^subtitle\s*:/i, "").trim();
          bodyStartIdx = i + 1;
          continue;
        }
        if (/^##\s+/.test(trimmed) || (/^[*_].+[*_]$/.test(trimmed) && trimmed.length <= 120)) {
          subtitle = trimmed.replace(/^#+\s+/, "").replace(/^[*_]+|[*_]+$/g, "").trim();
          bodyStartIdx = i + 1;
          continue;
        }
        break;
      }
    }

    const remainingBody = lines.slice(bodyStartIdx).join("\n").trim();
    const content = normalizeStoryContent(remainingBody.length >= 20 ? remainingBody : rawText);
    const finalTitle = (title || baseFileTitle || "UNTITLED STORY").slice(0, 160).toUpperCase();
    const firstParagraphs = content
      .split("\n\n")
      .filter((p) => p !== "***" && p.trim().length > 0);
    const excerptCandidate = firstParagraphs.slice(0, 2).join(" ");
    const excerpt =
      excerptCandidate.length > 220
        ? `${excerptCandidate.slice(0, 217).replace(/\s+\S*$/, "")}…`
        : excerptCandidate || "An intimate micro-narrative crafted for quiet evenings.";

    return {
      id: slugifyStoryId(finalTitle),
      title: finalTitle,
      subtitle: (subtitle || "A Short Story by V Sanjana").slice(0, 240),
      length: estimateReadLength(content),
      excerpt: excerpt.slice(0, 600),
      content,
      atmosphere: "Atmospheric & Intimate",
      image: pickDefaultStoryImage(finalTitle),
      edition: "EDITION I",
      sourceFileName: sanitizeStr(fileName, 200),
      createdAtIso: new Date().toISOString(),
    };
  }

  app.get("/api/short-stories", (_req, res) => {
    const sorted = [...storeDb.shortStories].sort(
      (a, b) => new Date(a.createdAtIso).getTime() - new Date(b.createdAtIso).getTime()
    );
    return res.json({ stories: sorted });
  });

  app.post("/api/admin/short-stories/extract", async (req, res) => {
    const adminToken = extractBearerToken(req);
    if (!isValidAdminToken(adminToken)) {
      return res.status(401).json({ error: "Valid Admin session token is required." });
    }

    try {
      const fileName = sanitizeStr(req.body?.fileName || "story.txt", 200);
      const mimeType = sanitizeStr(req.body?.mimeType || "text/plain", 120).toLowerCase();
      const fileBase64 = typeof req.body?.fileBase64 === "string" ? req.body.fileBase64.trim() : "";
      const rawTextInput = typeof req.body?.rawText === "string" ? req.body.rawText : "";
      const ext = path.extname(fileName).toLowerCase();

      if (!fileBase64 && !rawTextInput.trim()) {
        return res.status(400).json({ error: "Please upload a story file to extract." });
      }

      if (fileBase64.length > 15_000_000) {
        return res
          .status(400)
          .json({ error: "Uploaded file is too large. Please upload a file under 10 MB." });
      }

      const isPdf = ext === ".pdf" || mimeType === "application/pdf";
      const isImage =
        mimeType.startsWith("image/") ||
        [".png", ".jpg", ".jpeg", ".webp"].includes(ext);
      const isDocx =
        ext === ".docx" ||
        mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      const isRtf = ext === ".rtf" || mimeType === "application/rtf" || mimeType === "text/rtf";
      const isHtml = ext === ".html" || ext === ".htm" || mimeType === "text/html";

      let extractedText = rawTextInput;

      if (!extractedText && fileBase64 && !isPdf && !isImage) {
        const buffer = Buffer.from(fileBase64, "base64");
        if (isDocx) {
          const result = await mammoth.extractRawText({ buffer });
          extractedText = result.value || "";
        } else {
          const decoded = buffer.toString("utf8");
          if (isRtf) {
            extractedText = stripRtfFormatting(decoded);
          } else if (isHtml) {
            extractedText = stripHtmlFormatting(decoded);
          } else {
            extractedText = decoded;
          }
        }
      }

      const geminiApiKey = (process.env.GEMINI_API_KEY || "").trim();

      if ((isPdf || isImage) && !geminiApiKey) {
        return res.status(400).json({
          error:
            "PDF and image story extraction requires GEMINI_API_KEY in server secrets, or upload a .docx, .txt, or .md file instead.",
        });
      }

      const fallbackDraft = extractedText.trim()
        ? buildDeterministicStoryDraft(extractedText, fileName)
        : null;

      if (geminiApiKey) {
        try {
          const ai = new GoogleGenAI({ apiKey: geminiApiKey });
          const responseSchema = {
            type: Type.OBJECT,
            properties: {
              title: {
                type: Type.STRING,
                description:
                  "Short story display title in UPPERCASE matching the literary portfolio style (e.g. DRUMSTICK PICKLE, BLUE LINE METRO).",
              },
              subtitle: {
                type: Type.STRING,
                description:
                  "An evocative literary subtitle in Title Case (e.g. A Memoir of Kadapa Summer Holidays).",
              },
              atmosphere: {
                type: Type.STRING,
                description:
                  "A concise 2-to-3 word atmospheric mood tag (e.g. Spicy & Nostalgic, Rainy & Intimate, Melancholic & Tender).",
              },
              excerpt: {
                type: Type.STRING,
                description:
                  "A compelling 1-to-2 sentence literary teaser (max 240 characters) drawn from the story's voice.",
              },
              edition: {
                type: Type.STRING,
                description: "Edition label in uppercase, defaulting to EDITION I.",
              },
              content: {
                type: Type.STRING,
                description:
                  "The COMPLETE story body prose preserved verbatim from the source, formatted into clean paragraphs separated by blank lines (\\n\\n). Use standalone '***' on its own paragraph ONLY for major scene/time breaks. Never summarize, shorten, or omit any part of the story.",
              },
            },
            required: ["title", "subtitle", "atmosphere", "excerpt", "edition", "content"],
          };

          const stylePrompt = `You are formatting a manuscript for V Sanjana's literary Short Stories collection.
The existing stories follow this exact editorial style:
- Example 1: title="DRUMSTICK PICKLE", subtitle="A Memoir of Kadapa Summer Holidays", atmosphere="Spicy & Nostalgic", excerpt="Sometimes love doesn’t need grand confessions. Sometimes, it just needs one spoon of drumstick pickle… to bring it all back."
- Example 2: title="BLUE LINE METRO", subtitle="A Story of Rain, Glass, and Almost-Touch", atmosphere="Rainy & Intimate", excerpt="Not every connection asks to be named. Some simply ride beside you from one station to the next—warm, quiet, and unforgettable."

Instructions:
1. Extract the story from the uploaded file (${fileName}) and convert it into the JSON schema.
2. CRITICAL: Preserve the author's full prose verbatim in "content". Do NOT summarize, censor, rewrite, or omit paragraphs.
3. Separate every paragraph in "content" with double newlines (\\n\\n). Remove duplicate title/subtitle header lines from the top of "content" once placed in "title"/"subtitle". If there is a scene divider like --- or * * *, represent it as a standalone paragraph "***".
4. If the file does not explicitly include a subtitle, atmosphere tag, or excerpt, craft tasteful, poetic ones that match the story's exact tone and V Sanjana's literary style.`;

          const parts: any[] = [{ text: stylePrompt }];
          if (isPdf || isImage) {
            const safeMime = isPdf
              ? "application/pdf"
              : mimeType.startsWith("image/")
              ? mimeType
              : "image/jpeg";
            parts.push({
              inlineData: {
                mimeType: safeMime,
                data: fileBase64,
              },
            });
          } else {
            parts.push({
              text: `\n\n--- SOURCE MANUSCRIPT (${fileName}) ---\n${extractedText.slice(0, 110_000)}`,
            });
          }

          const response = await ai.models.generateContent({
            model: "gemini-4-hydrogen",
            contents: [{ role: "user", parts }],
            config: {
              responseMimeType: "application/json",
              responseSchema,
            },
          });

          const parsed = JSON.parse(response.text || "{}");
          const aiContent = normalizeStoryContent(String(parsed.content || ""));
          const sourceWords = fallbackDraft ? countWords(fallbackDraft.content) : 0;
          const aiWords = countWords(aiContent);

          // Guardrail: never allow accidental truncation on text/docx manuscripts
          const finalContent =
            fallbackDraft && sourceWords > 40 && aiWords < sourceWords * 0.85
              ? fallbackDraft.content
              : aiContent || fallbackDraft?.content || "";

          if (finalContent.length < 20) {
            throw new Error("Extracted story text was too short. Please check the uploaded file.");
          }

          const title = sanitizeStr(
            parsed.title || fallbackDraft?.title || "UNTITLED STORY",
            160
          ).toUpperCase();
          const story: StoredShortStory = {
            id: slugifyStoryId(title),
            title,
            subtitle: sanitizeStr(
              parsed.subtitle || fallbackDraft?.subtitle || "A Short Story by V Sanjana",
              240
            ),
            length: estimateReadLength(finalContent),
            excerpt: sanitizeStr(
              parsed.excerpt || fallbackDraft?.excerpt || finalContent.slice(0, 200),
              600
            ),
            content: finalContent,
            atmosphere: sanitizeStr(
              parsed.atmosphere || fallbackDraft?.atmosphere || "Atmospheric & Intimate",
              80
            ),
            image: pickDefaultStoryImage(title),
            edition: sanitizeStr(parsed.edition || "EDITION I", 40).toUpperCase(),
            sourceFileName: fileName,
            createdAtIso: new Date().toISOString(),
          };

          return res.json({
            story,
            extractionMethod: "gemini",
            wordCount: countWords(finalContent),
          });
        } catch (aiErr: any) {
          console.error("Gemini short story extraction fallback:", aiErr?.message || aiErr);
          if (!fallbackDraft || fallbackDraft.content.length < 20) {
            return res.status(500).json({
              error:
                aiErr?.message ||
                "Could not extract story text from this file. Try uploading a .txt, .md, or .docx manuscript.",
            });
          }
          return res.json({
            story: fallbackDraft,
            extractionMethod: "local-parser",
            wordCount: countWords(fallbackDraft.content),
            warning:
              "Formatted using local manuscript parser. Review the title, subtitle, and atmosphere before publishing.",
          });
        }
      }

      if (!fallbackDraft || fallbackDraft.content.length < 20) {
        return res.status(400).json({
          error:
            "Could not extract enough story text (minimum 20 characters). Please verify the uploaded file.",
        });
      }

      return res.json({
        story: fallbackDraft,
        extractionMethod: "local-parser",
        wordCount: countWords(fallbackDraft.content),
      });
    } catch (err: any) {
      console.error("Short story extract error:", err);
      return res.status(500).json({
        error: err?.message || "Failed to extract short story from file.",
      });
    }
  });

  app.post("/api/admin/short-stories", (req, res) => {
    const adminToken = extractBearerToken(req);
    if (!isValidAdminToken(adminToken)) {
      return res.status(401).json({ error: "Valid Admin session token is required." });
    }

    const raw = req.body?.story;
    if (!raw || typeof raw !== "object") {
      return res.status(400).json({ error: "Short story payload is required." });
    }

    const title = sanitizeStr(raw.title, 160).toUpperCase();
    const subtitle = sanitizeStr(raw.subtitle, 240);
    const content = normalizeStoryContent(String(raw.content || ""));

    if (!title || content.length < 20) {
      return res
        .status(400)
        .json({ error: "Story title and at least 20 characters of story content are required." });
    }

    const id = slugifyStoryId(raw.id || title);
    const nowIso = new Date().toISOString();
    const existingIdx = storeDb.shortStories.findIndex((s) => s.id === id);

    const story: StoredShortStory = {
      id,
      title,
      subtitle: subtitle || "A Short Story by V Sanjana",
      length: sanitizeStr(raw.length || estimateReadLength(content), 40).toUpperCase(),
      excerpt: sanitizeStr(
        raw.excerpt || content.split("\n\n")[0] || title,
        600
      ),
      content,
      atmosphere: sanitizeStr(raw.atmosphere || "Atmospheric & Intimate", 80),
      image: sanitizeStr(raw.image || pickDefaultStoryImage(title), 500),
      edition: sanitizeStr(raw.edition || "EDITION I", 40).toUpperCase(),
      sourceFileName: raw.sourceFileName ? sanitizeStr(raw.sourceFileName, 200) : undefined,
      createdAtIso:
        existingIdx >= 0
          ? storeDb.shortStories[existingIdx].createdAtIso
          : sanitizeStr(raw.createdAtIso, 40) || nowIso,
      updatedAtIso: nowIso,
    };

    if (existingIdx >= 0) {
      storeDb.shortStories[existingIdx] = story;
    } else {
      storeDb.shortStories.push(story);
    }
    saveStore();

    return res.json({ story });
  });

  app.delete("/api/admin/short-stories/:storyId", (req, res) => {
    const adminToken = extractBearerToken(req);
    if (!isValidAdminToken(adminToken)) {
      return res.status(401).json({ error: "Valid Admin session token is required." });
    }

    const storyId = sanitizeStr(req.params.storyId, 128);
    if (!storyId) {
      return res.status(400).json({ error: "Story ID is required." });
    }

    const before = storeDb.shortStories.length;
    storeDb.shortStories = storeDb.shortStories.filter((s) => s.id !== storyId);
    if (storeDb.shortStories.length !== before) {
      saveStore();
    }

    return res.json({ deleted: true, storyId });
  });

  if (process.env.NODE_ENV !== "production") {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use("/api/*", (_req, res) => {
      return res.status(404).json({ error: "API endpoint not found." });
    });
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  const server = app.listen(PORT, "0.0.0.0", () => {
    console.log(`Full-Stack Server running on port ${PORT}`);
  });

  const shutdown = () => {
    server.close(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

startServer();
