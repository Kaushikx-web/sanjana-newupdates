import { ActivityEventType, ActivityRecord, CartItem, OrderSummary, ShortStory } from "../types";

export interface EmailConfigStatus {
  configured: boolean;
  provider: string | null;
  from: string;
  adminNotifyEmail?: string;
  adminNotifyEmailSource?: "portal" | "env" | "smtp_user" | "none";
}

export interface RazorpayConfigStatus {
  configured: boolean;
  mode: "live" | "test" | "unconfigured";
  keyPrefix: string;
}

export interface AdminAlertResult {
  sent: boolean;
  configured: boolean;
  recipient: string;
  provider?: string | null;
  reason?: string;
  subject: string;
  textBody: string;
  htmlBody?: string;
  order?: OrderSummary;
}

export interface PlaceOrderInput {
  items: CartItem[];
  buyerName: string;
  buyerEmail: string;
  buyerPhone?: string;
  shippingAddress: string;
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
  paymentStatus?: "paid" | "authorized" | "captured";
  paymentMethod?: string;
}

export interface PlaceOrderResult {
  order: OrderSummary;
  activityId?: string;
  emailSent: boolean;
  emailConfigured: boolean;
  emailReason?: string;
  adminNotified?: boolean;
}

export interface MailStatusResult {
  order: OrderSummary;
  sent: boolean;
  configured: boolean;
  provider?: string | null;
  reason?: string;
  subject: string;
  textBody: string;
  htmlBody?: string;
}

export async function placeVerifiedOrder(input: PlaceOrderInput): Promise<PlaceOrderResult> {
  const res = await fetch("/api/orders", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      items: input.items.map((i) => ({ bookId: i.bookId, quantity: i.quantity })),
      buyerName: input.buyerName,
      buyerEmail: input.buyerEmail,
      buyerPhone: input.buyerPhone,
      shippingAddress: input.shippingAddress,
      razorpayOrderId: input.razorpayOrderId,
      razorpayPaymentId: input.razorpayPaymentId,
      razorpaySignature: input.razorpaySignature,
      paymentStatus: input.paymentStatus,
      paymentMethod: input.paymentMethod,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.order) {
    throw new Error(data.error || "Failed to confirm your order on the server.");
  }
  return {
    order: data.order as OrderSummary,
    activityId: data.activityId,
    emailSent: Boolean(data.emailSent),
    emailConfigured: Boolean(data.emailConfigured),
    emailReason: data.emailReason,
    adminNotified: Boolean(data.adminNotified),
  };
}

export async function fetchCustomerOrders(params: {
  email?: string;
  orderIds?: string[];
}): Promise<OrderSummary[]> {
  const query = new URLSearchParams();
  if (params.email && params.email.trim()) {
    query.set("email", params.email.trim());
  }
  if (params.orderIds && params.orderIds.length > 0) {
    query.set("orderIds", params.orderIds.join(","));
  }
  if (!query.toString()) return [];

  const res = await fetch(`/api/orders?${query.toString()}`);
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data.orders) ? (data.orders as OrderSummary[]) : [];
}

export async function requestCustomerOrderStatusEmail(
  orderId: string,
  email: string
): Promise<{ sent: boolean; configured: boolean; message: string; order?: OrderSummary }> {
  const res = await fetch(`/api/orders/${encodeURIComponent(orderId)}/request-status-email`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Unable to email order status right now.");
  }
  return {
    sent: Boolean(data.sent),
    configured: Boolean(data.configured),
    message: String(data.message || "Order status updated."),
    order: data.order as OrderSummary | undefined,
  };
}

export async function recordStoreActivity(input: {
  eventType: Exclude<ActivityEventType, "ORDER_PLACED" | "USER_LOGIN">;
  userName: string;
  userEmail: string;
  bookTitle: string;
  quantity: number;
  originalPrice: string;
  discountedPrice: string;
  totalAmount: string;
  status: string;
}): Promise<void> {
  try {
    await fetch("/api/activity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    });
  } catch {
    // Non-blocking storefront telemetry
  }
}

export async function fetchAdminStore(adminToken: string): Promise<{
  orders: OrderSummary[];
  activityLogs: ActivityRecord[];
  sheetWebhookUrl: string;
  emailConfig: EmailConfigStatus;
  razorpayConfig: RazorpayConfigStatus;
}> {
  const res = await fetch("/api/admin/store", {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Unable to load Admin data.");
  }
  return {
    orders: Array.isArray(data.orders) ? data.orders : [],
    activityLogs: Array.isArray(data.activityLogs) ? data.activityLogs : [],
    sheetWebhookUrl: typeof data.sheetWebhookUrl === "string" ? data.sheetWebhookUrl : "",
    emailConfig: data.emailConfig || {
      configured: false,
      provider: null,
      from: "",
      adminNotifyEmail: "",
      adminNotifyEmailSource: "none",
    },
    razorpayConfig: data.razorpayConfig || {
      configured: false,
      mode: "unconfigured",
      keyPrefix: "",
    },
  };
}

export async function clearAllAdminTestData(adminToken: string): Promise<{
  clearedOrders: number;
  clearedLogs: number;
}> {
  const res = await fetch("/api/admin/clear-test-data", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminToken}`,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to clear server test data.");
  }
  return {
    clearedOrders: Number(data.clearedOrders || 0),
    clearedLogs: Number(data.clearedLogs || 0),
  };
}

export async function deleteAdminOrder(adminToken: string, orderId: string): Promise<void> {
  const res = await fetch(`/api/admin/orders/${encodeURIComponent(orderId)}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${adminToken}`,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to delete order from server.");
  }
}

export async function saveAdminNotifyEmail(
  adminToken: string,
  adminNotifyEmail: string
): Promise<{
  adminNotifyEmail: string;
  adminNotifyEmailSource: "portal" | "env" | "smtp_user" | "none";
}> {
  const res = await fetch("/api/admin/notify-email", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ adminNotifyEmail }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to save owner notification email.");
  }
  return {
    adminNotifyEmail: String(data.adminNotifyEmail || ""),
    adminNotifyEmailSource: data.adminNotifyEmailSource || "none",
  };
}

export async function sendTestAdminOrderAlert(
  adminToken: string,
  email?: string
): Promise<AdminAlertResult> {
  const res = await fetch("/api/admin/notify-email/test", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ email }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to send test order notification.");
  }
  return data as AdminAlertResult;
}

export async function sendOrderDetailsToAdmin(
  adminToken: string,
  orderId: string,
  orderSnapshot?: OrderSummary
): Promise<AdminAlertResult> {
  const res = await fetch(`/api/admin/orders/${encodeURIComponent(orderId)}/mail-admin`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ orderSnapshot }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to send order details to owner email.");
  }
  return data as AdminAlertResult;
}

export async function updateAdminOrderStatus(
  adminToken: string,
  orderId: string,
  fulfillmentStatus: string,
  statusNote?: string,
  orderSnapshot?: OrderSummary
): Promise<OrderSummary> {
  const res = await fetch(`/api/admin/orders/${encodeURIComponent(orderId)}/status`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ fulfillmentStatus, statusNote, orderSnapshot }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.order) {
    throw new Error(data.error || "Failed to update order status.");
  }
  return data.order as OrderSummary;
}

export async function sendAdminOrderStatusEmail(
  adminToken: string,
  orderId: string,
  orderStatus: string,
  statusNote?: string,
  orderSnapshot?: OrderSummary
): Promise<MailStatusResult> {
  const res = await fetch(`/api/admin/orders/${encodeURIComponent(orderId)}/mail-status`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ orderStatus, statusNote, orderSnapshot }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to send order status email.");
  }
  return data as MailStatusResult;
}

export async function sendAdminDirectOrderStatusEmail(
  adminToken: string,
  payload: {
    orderId?: string;
    buyerName: string;
    buyerEmail: string;
    bookSummary: string;
    shippingAddress?: string;
    totalRupees?: number;
    orderStatus: string;
    statusNote?: string;
    saveToOrders?: boolean;
  }
): Promise<MailStatusResult> {
  const res = await fetch("/api/admin/orders/direct-mail-status", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to send order status email.");
  }
  return data as MailStatusResult;
}

export async function mailAllPendingOrders(adminToken: string): Promise<{
  sentCount: number;
  totalPending: number;
  failures: string[];
  orders: OrderSummary[];
}> {
  const res = await fetch("/api/admin/orders/mail-all-pending", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminToken}`,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to send pending order status emails.");
  }
  return data;
}

export async function markAdminOrderEmailed(
  adminToken: string,
  orderId: string,
  emailedStatus: string,
  orderSnapshot?: OrderSummary
): Promise<OrderSummary> {
  const res = await fetch(`/api/admin/orders/${encodeURIComponent(orderId)}/mark-emailed`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ emailedStatus, orderSnapshot }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.order) {
    throw new Error(data.error || "Failed to update emailed status.");
  }
  return data.order as OrderSummary;
}

export async function saveAdminSheetWebhook(
  adminToken: string,
  sheetWebhookUrl: string
): Promise<string> {
  const res = await fetch("/api/admin/sheet-webhook", {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ sheetWebhookUrl }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to save Google Sheet webhook URL.");
  }
  return String(data.sheetWebhookUrl || "");
}

export async function syncAdminOrdersToWebhook(adminToken: string): Promise<number> {
  const res = await fetch("/api/admin/sheet-webhook/sync", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminToken}`,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to sync orders to Google Sheet webhook.");
  }
  return Number(data.pushed || 0);
}

export function buildGmailComposeUrl(to: string, subject: string, body: string): string {
  const params = new URLSearchParams({
    view: "cm",
    fs: "1",
    to,
    su: subject,
    body,
  });
  return `https://mail.google.com/mail/?${params.toString()}`;
}

export function exportOrdersToCsv(orders: OrderSummary[]): void {
  const headers = [
    "Timestamp (UTC)",
    "Event Type",
    "Buyer Name",
    "Email Address",
    "Mobile Number",
    "Book Title",
    "Quantity",
    "Original Price",
    "Discounted Price",
    "Total Amount",
    "Shipping Address",
    "Order ID",
    "Payment Status",
    "Payment Method",
    "Fulfillment Status",
    "Tracking / Delivery Note",
    "Last Emailed Status",
    "Razorpay Payment ID",
    "Razorpay Order ID",
  ];

  const escapeCsv = (val: unknown) => {
    const str = String(val ?? "");
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const rows = orders.map((o) => [
    o.createdAtIso,
    "ORDER_PLACED",
    o.buyerName,
    o.buyerEmail,
    o.buyerPhone || "",
    o.bookSummary,
    o.totalItems,
    "₹399",
    "₹199",
    `₹${(o.totalCents / 100).toFixed(o.totalCents % 100 === 0 ? 0 : 2)}`,
    o.shippingAddress,
    o.orderId,
    (o.paymentStatus || "paid").toUpperCase(),
    (o.paymentMethod || "").toUpperCase(),
    (o.fulfillmentStatus || "CONFIRMED").toUpperCase(),
    o.statusNote || "",
    o.lastEmailedStatus || "",
    o.razorpayPaymentId || "",
    o.razorpayOrderId || "",
  ]);

  const csvContent = [headers, ...rows]
    .map((row) => row.map(escapeCsv).join(","))
    .join("\r\n");

  const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `v-sanjana-orders-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export interface ExtractedShortStoryResult {
  story: ShortStory;
  extractionMethod: "gemini" | "local-parser";
  wordCount: number;
  warning?: string;
}

export async function fetchPublicShortStories(): Promise<ShortStory[]> {
  try {
    const res = await fetch("/api/short-stories");
    if (!res.ok) return [];
    const data = await res.json().catch(() => ({}));
    return Array.isArray(data.stories) ? (data.stories as ShortStory[]) : [];
  } catch {
    return [];
  }
}

export async function extractShortStoryFromFile(
  adminToken: string,
  payload: {
    fileName: string;
    mimeType: string;
    fileBase64?: string;
    rawText?: string;
  }
): Promise<ExtractedShortStoryResult> {
  const res = await fetch("/api/admin/short-stories/extract", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.story) {
    throw new Error(data.error || "Failed to extract short story from the uploaded file.");
  }
  return {
    story: data.story as ShortStory,
    extractionMethod: data.extractionMethod === "gemini" ? "gemini" : "local-parser",
    wordCount: Number(data.wordCount || 0),
    warning: typeof data.warning === "string" ? data.warning : undefined,
  };
}

export async function publishAdminShortStory(
  adminToken: string,
  story: ShortStory
): Promise<ShortStory> {
  const res = await fetch("/api/admin/short-stories", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${adminToken}`,
    },
    body: JSON.stringify({ story }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.story) {
    throw new Error(data.error || "Failed to save short story on the server.");
  }
  return data.story as ShortStory;
}

export async function deleteAdminShortStory(adminToken: string, storyId: string): Promise<void> {
  const res = await fetch(`/api/admin/short-stories/${encodeURIComponent(storyId)}`, {
    method: "DELETE",
    headers: {
      Authorization: `Bearer ${adminToken}`,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to delete short story from server.");
  }
}

