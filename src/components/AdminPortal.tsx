import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bell,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Feather,
  FileSpreadsheet,
  FileText,
  KeyRound,
  Link2,
  Loader2,
  Lock,
  LogOut,
  Mail,
  Phone,
  RefreshCw,
  Send,
  ShieldAlert,
  ShoppingBag,
  Trash2,
} from "lucide-react";
import AdminShortStoriesPanel from "./AdminShortStoriesPanel";
import { ActivityEventType, ActivityRecord, OrderSummary } from "../types";
import {
  buildGmailComposeUrl,
  clearAllAdminTestData,
  deleteAdminOrder,
  EmailConfigStatus,
  exportOrdersToCsv,
  fetchAdminStore,
  mailAllPendingOrders,
  markAdminOrderEmailed,
  RazorpayConfigStatus,
  saveAdminNotifyEmail,
  saveAdminSheetWebhook,
  sendAdminDirectOrderStatusEmail,
  sendAdminOrderStatusEmail,
  sendOrderDetailsToAdmin,
  sendTestAdminOrderAlert,
  syncAdminOrdersToWebhook,
  updateAdminOrderStatus,
} from "../lib/storeApi";
import {
  BOOTSTRAPPED_ADMIN_EMAIL,
  clearAllOrdersAndLogsFromFirestore,
  clearGmailAccessToken,
  connectGmailForSending,
  deleteOrderFromFirestore,
  saveOrderToFirestore,
  sendEmailViaGmailApi,
  subscribeAllActivityLogsForAdmin,
  subscribeAllOrdersForAdmin,
  subscribeGmailToken,
  updateOrderInFirestore,
} from "../lib/firebase";
import { formatCurrency, useStore } from "../context/StoreContext";

const ORDER_FULFILLMENT_STATUSES = [
  "CONFIRMED",
  "PACKED",
  "SHIPPED",
  "OUT FOR DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;

interface AdminPortalProps {
  onExitAdmin: () => void;
}

export default function AdminPortal({ onExitAdmin }: AdminPortalProps) {
  const {
    firebaseUser,
    isAuthReady,
    isFirebaseAdmin,
    isGoogleSigningIn,
    googleAuthError,
    signOutAccount,
    adminToken,
    setAdminToken,
    adminIdDisplay,
    setAdminIdDisplay,
    refreshOrders,
    clearLocalOrderCache,
  } = useStore();

  const [needsAdminSetup, setNeedsAdminSetup] = useState(false);
  const [adminIdHint, setAdminIdHint] = useState("sanjana.admin");
  const [isCheckingAuthStatus, setIsCheckingAuthStatus] = useState(true);

  // Admin Login / First-Run Setup Form state
  const [loginId, setLoginId] = useState("sanjana.admin");
  const [loginPassword, setLoginPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loginError, setLoginError] = useState("");
  const [isLoggingIn, setIsLoggingIn] = useState(false);

  // Server Store Data & Real-Time Firestore Cloud Data
  const [serverActivityLogs, setServerActivityLogs] = useState<ActivityRecord[]>([]);
  const [serverOrders, setServerOrders] = useState<OrderSummary[]>([]);
  const [firestoreOrders, setFirestoreOrders] = useState<OrderSummary[]>([]);
  const [firestoreActivityLogs, setFirestoreActivityLogs] = useState<ActivityRecord[]>([]);
  const [isSyncingToFirestore, setIsSyncingToFirestore] = useState(false);
  const [sheetWebhookUrl, setSheetWebhookUrl] = useState("");
  const [webhookInput, setWebhookInput] = useState("");
  const [emailConfig, setEmailConfig] = useState<EmailConfigStatus>({
    configured: false,
    provider: null,
    from: "",
  });
  const [razorpayConfig, setRazorpayConfig] = useState<RazorpayConfigStatus>({
    configured: false,
    mode: "unconfigured",
    keyPrefix: "",
  });
  const [confirmClearData, setConfirmClearData] = useState(false);
  const [isClearingData, setIsClearingData] = useState(false);
  const isClearingDataRef = useRef(false);
  const [confirmDeleteOrder, setConfirmDeleteOrder] = useState<OrderSummary | null>(null);
  const [deletingOrderId, setDeletingOrderId] = useState<string | null>(null);
  const [isLoadingStore, setIsLoadingStore] = useState(false);

  // Status & error banners
  const [statusMsg, setStatusMsg] = useState("");
  const [errorMsg, setErrorMsg] = useState("");
  const [isWebhookWorking, setIsWebhookWorking] = useState(false);
  const [showSmtpGuide, setShowSmtpGuide] = useState(false);

  // Admin view tabs & filters
  const [activeTab, setActiveTab] = useState<"orders" | "mailer" | "stories" | "records">("orders");
  const [eventFilter, setEventFilter] = useState<"ALL" | ActivityEventType>("ALL");

  // Razorpay payment sync & inline order status state
  const [isSyncingPayments, setIsSyncingPayments] = useState(false);
  const [sendingEmailOrderId, setSendingEmailOrderId] = useState<string | null>(null);
  const [isSendingEmails, setIsSendingEmails] = useState(false);
  const [isBulkMailing, setIsBulkMailing] = useState(false);
  const [draftStatusByOrderId, setDraftStatusByOrderId] = useState<Record<string, string>>({});
  const [updatingOrderId, setUpdatingOrderId] = useState<string | null>(null);

  // Quick Order Status Mailer Form state (works for existing or offline/manual orders)
  const [quickOrderSelect, setQuickOrderSelect] = useState<string>("");
  const [quickBuyerName, setQuickBuyerName] = useState("");
  const [quickBuyerEmail, setQuickBuyerEmail] = useState("");
  const [quickOrderId, setQuickOrderId] = useState("");
  const [quickBookSummary, setQuickBookSummary] = useState("DHRUV TARA x1");
  const [quickShippingAddress, setQuickShippingAddress] = useState("");
  const [quickTotalRupees, setQuickTotalRupees] = useState("199");
  const [quickStatus, setQuickStatus] = useState<string>("SHIPPED");
  const [quickStatusNote, setQuickStatusNote] = useState("");
  const [quickSaveToOrders, setQuickSaveToOrders] = useState(true);
  const [isSendingQuickMail, setIsSendingQuickMail] = useState(false);

  // Order Status Mail Composer Modal (from table row)
  const [composeStatusMail, setComposeStatusMail] = useState<{
    order: OrderSummary;
    status: string;
    statusNote: string;
  } | null>(null);

  // Gmail OAuth in-memory session state for direct customer order status emailing
  const [gmailAccessToken, setGmailAccessToken] = useState<string | null>(null);
  const [gmailConnectedEmail, setGmailConnectedEmail] = useState<string | null>(null);
  const [isConnectingGmail, setIsConnectingGmail] = useState(false);

  // Explicit confirmation modals for Quick Mailer & Bulk Mail before sending via Gmail API
  const [confirmQuickMail, setConfirmQuickMail] = useState<{
    orderId?: string;
    buyerName: string;
    buyerEmail: string;
    bookSummary: string;
    shippingAddress: string;
    totalRupees: number;
    orderStatus: string;
    statusNote: string;
    saveToOrders: boolean;
  } | null>(null);
  const [confirmBulkMail, setConfirmBulkMail] = useState<OrderSummary[] | null>(null);

  // Owner Order Alert Email settings & preview state
  const [ownerEmailInput, setOwnerEmailInput] = useState(BOOTSTRAPPED_ADMIN_EMAIL);
  const [isSavingOwnerEmail, setIsSavingOwnerEmail] = useState(false);
  const [isSendingTestAlert, setIsSendingTestAlert] = useState(false);
  const [isMailingOwnerOrderId, setIsMailingOwnerOrderId] = useState<string | null>(null);
  const [inspectOrder, setInspectOrder] = useState<OrderSummary | null>(null);
  const [copiedOrderId, setCopiedOrderId] = useState<string | null>(null);
  const [ownerAlertPreview, setOwnerAlertPreview] = useState<{
    recipient: string;
    subject: string;
    textBody: string;
    htmlBody?: string;
    reason?: string;
    orderId?: string;
  } | null>(null);
  const [isSendingPreviewViaGmail, setIsSendingPreviewViaGmail] = useState(false);

  // Fallback Gmail compose prompt when neither server SMTP nor Gmail OAuth is active
  const [gmailFallback, setGmailFallback] = useState<{
    order: OrderSummary;
    status: string;
    subject: string;
    textBody: string;
    htmlBody?: string;
    reason?: string;
  } | null>(null);
  const [copiedFallbackBody, setCopiedFallbackBody] = useState(false);

  const isCheckingPaymentsRef = useRef(false);

  // Subscribe to strictly in-memory Gmail OAuth access token state
  useEffect(() => {
    return subscribeGmailToken((token, email) => {
      setGmailAccessToken(token);
      setGmailConnectedEmail(email);
    });
  }, []);

  const handleConnectGmail = useCallback(async (): Promise<string | null> => {
    setIsConnectingGmail(true);
    setErrorMsg("");
    try {
      const { user, accessToken } = await connectGmailForSending({
        loginHint: BOOTSTRAPPED_ADMIN_EMAIL,
      });
      setStatusMsg(
        `Connected Admin Gmail (${user.email || BOOTSTRAPPED_ADMIN_EMAIL}) for direct order status emailing.`
      );
      return accessToken;
    } catch (err: any) {
      const msg =
        err?.code === "auth/popup-closed-by-user"
          ? "Google sign-in popup was closed before granting Gmail permission."
          : err?.message || "Unable to connect Gmail.";
      setErrorMsg(msg);
      return null;
    } finally {
      setIsConnectingGmail(false);
    }
  }, []);

  // Check whether first-run admin password setup is required
  useEffect(() => {
    let active = true;
    const checkStatus = async () => {
      try {
        const res = await fetch("/api/admin/auth-status");
        const data = await res.json().catch(() => ({}));
        if (active) {
          setNeedsAdminSetup(Boolean(data.needsSetup));
          if (typeof data.adminIdHint === "string" && data.adminIdHint) {
            setAdminIdHint(data.adminIdHint);
            setLoginId(data.adminIdHint);
          }
        }
      } catch {
        // Fallback to standard sign-in form
      } finally {
        if (active) setIsCheckingAuthStatus(false);
      }
    };
    void checkStatus();
    return () => {
      active = false;
    };
  }, []);

  const [hasLoadedAdminCloudOrders, setHasLoadedAdminCloudOrders] = useState(false);
  const autoSyncedOrderIdsRef = useRef<Set<string>>(new Set());

  const allOrders = useMemo(() => {
    const getFreshnessMs = (order: OrderSummary): number => {
      const candidates = [
        order.updatedAtIso,
        order.statusHistory?.[0]?.updatedAtIso,
        order.lastEmailedAtIso,
        order.createdAtIso,
      ];
      let maxMs = 0;
      for (const iso of candidates) {
        if (!iso) continue;
        const ms = Date.parse(iso);
        if (Number.isFinite(ms) && ms > maxMs) maxMs = ms;
      }
      return maxMs;
    };

    const mergeDefined = (base: OrderSummary, overlay: OrderSummary): OrderSummary => {
      const merged: Record<string, unknown> = { ...base };
      for (const [k, v] of Object.entries(overlay)) {
        if (v !== undefined) merged[k] = v;
      }
      return merged as unknown as OrderSummary;
    };

    const map = new Map<string, OrderSummary>();
    for (const o of serverOrders) {
      map.set(o.orderId, o);
    }
    for (const o of firestoreOrders) {
      const existing = map.get(o.orderId);
      if (!existing) {
        map.set(o.orderId, o);
      } else if (getFreshnessMs(existing) > getFreshnessMs(o)) {
        map.set(o.orderId, mergeDefined(o, existing));
      } else {
        map.set(o.orderId, mergeDefined(existing, o));
      }
    }
    return Array.from(map.values()).sort(
      (a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime()
    );
  }, [serverOrders, firestoreOrders]);

  const activityLogs = useMemo(() => {
    const map = new Map<string, ActivityRecord>();
    for (const r of serverActivityLogs) {
      map.set(r.activityId, r);
    }
    for (const r of firestoreActivityLogs) {
      map.set(r.activityId, r);
    }
    return Array.from(map.values()).sort(
      (a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime()
    );
  }, [serverActivityLogs, firestoreActivityLogs]);

  // Real-time Firestore admin subscriptions when signed in as verified Firebase Admin
  useEffect(() => {
    if (!adminToken || !isFirebaseAdmin) {
      setFirestoreOrders([]);
      setFirestoreActivityLogs([]);
      setHasLoadedAdminCloudOrders(false);
      autoSyncedOrderIdsRef.current.clear();
      return;
    }

    setHasLoadedAdminCloudOrders(false);
    const unsubOrders = subscribeAllOrdersForAdmin((cloudOrders) => {
      setFirestoreOrders(cloudOrders);
      setHasLoadedAdminCloudOrders(true);
    });
    const unsubLogs = subscribeAllActivityLogsForAdmin((cloudLogs) => {
      setFirestoreActivityLogs(cloudLogs);
    });

    return () => {
      unsubOrders();
      unsubLogs();
    };
  }, [adminToken, isFirebaseAdmin]);

  // Automatically persist any customer orders recorded on server that are missing from Firebase Firestore
  useEffect(() => {
    if (
      !adminToken ||
      !isFirebaseAdmin ||
      !firebaseUser ||
      !hasLoadedAdminCloudOrders ||
      isClearingDataRef.current ||
      serverOrders.length === 0
    ) {
      return;
    }

    const cloudIds = new Set(firestoreOrders.map((o) => o.orderId));
    const missing = serverOrders.filter(
      (o) => !cloudIds.has(o.orderId) && !autoSyncedOrderIdsRef.current.has(o.orderId)
    );
    if (missing.length === 0) return;

    let cancelled = false;
    void (async () => {
      for (const order of missing) {
        if (cancelled || isClearingDataRef.current) return;
        autoSyncedOrderIdsRef.current.add(order.orderId);
        try {
          await saveOrderToFirestore(order, order.userId || firebaseUser.uid, { createOnly: true });
        } catch {
          // Allow retry on manual backup if transient failure occurred
          autoSyncedOrderIdsRef.current.delete(order.orderId);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    adminToken,
    isFirebaseAdmin,
    firebaseUser,
    hasLoadedAdminCloudOrders,
    serverOrders,
    firestoreOrders,
  ]);

  const loadAdminStoreData = useCallback(
    async (options?: { silent?: boolean }) => {
      if (!adminToken || isClearingDataRef.current) return;
      if (!options?.silent) setIsLoadingStore(true);
      try {
        const data = await fetchAdminStore(adminToken);
        if (isClearingDataRef.current) return;
        setServerOrders(data.orders);
        setServerActivityLogs(data.activityLogs);
        setSheetWebhookUrl(data.sheetWebhookUrl);
        setWebhookInput((prev) => (prev ? prev : data.sheetWebhookUrl));
        setEmailConfig(data.emailConfig);
        setRazorpayConfig(data.razorpayConfig);
        if (data.emailConfig.adminNotifyEmail) {
          setOwnerEmailInput((prev) => (prev ? prev : data.emailConfig.adminNotifyEmail || ""));
        }
      } catch (err: any) {
        if (!options?.silent) {
          setErrorMsg(err?.message || "Failed to load admin records.");
        }
      } finally {
        if (!options?.silent) setIsLoadingStore(false);
      }
    },
    [adminToken]
  );

  const syncRazorpayPaymentUpdates = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      if (!adminToken || isCheckingPaymentsRef.current || isClearingDataRef.current) return;

      isCheckingPaymentsRef.current = true;
      if (!silent) {
        setIsSyncingPayments(true);
        setErrorMsg("");
      }

      try {
        const res = await fetch("/api/payments/razorpay/sync-statuses", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${adminToken}`,
          },
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          if (!silent) {
            throw new Error(data.error || "Failed to refresh Razorpay payment statuses.");
          }
          return;
        }
        if (!isClearingDataRef.current) {
          if (Array.isArray(data.orders)) {
            setServerOrders(data.orders);
            if (isFirebaseAdmin && (Number(data.updatedCount || 0) > 0 || Number(data.importedCount || 0) > 0)) {
              for (const o of data.orders as OrderSummary[]) {
                if (o.paymentStatus) {
                  void updateOrderInFirestore(
                    o.orderId,
                    {
                      paymentStatus: o.paymentStatus,
                      paymentMethod: o.paymentMethod,
                    },
                    o
                  ).catch(() => {});
                }
              }
            }
          }
          if (Array.isArray(data.activityLogs)) {
            setServerActivityLogs(data.activityLogs);
          }
        }
        if (!silent) {
          const imported = Number(data.importedCount || 0);
          const updated = Number(data.updatedCount || 0);
          const blockedRisk = Number(data.blockedRiskCount || 0);
          if (imported > 0 || updated > 0) {
            setStatusMsg(
              `Synced Razorpay: ${imported} new paid order(s) recorded and ${updated} payment status(es) updated.`
            );
            setErrorMsg("");
          } else if (blockedRisk > 0) {
            setStatusMsg("");
            setErrorMsg(
              `Razorpay blocked ${blockedRisk} recent live payment attempt(s) (${data.lastBlockedReason || "website does not match registered website(s)"}). Add ${window.location.origin} under Account & Settings → Business Website Details in your Razorpay Dashboard.`
            );
          } else {
            setStatusMsg("Checked Razorpay — all payment statuses are up to date.");
            setErrorMsg("");
          }
        }
      } catch (err: any) {
        if (!silent) {
          setErrorMsg(err?.message || "Unable to refresh Razorpay payment statuses.");
        }
      } finally {
        isCheckingPaymentsRef.current = false;
        if (!silent) {
          setIsSyncingPayments(false);
        }
      }
    },
    [adminToken, isFirebaseAdmin]
  );

  // Load server store data + reconcile live Razorpay payments immediately on Admin login and every 20s
  useEffect(() => {
    if (!adminToken) {
      setServerOrders([]);
      setServerActivityLogs([]);
      return;
    }
    void loadAdminStoreData().then(() => {
      void syncRazorpayPaymentUpdates({ silent: true });
    });
    const timer = window.setInterval(() => {
      void loadAdminStoreData({ silent: true });
      void syncRazorpayPaymentUpdates({ silent: true });
    }, 20000);
    return () => window.clearInterval(timer);
  }, [adminToken, loadAdminStoreData, syncRazorpayPaymentUpdates]);

  const handleConfirmClearTestData = async () => {
    if (!adminToken) return;
    const knownOrderIds = allOrders.map((o) => o.orderId);
    const knownLogIds = activityLogs.map((l) => l.activityId);

    isClearingDataRef.current = true;
    setIsClearingData(true);
    setErrorMsg("");
    setStatusMsg("");

    // Block auto-sync from ever re-inserting any of these orders during clearing
    for (const id of knownOrderIds) {
      autoSyncedOrderIdsRef.current.add(id);
    }

    try {
      // 1. Wipe server-side store FIRST so no refresh/poll can re-fetch old orders
      const serverResult = await clearAllAdminTestData(adminToken);

      // 2. Wipe browser cache & React state BEFORE deleting from Firestore so neither
      //    AdminPortal nor StoreContext auto-sync can resurrect deleted orders
      clearLocalOrderCache();
      setServerOrders([]);
      setServerActivityLogs([]);
      setInspectOrder(null);
      setDraftStatusByOrderId({});

      // 3. Delete all orders and activity logs directly from Firebase Firestore server
      let cloudOrders = 0;
      let cloudLogs = 0;
      let failedCloudOrders = 0;
      let failedCloudLogs = 0;
      if (isFirebaseAdmin) {
        const cloudResult = await clearAllOrdersAndLogsFromFirestore({
          knownOrderIds,
          knownLogIds,
        });
        cloudOrders = cloudResult.deletedOrders;
        cloudLogs = cloudResult.deletedLogs;
        failedCloudOrders = cloudResult.failedOrders;
        failedCloudLogs = cloudResult.failedLogs;
      }

      if (failedCloudOrders === 0) {
        setFirestoreOrders([]);
      }
      if (failedCloudLogs === 0) {
        setFirestoreActivityLogs([]);
      }
      setConfirmClearData(false);

      const totalOrdersRemoved = Math.max(serverResult.clearedOrders, cloudOrders);
      const totalLogsRemoved = Math.max(serverResult.clearedLogs, cloudLogs);

      if (failedCloudOrders > 0 || failedCloudLogs > 0) {
        setErrorMsg(
          `Cleared server data, but ${failedCloudOrders} Firestore order(s) and ${failedCloudLogs} log(s) could not be deleted. Ensure you are signed in with ${BOOTSTRAPPED_ADMIN_EMAIL} and try again.`
        );
      } else {
        autoSyncedOrderIdsRef.current.clear();
        setStatusMsg(
          isFirebaseAdmin
            ? `Cleared ${totalOrdersRemoved} order(s) and ${totalLogsRemoved} activity log(s) from both Firebase Firestore and the server. Customer Orders and Total Revenue are now reset to 0.`
            : `Cleared local server orders (${serverResult.clearedOrders}) and logs (${serverResult.clearedLogs}). Sign in with your Admin Google account (${BOOTSTRAPPED_ADMIN_EMAIL}) and click Clear Test Data again if any cloud Firestore orders remain.`
        );
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to clear test orders and activity logs.");
    } finally {
      isClearingDataRef.current = false;
      setIsClearingData(false);
      void refreshOrders();
    }
  };

  const handleDeleteSingleOrder = async (order: OrderSummary) => {
    if (!adminToken) return;
    isClearingDataRef.current = true;
    setDeletingOrderId(order.orderId);
    setErrorMsg("");
    setStatusMsg("");
    autoSyncedOrderIdsRef.current.add(order.orderId);

    try {
      // 1. Delete from server store first so polls cannot re-introduce it
      await deleteAdminOrder(adminToken, order.orderId);

      // 2. Remove from browser cache and local React state before Firestore delete
      clearLocalOrderCache(order.orderId);
      setServerOrders((prev) => prev.filter((o) => o.orderId !== order.orderId));
      setServerActivityLogs((prev) => prev.filter((l) => l.orderId !== order.orderId));
      setInspectOrder((prev) => (prev?.orderId === order.orderId ? null : prev));

      // 3. Delete from Firebase Firestore if signed in as verified Admin
      if (isFirebaseAdmin) {
        await deleteOrderFromFirestore(order.orderId);
        setFirestoreOrders((prev) => prev.filter((o) => o.orderId !== order.orderId));
      }

      setConfirmDeleteOrder(null);
      setStatusMsg(
        `Deleted order ${order.orderId} (${order.buyerName}, ${formatCurrency(order.totalCents)}). Total Orders and Total Revenue have been updated.`
      );
    } catch (err: any) {
      autoSyncedOrderIdsRef.current.delete(order.orderId);
      setErrorMsg(err?.message || `Failed to delete order ${order.orderId}.`);
    } finally {
      isClearingDataRef.current = false;
      setDeletingOrderId(null);
      void refreshOrders();
    }
  };

  const handleAdminAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError("");

    if (needsAdminSetup) {
      if (loginPassword.length < 8) {
        setLoginError("Please choose a password with at least 8 characters.");
        return;
      }
      if (loginPassword !== confirmPassword) {
        setLoginError("Passwords do not match.");
        return;
      }
    }

    setIsLoggingIn(true);
    try {
      const endpoint = needsAdminSetup ? "/api/admin/setup" : "/api/admin/login";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          adminId: loginId.trim(),
          password: loginPassword,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) {
        if (data.needsSetup) {
          setNeedsAdminSetup(true);
        }
        throw new Error(data.error || "Invalid Admin ID or Password.");
      }

      setAdminToken(data.token);
      setAdminIdDisplay(data.adminId || loginId.trim());
      setNeedsAdminSetup(false);
      setLoginPassword("");
      setConfirmPassword("");
    } catch (err: any) {
      setLoginError(err?.message || "Unable to sign in to Admin Portal.");
    } finally {
      setIsLoggingIn(false);
    }
  };

  const handleAdminLogout = async () => {
    try {
      if (adminToken) {
        await fetch("/api/admin/logout", {
          method: "POST",
          headers: { Authorization: `Bearer ${adminToken}` },
        });
      }
    } catch {
      // Ignore network errors on logout
    } finally {
      setAdminToken(null);
      setAdminIdDisplay("");
    }
  };

  const handleSaveOrderStatus = async (
    order: OrderSummary,
    chosenStatus: string,
    statusNote?: string
  ) => {
    if (!adminToken || updatingOrderId) return;
    const cleanStatus = chosenStatus.trim().toUpperCase();
    if (!cleanStatus) return;

    setUpdatingOrderId(order.orderId);
    setErrorMsg("");
    try {
      const updated = await updateAdminOrderStatus(
        adminToken,
        order.orderId,
        cleanStatus,
        statusNote,
        order
      );
      setServerOrders((prev) => [updated, ...prev.filter((o) => o.orderId !== updated.orderId)]);
      setDraftStatusByOrderId((prev) => {
        const next = { ...prev };
        delete next[order.orderId];
        return next;
      });

      let syncedToCloud = false;
      if (isFirebaseAdmin) {
        try {
          await updateOrderInFirestore(
            updated.orderId,
            {
              fulfillmentStatus: cleanStatus,
              statusNote: statusNote !== undefined ? statusNote : updated.statusNote,
            },
            updated
          );
          syncedToCloud = true;
        } catch (cloudErr: any) {
          setErrorMsg(
            cloudErr?.message ||
              "Order status saved on server, but live Firebase cloud sync failed. Please retry."
          );
        }
      }

      void refreshOrders();

      setStatusMsg(
        syncedToCloud
          ? `Updated ${order.orderId} status to "${cleanStatus}" and synced live to the customer Order Tracker.`
          : isFirebaseAdmin
          ? `Updated ${order.orderId} status to "${cleanStatus}" on server.`
          : `Updated ${order.orderId} status to "${cleanStatus}". Sign in with Admin Google above to push live tracker updates across customer devices.`
      );
    } catch (err: any) {
      if (isFirebaseAdmin) {
        try {
          await updateOrderInFirestore(
            order.orderId,
            {
              fulfillmentStatus: cleanStatus,
              statusNote: statusNote !== undefined ? statusNote : order.statusNote,
            },
            order
          );
          setDraftStatusByOrderId((prev) => {
            const next = { ...prev };
            delete next[order.orderId];
            return next;
          });
          void refreshOrders();
          setStatusMsg(
            `Updated ${order.orderId} status to "${cleanStatus}" in Firebase Firestore (live customer tracker updated).`
          );
          return;
        } catch {
          // Fall through to error message
        }
      }
      setErrorMsg(err?.message || "Failed to update order status.");
    } finally {
      setUpdatingOrderId(null);
    }
  };

  const deliverStatusMailUsingBestChannel = async (
    order: OrderSummary,
    cleanStatus: string,
    cleanNote: string,
    result: {
      order: OrderSummary;
      sent: boolean;
      subject: string;
      textBody: string;
      htmlBody?: string;
      reason?: string;
    },
    activeGmailToken: string | null
  ) => {
    if (!adminToken) return;

    if (result.sent) {
      setServerOrders((prev) => [
        result.order,
        ...prev.filter((o) => o.orderId !== result.order.orderId),
      ]);
      if (isFirebaseAdmin) {
        await updateOrderInFirestore(
          result.order.orderId,
          {
            fulfillmentStatus: cleanStatus,
            statusNote: cleanNote,
            lastEmailedStatus: result.order.lastEmailedStatus,
            lastEmailedAtIso: result.order.lastEmailedAtIso,
          },
          result.order
        ).catch(() => {});
      }
      void refreshOrders();
      setStatusMsg(
        `Updated ${result.order.orderId} to "${cleanStatus}" and mailed status update to ${result.order.buyerEmail}.`
      );
      return;
    }

    if (activeGmailToken) {
      await sendEmailViaGmailApi({
        accessToken: activeGmailToken,
        to: result.order.buyerEmail,
        subject: result.subject,
        textBody: result.textBody,
        htmlBody: result.htmlBody,
      });

      const marked = await markAdminOrderEmailed(
        adminToken,
        result.order.orderId,
        cleanStatus,
        result.order
      );
      setServerOrders((prev) => [marked, ...prev.filter((o) => o.orderId !== marked.orderId)]);
      if (isFirebaseAdmin) {
        await updateOrderInFirestore(
          marked.orderId,
          {
            fulfillmentStatus: cleanStatus,
            statusNote: cleanNote,
            lastEmailedStatus: marked.lastEmailedStatus,
            lastEmailedAtIso: marked.lastEmailedAtIso,
          },
          marked
        ).catch(() => {});
      }
      void refreshOrders();
      setStatusMsg(
        `Status email (${cleanStatus}) sent directly via Gmail to ${marked.buyerEmail} for ${marked.orderId}.`
      );
      return;
    }

    setServerOrders((prev) => [
      result.order,
      ...prev.filter((o) => o.orderId !== result.order.orderId),
    ]);
    if (isFirebaseAdmin) {
      await updateOrderInFirestore(
        result.order.orderId,
        {
          fulfillmentStatus: cleanStatus,
          statusNote: cleanNote,
        },
        result.order
      ).catch(() => {});
    }
    void refreshOrders();
    setGmailFallback({
      order: result.order,
      status: cleanStatus,
      subject: result.subject,
      textBody: result.textBody,
      htmlBody: result.htmlBody,
      reason: result.reason,
    });
    setStatusMsg(
      `Saved status "${cleanStatus}" for ${result.order.orderId}. Connect Gmail or click Open in Gmail to send.`
    );
  };

  const handleConfirmComposeAndSendStatusMail = async () => {
    if (!composeStatusMail || !adminToken || isSendingEmails) return;
    const { order, status, statusNote } = composeStatusMail;
    const cleanStatus = status.trim().toUpperCase() || "CONFIRMED";
    const cleanNote = statusNote.trim();

    setIsSendingEmails(true);
    setSendingEmailOrderId(order.orderId);
    setErrorMsg("");
    setStatusMsg("");

    try {
      // If server SMTP/Resend isn't configured and Gmail isn't connected yet, connect Gmail right inside this click gesture
      let activeToken = gmailAccessToken;
      if (!emailConfig.configured && !activeToken) {
        activeToken = await handleConnectGmail();
        if (!activeToken) {
          return;
        }
      }

      setComposeStatusMail(null);

      const result = await sendAdminOrderStatusEmail(
        adminToken,
        order.orderId,
        cleanStatus,
        cleanNote,
        order
      );
      setDraftStatusByOrderId((prev) => ({ ...prev, [order.orderId]: cleanStatus }));
      await deliverStatusMailUsingBestChannel(order, cleanStatus, cleanNote, result, activeToken);
    } catch (err: any) {
      setErrorMsg(err?.message || `Failed to send order status email to ${order.buyerEmail}.`);
    } finally {
      setSendingEmailOrderId(null);
      setIsSendingEmails(false);
    }
  };

  const handleSelectExistingOrderInQuickMailer = (orderId: string) => {
    setQuickOrderSelect(orderId);
    const match = allOrders.find((o) => o.orderId === orderId);
    if (!match) {
      setQuickOrderId("");
      return;
    }
    setQuickOrderId(match.orderId);
    setQuickBuyerName(match.buyerName);
    setQuickBuyerEmail(match.buyerEmail);
    setQuickBookSummary(match.bookSummary);
    setQuickShippingAddress(match.shippingAddress);
    setQuickTotalRupees(String(Math.round(match.totalCents / 100)));
    setQuickStatus((match.fulfillmentStatus || "CONFIRMED").toUpperCase());
    setQuickStatusNote(match.statusNote || "");
  };

  const handleQuickMailSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken || isSendingQuickMail) return;
    const email = quickBuyerEmail.trim();
    if (!email || !email.includes("@")) {
      setErrorMsg("Please enter a valid customer email address.");
      return;
    }
    setErrorMsg("");
    setConfirmQuickMail({
      orderId: quickOrderId.trim() || undefined,
      buyerName: quickBuyerName.trim() || "Reader",
      buyerEmail: email,
      bookSummary: quickBookSummary.trim() || "DHRUV TARA x1",
      shippingAddress: quickShippingAddress.trim() || "Address on file",
      totalRupees: Number(quickTotalRupees) || 1,
      orderStatus: quickStatus.trim().toUpperCase() || "CONFIRMED",
      statusNote: quickStatusNote.trim(),
      saveToOrders: quickSaveToOrders,
    });
  };

  const handleExecuteConfirmedQuickMail = async () => {
    if (!confirmQuickMail || !adminToken || isSendingQuickMail) return;
    const payload = confirmQuickMail;

    setIsSendingQuickMail(true);
    setErrorMsg("");
    setStatusMsg("");

    try {
      let activeToken = gmailAccessToken;
      if (!emailConfig.configured && !activeToken) {
        activeToken = await handleConnectGmail();
        if (!activeToken) {
          return;
        }
      }

      setConfirmQuickMail(null);

      const result = await sendAdminDirectOrderStatusEmail(adminToken, payload);

      if (payload.saveToOrders && result.order) {
        if (isFirebaseAdmin && firebaseUser) {
          const existsInCloud = firestoreOrders.some((o) => o.orderId === result.order.orderId);
          if (!existsInCloud) {
            await saveOrderToFirestore(
              result.order,
              result.order.userId || firebaseUser.uid
            ).catch(() => {});
          }
        }
      }

      await deliverStatusMailUsingBestChannel(
        result.order,
        payload.orderStatus,
        payload.statusNote,
        result,
        activeToken
      );

      setQuickOrderSelect("");
      setQuickOrderId("");
      setQuickStatusNote("");
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to send order status email.");
    } finally {
      setIsSendingQuickMail(false);
    }
  };

  const handleRequestBulkMailPending = () => {
    const pending = allOrders.filter((o) => {
      const cur = (o.fulfillmentStatus || "CONFIRMED").trim().toUpperCase();
      const emailed = (o.lastEmailedStatus || "").trim().toUpperCase();
      return Boolean(o.buyerEmail && o.buyerEmail.includes("@")) && (!emailed || emailed !== cur);
    });
    if (pending.length === 0) {
      setStatusMsg("All orders have already been emailed for their current status.");
      return;
    }
    setConfirmBulkMail(pending);
  };

  const handleConfirmBulkMailPending = async () => {
    if (!adminToken || !confirmBulkMail || isBulkMailing) return;
    const targets = confirmBulkMail;
    setIsBulkMailing(true);
    setErrorMsg("");
    setStatusMsg("");
    try {
      if (emailConfig.configured) {
        setConfirmBulkMail(null);
        const result = await mailAllPendingOrders(adminToken);
        if (Array.isArray(result.orders)) {
          setServerOrders(result.orders);
          if (isFirebaseAdmin) {
            for (const o of result.orders) {
              void updateOrderInFirestore(
                o.orderId,
                {
                  lastEmailedStatus: o.lastEmailedStatus,
                  lastEmailedAtIso: o.lastEmailedAtIso,
                },
                o
              ).catch(() => {});
            }
          }
        }
        if (result.failures.length > 0) {
          setErrorMsg(
            `Sent ${result.sentCount}/${result.totalPending}. Failures: ${result.failures.join(" | ")}`
          );
        } else {
          setStatusMsg(
            `Successfully emailed status updates to ${result.sentCount} customer(s).`
          );
        }
        return;
      }

      let activeToken = gmailAccessToken;
      if (!activeToken) {
        activeToken = await handleConnectGmail();
        if (!activeToken) return;
      }
      setConfirmBulkMail(null);

      let sentCount = 0;
      const failures: string[] = [];
      for (const order of targets) {
        const curStatus = (order.fulfillmentStatus || "CONFIRMED").trim().toUpperCase();
        try {
          const prepared = await sendAdminOrderStatusEmail(
            adminToken,
            order.orderId,
            curStatus,
            order.statusNote || "",
            order
          );
          await sendEmailViaGmailApi({
            accessToken: activeToken,
            to: prepared.order.buyerEmail,
            subject: prepared.subject,
            textBody: prepared.textBody,
            htmlBody: prepared.htmlBody,
          });
          const marked = await markAdminOrderEmailed(
            adminToken,
            prepared.order.orderId,
            curStatus,
            prepared.order
          );
          setServerOrders((prev) => [marked, ...prev.filter((o) => o.orderId !== marked.orderId)]);
          if (isFirebaseAdmin) {
            void updateOrderInFirestore(
              marked.orderId,
              {
                lastEmailedStatus: marked.lastEmailedStatus,
                lastEmailedAtIso: marked.lastEmailedAtIso,
              },
              marked
            ).catch(() => {});
          }
          sentCount += 1;
        } catch (err: any) {
          failures.push(`${order.buyerEmail} (${order.orderId}): ${err?.message || "Failed"}`);
        }
      }

      if (failures.length > 0) {
        setErrorMsg(`Sent ${sentCount}/${targets.length} via Gmail. Failures: ${failures.join(" | ")}`);
      } else {
        setStatusMsg(`Successfully sent ${sentCount} order status email(s) via Gmail.`);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Bulk email send failed.");
    } finally {
      setIsBulkMailing(false);
    }
  };

  const handleSendFallbackViaGmailNow = async () => {
    if (!gmailFallback || !adminToken || isSendingPreviewViaGmail) return;
    setIsSendingPreviewViaGmail(true);
    setErrorMsg("");
    try {
      let activeToken = gmailAccessToken;
      if (!activeToken) {
        activeToken = await handleConnectGmail();
        if (!activeToken) return;
      }
      await sendEmailViaGmailApi({
        accessToken: activeToken,
        to: gmailFallback.order.buyerEmail,
        subject: gmailFallback.subject,
        textBody: gmailFallback.textBody,
        htmlBody: gmailFallback.htmlBody,
      });
      const updated = await markAdminOrderEmailed(
        adminToken,
        gmailFallback.order.orderId,
        gmailFallback.status,
        gmailFallback.order
      );
      setServerOrders((prev) => [updated, ...prev.filter((o) => o.orderId !== updated.orderId)]);
      if (isFirebaseAdmin) {
        void updateOrderInFirestore(
          updated.orderId,
          {
            lastEmailedStatus: updated.lastEmailedStatus,
            lastEmailedAtIso: updated.lastEmailedAtIso,
          },
          updated
        ).catch(() => {});
      }
      setStatusMsg(
        `Sent order status email (${gmailFallback.status}) via Gmail to ${gmailFallback.order.buyerEmail}.`
      );
      setGmailFallback(null);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to send email via Gmail.");
    } finally {
      setIsSendingPreviewViaGmail(false);
    }
  };

  const handleMarkFallbackMailed = async () => {
    if (!gmailFallback || !adminToken) return;
    try {
      const updated = await markAdminOrderEmailed(
        adminToken,
        gmailFallback.order.orderId,
        gmailFallback.status,
        gmailFallback.order
      );
      setServerOrders((prev) => [updated, ...prev.filter((o) => o.orderId !== updated.orderId)]);
      if (isFirebaseAdmin) {
        void updateOrderInFirestore(
          updated.orderId,
          {
            lastEmailedStatus: updated.lastEmailedStatus,
            lastEmailedAtIso: updated.lastEmailedAtIso,
          },
          updated
        ).catch(() => {});
      }
      setStatusMsg(
        `Marked ${gmailFallback.order.orderId} as emailed (${gmailFallback.status}) to ${gmailFallback.order.buyerEmail}.`
      );
      setGmailFallback(null);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to mark order as emailed.");
    }
  };

  const handleCopyFallbackBody = async () => {
    if (!gmailFallback) return;
    try {
      await navigator.clipboard.writeText(
        `Subject: ${gmailFallback.subject}\n\n${gmailFallback.textBody}`
      );
      setCopiedFallbackBody(true);
      setTimeout(() => setCopiedFallbackBody(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleSaveWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken) return;
    setIsWebhookWorking(true);
    setErrorMsg("");
    setStatusMsg("");
    try {
      const saved = await saveAdminSheetWebhook(adminToken, webhookInput.trim());
      setSheetWebhookUrl(saved);
      setWebhookInput(saved);
      setStatusMsg(
        saved
          ? "Saved Google Sheet Apps Script webhook URL. New & updated orders will push automatically."
          : "Removed Google Sheet webhook URL."
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to save webhook URL.");
    } finally {
      setIsWebhookWorking(false);
    }
  };

  const handleSaveOwnerEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!adminToken || isSavingOwnerEmail) return;
    setIsSavingOwnerEmail(true);
    setErrorMsg("");
    setStatusMsg("");
    try {
      const saved = await saveAdminNotifyEmail(adminToken, ownerEmailInput.trim());
      setEmailConfig((prev) => ({
        ...prev,
        adminNotifyEmail: saved.adminNotifyEmail,
        adminNotifyEmailSource: saved.adminNotifyEmailSource,
      }));
      setOwnerEmailInput(saved.adminNotifyEmail);
      setStatusMsg(
        saved.adminNotifyEmail
          ? `Owner order alert email saved: ${saved.adminNotifyEmail}. Every verified paid order's full details will be emailed here automatically.`
          : "Cleared custom owner alert email."
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to save owner notification email.");
    } finally {
      setIsSavingOwnerEmail(false);
    }
  };

  const handleSendTestOwnerAlert = async () => {
    if (!adminToken || isSendingTestAlert) return;
    setIsSendingTestAlert(true);
    setErrorMsg("");
    setStatusMsg("");
    try {
      const targetEmail = ownerEmailInput.trim() || emailConfig.adminNotifyEmail || "";
      if (ownerEmailInput.trim() && ownerEmailInput.trim() !== emailConfig.adminNotifyEmail) {
        const saved = await saveAdminNotifyEmail(adminToken, ownerEmailInput.trim());
        setEmailConfig((prev) => ({
          ...prev,
          adminNotifyEmail: saved.adminNotifyEmail,
          adminNotifyEmailSource: saved.adminNotifyEmailSource,
        }));
      }
      const result = await sendTestAdminOrderAlert(adminToken, targetEmail || undefined);
      if (result.sent) {
        setStatusMsg(
          `Test paid-order details email delivered to ${result.recipient}! Check your inbox.`
        );
      } else {
        setOwnerAlertPreview({
          recipient: result.recipient || targetEmail || gmailConnectedEmail || "your email",
          subject: result.subject,
          textBody: result.textBody,
          htmlBody: result.htmlBody,
          reason: result.reason,
        });
        setStatusMsg(
          "Preview generated below. You can send it immediately via Gmail or add SMTP secrets for automated background alerts."
        );
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to send test order notification email.");
    } finally {
      setIsSendingTestAlert(false);
    }
  };

  const handleMailOrderDetailsToOwner = async (order: OrderSummary) => {
    if (!adminToken || isMailingOwnerOrderId) return;
    setIsMailingOwnerOrderId(order.orderId);
    setErrorMsg("");
    setStatusMsg("");
    try {
      const result = await sendOrderDetailsToAdmin(adminToken, order.orderId, order);
      if (result.order) {
        setServerOrders((prev) => [
          result.order!,
          ...prev.filter((o) => o.orderId !== result.order!.orderId),
        ]);
        if (isFirebaseAdmin) {
          void updateOrderInFirestore(
            result.order.orderId,
            {
              adminNotifiedEmail: result.order.adminNotifiedEmail,
              adminNotifiedAtIso: result.order.adminNotifiedAtIso,
            },
            result.order
          ).catch(() => {});
        }
        if (inspectOrder?.orderId === result.order.orderId) {
          setInspectOrder(result.order);
        }
      }
      if (result.sent) {
        setStatusMsg(
          `Full itemized order details for ${order.orderId} sent to ${result.recipient}.`
        );
      } else {
        setOwnerAlertPreview({
          recipient:
            result.recipient ||
            emailConfig.adminNotifyEmail ||
            gmailConnectedEmail ||
            BOOTSTRAPPED_ADMIN_EMAIL,
          subject: result.subject,
          textBody: result.textBody,
          htmlBody: result.htmlBody,
          reason: result.reason,
          orderId: order.orderId,
        });
      }
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to email order details to owner.");
    } finally {
      setIsMailingOwnerOrderId(null);
    }
  };

  const handleSendOwnerPreviewViaGmail = async () => {
    if (!ownerAlertPreview || isSendingPreviewViaGmail) return;
    setIsSendingPreviewViaGmail(true);
    setErrorMsg("");
    try {
      let activeToken = gmailAccessToken;
      if (!activeToken) {
        activeToken = await handleConnectGmail();
        if (!activeToken) return;
      }
      const recipient =
        ownerAlertPreview.recipient && ownerAlertPreview.recipient.includes("@")
          ? ownerAlertPreview.recipient
          : gmailConnectedEmail || BOOTSTRAPPED_ADMIN_EMAIL;
      await sendEmailViaGmailApi({
        accessToken: activeToken,
        to: recipient,
        subject: ownerAlertPreview.subject,
        textBody: ownerAlertPreview.textBody,
        htmlBody: ownerAlertPreview.htmlBody,
      });
      if (ownerAlertPreview.orderId && isFirebaseAdmin) {
        void updateOrderInFirestore(ownerAlertPreview.orderId, {
          adminNotifiedEmail: recipient,
          adminNotifiedAtIso: new Date().toISOString(),
        }).catch(() => {});
      }
      setStatusMsg(`Order details email sent directly via Gmail to ${recipient}.`);
      setOwnerAlertPreview(null);
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to send owner alert email via Gmail.");
    } finally {
      setIsSendingPreviewViaGmail(false);
    }
  };

  const formatOrderFullDetailsText = (order: OrderSummary): string => {
    const itemsText =
      order.items && order.items.length > 0
        ? order.items
            .map(
              (item, idx) =>
                `${idx + 1}. ${item.title} — Qty: ${item.quantity} × ${formatCurrency(
                  item.unitPriceCents
                )} = ${formatCurrency(item.subtotalCents)}`
            )
            .join("\n")
        : `1. ${order.bookSummary} — Qty: ${order.totalItems} = ${formatCurrency(
            order.totalCents
          )}`;

    return [
      `ORDER DETAILS — ${order.orderId}`,
      `Placed At: ${new Date(order.createdAtIso).toLocaleString()}`,
      `Order Status: ${(order.fulfillmentStatus || "CONFIRMED").toUpperCase()}`,
      `Payment Status: ${(order.paymentStatus || "PAID").toUpperCase()}`,
      order.paymentMethod ? `Payment Method: ${order.paymentMethod.toUpperCase()}` : "",
      order.razorpayPaymentId ? `Razorpay Payment ID: ${order.razorpayPaymentId}` : "",
      order.razorpayOrderId ? `Razorpay Order ID: ${order.razorpayOrderId}` : "",
      "",
      `Customer Name: ${order.buyerName}`,
      `Customer Email: ${order.buyerEmail}`,
      `Mobile Number: ${order.buyerPhone || "Not provided"}`,
      `Shipping Address: ${order.shippingAddress}`,
      "",
      "Items Ordered:",
      itemsText,
      `Grand Total Paid: ${formatCurrency(order.totalCents)}`,
      order.statusNote ? `Note: ${order.statusNote}` : "",
    ]
      .filter(Boolean)
      .join("\n");
  };

  const handleCopyFullOrderDetails = async (order: OrderSummary) => {
    try {
      await navigator.clipboard.writeText(formatOrderFullDetailsText(order));
      setCopiedOrderId(order.orderId);
      setTimeout(() => setCopiedOrderId(null), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleSyncServerOrdersToFirestore = async () => {
    if (!isFirebaseAdmin || !firebaseUser || isSyncingToFirestore) return;
    setIsSyncingToFirestore(true);
    setErrorMsg("");
    setStatusMsg("");
    try {
      const cloudIds = new Set(firestoreOrders.map((o) => o.orderId));
      const missing = serverOrders.filter((o) => !cloudIds.has(o.orderId));
      let synced = 0;
      for (const o of missing) {
        await saveOrderToFirestore(o, o.userId || firebaseUser.uid, { createOnly: true });
        synced += 1;
      }
      setStatusMsg(
        synced > 0
          ? `Backed up ${synced} order(s) to Firebase Firestore.`
          : "All orders are already synced with Firebase Firestore."
      );
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to sync orders to Firebase Firestore.");
    } finally {
      setIsSyncingToFirestore(false);
    }
  };

  const handlePushOrdersToWebhook = async () => {
    if (!adminToken || !sheetWebhookUrl) return;
    setIsWebhookWorking(true);
    setErrorMsg("");
    setStatusMsg("");
    try {
      const pushed = await syncAdminOrdersToWebhook(adminToken);
      setStatusMsg(`Pushed ${pushed} ORDER_PLACED record(s) to your Google Sheet webhook.`);
      await loadAdminStoreData({ silent: true });
    } catch (err: any) {
      setErrorMsg(err?.message || "Failed to sync orders to webhook.");
    } finally {
      setIsWebhookWorking(false);
    }
  };

  const totalRevenueCents = useMemo(
    () => allOrders.reduce((sum, order) => sum + order.totalCents, 0),
    [allOrders]
  );

  const pendingEmailCount = useMemo(() => {
    return allOrders.filter((o) => {
      const cur = (o.fulfillmentStatus || "CONFIRMED").trim().toUpperCase();
      const emailed = (o.lastEmailedStatus || "").trim().toUpperCase();
      return !emailed || emailed !== cur;
    }).length;
  }, [allOrders]);

  const filteredLogs = useMemo(() => {
    if (eventFilter === "ALL") return activityLogs;
    return activityLogs.filter((r) => r.eventType === eventFilter);
  }, [activityLogs, eventFilter]);

  if (isCheckingAuthStatus) {
    return (
      <div className="min-h-screen bg-burgundy-950 text-alabaster flex items-center justify-center p-6">
        <div className="flex items-center space-x-3 font-mono text-xs tracking-widest uppercase text-rose-cream">
          <Loader2 size={16} className="animate-spin" />
          <span>Loading Admin Portal...</span>
        </div>
      </div>
    );
  }

  // Gate 1: Single-Person Admin Setup / Sign-In Screen
  if (!adminToken) {
    return (
      <div className="min-h-screen bg-burgundy-950 text-rose-cream flex flex-col items-center justify-center px-6 py-12 relative overflow-hidden">
        <div className="pointer-events-none fixed top-[-15%] left-[-10%] h-[500px] w-[500px] rounded-full bg-burgundy-800/20 blur-[140px]" />

        <div className="relative z-10 w-full max-w-md rounded-sm border border-alabaster/15 bg-[#1C0809]/95 p-8 md:p-10 shadow-2xl">
          <button
            type="button"
            onClick={onExitAdmin}
            className="mb-8 inline-flex items-center space-x-2 font-mono text-[10px] tracking-[0.2em] text-rose-muted uppercase hover:text-alabaster transition-colors"
          >
            <ArrowLeft size={12} />
            <span>Return to Storefront</span>
          </button>

          <div className="mb-8 border-b border-alabaster/10 pb-6">
            <div className="flex items-center space-x-2 text-amber-200/80 mb-2">
              <Lock size={14} />
              <span className="font-mono text-[9px] tracking-[0.25em] uppercase">
                {needsAdminSetup
                  ? "FIRST-TIME ADMIN SETUP // CLAIM ACCESS"
                  : "SINGLE-ADMIN PORTAL // RESTRICTED"}
              </span>
            </div>
            <h1 className="font-serif text-3xl font-light tracking-wide text-alabaster uppercase">
              V Sanjana Admin
            </h1>
            <p className="mt-2 font-sans text-xs font-light leading-relaxed text-rose-cream/70">
              {needsAdminSetup
                ? `Create your administrator password for "${adminIdHint}" to manage customer orders and send order status emails.`
                : "Sign in with your administrator ID and password to manage customer orders and mail order status updates."}
            </p>
          </div>

          <form onSubmit={handleAdminAuthSubmit} className="space-y-5">
            <div>
              <label className="mb-1.5 block font-mono text-[9px] tracking-[0.2em] text-rose-muted uppercase">
                Admin ID
              </label>
              <input
                type="text"
                required
                autoComplete="username"
                value={loginId}
                onChange={(e) => setLoginId(e.target.value)}
                placeholder={adminIdHint}
                className="w-full rounded-sm border border-alabaster/15 bg-burgundy-950 px-4 py-2.5 text-sm text-alabaster placeholder-rose-muted/40 focus:border-alabaster/45 focus:outline-none"
              />
            </div>

            <div>
              <label className="mb-1.5 block font-mono text-[9px] tracking-[0.2em] text-rose-muted uppercase">
                {needsAdminSetup ? "Choose Admin Password (min 8 chars)" : "Password"}
              </label>
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  required
                  minLength={needsAdminSetup ? 8 : 1}
                  autoComplete={needsAdminSetup ? "new-password" : "current-password"}
                  value={loginPassword}
                  onChange={(e) => setLoginPassword(e.target.value)}
                  placeholder={needsAdminSetup ? "Create a strong password" : "Enter Admin Password"}
                  className="w-full rounded-sm border border-alabaster/15 bg-burgundy-950 px-4 py-2.5 pr-10 text-sm text-alabaster placeholder-rose-muted/40 focus:border-alabaster/45 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-rose-muted hover:text-alabaster"
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </div>

            {needsAdminSetup && (
              <div>
                <label className="mb-1.5 block font-mono text-[9px] tracking-[0.2em] text-rose-muted uppercase">
                  Confirm Password
                </label>
                <input
                  type={showPassword ? "text" : "password"}
                  required
                  minLength={8}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter your password"
                  className="w-full rounded-sm border border-alabaster/15 bg-burgundy-950 px-4 py-2.5 text-sm text-alabaster placeholder-rose-muted/40 focus:border-alabaster/45 focus:outline-none"
                />
              </div>
            )}

            {loginError && (
              <div className="rounded-sm border border-red-400/30 bg-red-950/60 px-3.5 py-2.5 text-xs text-red-200">
                {loginError}
              </div>
            )}

            <button
              type="submit"
              disabled={isLoggingIn}
              className="flex w-full items-center justify-center space-x-2 rounded-sm bg-alabaster py-3 font-mono text-[10px] font-semibold tracking-[0.22em] text-burgundy-950 uppercase transition-colors hover:bg-rose-cream disabled:opacity-50"
            >
              {isLoggingIn ? (
                <>
                  <Loader2 size={14} className="animate-spin" />
                  <span>{needsAdminSetup ? "SAVING ADMIN ACCESS..." : "VERIFYING..."}</span>
                </>
              ) : (
                <>
                  <KeyRound size={14} />
                  <span>
                    {needsAdminSetup ? "SET PASSWORD & ENTER PORTAL" : "SIGN IN TO ADMIN PORTAL"}
                  </span>
                </>
              )}
            </button>
          </form>

          <p className="mt-6 text-center font-mono text-[9px] tracking-wider text-rose-muted/70 uppercase">
            Single Active Session Enforced • Configure ADMIN_PASSWORD in Secrets Anytime
          </p>
        </div>
      </div>
    );
  }

  // Gate 2: Authenticated Single-Person Admin Dashboard
  return (
    <div className="min-h-screen bg-burgundy-950 text-rose-cream pb-20">
      {/* Top Admin Bar */}
      <header className="sticky top-0 z-30 border-b border-alabaster/10 bg-[#1C0809]/95 backdrop-blur-md px-6 py-4 md:px-12">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4">
          <div className="flex items-center space-x-4">
            <button
              type="button"
              onClick={onExitAdmin}
              className="inline-flex items-center space-x-2 rounded-sm border border-alabaster/15 px-3 py-1.5 font-mono text-[9px] tracking-[0.18em] text-alabaster uppercase hover:bg-alabaster/10 transition-colors"
            >
              <ArrowLeft size={12} />
              <span>Storefront</span>
            </button>
            <div>
              <div className="flex items-center space-x-2">
                <span className="h-2 w-2 rounded-full bg-emerald-400" />
                <span className="font-mono text-[9px] tracking-[0.22em] text-emerald-300 uppercase">
                  SINGLE-ADMIN SESSION // {adminIdDisplay || adminIdHint}
                </span>
              </div>
              <h1 className="font-serif text-xl text-alabaster tracking-wide uppercase">
                V Sanjana — Orders &amp; Status Mailer
              </h1>
            </div>
          </div>

          <div className="flex items-center space-x-3">
            <button
              type="button"
              onClick={() => setActiveTab("mailer")}
              className="inline-flex items-center space-x-1.5 rounded-sm bg-alabaster px-3.5 py-2 font-mono text-[9px] font-semibold tracking-[0.18em] text-burgundy-950 uppercase hover:bg-rose-cream transition-colors"
            >
              <Send size={11} />
              <span>Mail Order Status</span>
            </button>
            <button
              type="button"
              onClick={() => void loadAdminStoreData()}
              disabled={isLoadingStore}
              className="inline-flex items-center space-x-1.5 rounded-sm border border-alabaster/20 px-3 py-2 font-mono text-[9px] tracking-[0.18em] text-alabaster uppercase hover:bg-alabaster/10 transition-colors disabled:opacity-45"
            >
              <RefreshCw size={11} className={isLoadingStore ? "animate-spin" : ""} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={() => void handleAdminLogout()}
              className="inline-flex items-center space-x-2 rounded-sm border border-red-400/25 bg-red-950/40 px-3.5 py-2 font-mono text-[9px] tracking-[0.18em] text-red-200 uppercase hover:bg-red-900/50 transition-colors"
            >
              <LogOut size={12} />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-6 pt-8 md:px-12 space-y-8">
        {statusMsg && (
          <div className="flex items-center space-x-2 rounded-sm border border-emerald-400/25 bg-emerald-950/50 px-4 py-2.5 text-xs text-emerald-200">
            <CheckCircle2 size={14} className="shrink-0" />
            <span>{statusMsg}</span>
          </div>
        )}

        {errorMsg && (
          <div className="rounded-sm border border-red-400/30 bg-red-950/60 px-4 py-2.5 text-xs text-red-200">
            {errorMsg}
          </div>
        )}

        {/* Firebase Firestore Cloud Database Connection Strip */}
        <section className="rounded-sm border border-amber-300/25 bg-amber-950/20 p-5 shadow-xl">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center space-x-2">
                <Database
                  size={15}
                  className={isFirebaseAdmin ? "text-emerald-300" : "text-amber-300"}
                />
                <span className="font-mono text-[10px] tracking-[0.2em] uppercase text-alabaster">
                  FIREBASE FIRESTORE DATABASE —{" "}
                  {!isAuthReady
                    ? "RESTORING SESSION..."
                    : isFirebaseAdmin
                    ? "CONNECTED (AUTO-SYNC ACTIVE)"
                    : "CONNECT GOOGLE ONCE"}
                </span>
              </div>
              <p className="font-sans text-xs text-rose-cream/80 leading-relaxed">
                {!isAuthReady
                  ? "Checking your saved Google admin session..."
                  : isFirebaseAdmin
                  ? `Connected as ${firebaseUser?.email}. ${firestoreOrders.length} order(s) synced in Firebase Firestore — new customer orders auto-sync automatically.`
                  : firebaseUser
                  ? `Signed in as ${firebaseUser.email}, which is not the store owner admin account (${BOOTSTRAPPED_ADMIN_EMAIL}). Sign in with ${BOOTSTRAPPED_ADMIN_EMAIL} to connect Firestore & Gmail.`
                  : `Sign in once with your Google admin account (${BOOTSTRAPPED_ADMIN_EMAIL}) to stay connected to Firebase Firestore and enable Gmail status emailing.`}
              </p>
              {googleAuthError && (
                <p className="font-sans text-[11px] text-red-200">{googleAuthError}</p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {!isAuthReady ? (
                <span className="inline-flex items-center space-x-2 font-mono text-[10px] tracking-widest text-rose-muted uppercase">
                  <Loader2 size={12} className="animate-spin" />
                  <span>Loading...</span>
                </span>
              ) : isFirebaseAdmin ? (
                <>
                  {serverOrders.some(
                    (so) => !firestoreOrders.some((fo) => fo.orderId === so.orderId)
                  ) && (
                    <button
                      type="button"
                      disabled={isSyncingToFirestore}
                      onClick={() => void handleSyncServerOrdersToFirestore()}
                      className="inline-flex items-center space-x-1.5 rounded-sm bg-alabaster px-3.5 py-2 font-mono text-[9px] font-semibold tracking-[0.16em] text-burgundy-950 uppercase hover:bg-rose-cream disabled:opacity-50"
                    >
                      {isSyncingToFirestore ? (
                        <Loader2 size={11} className="animate-spin" />
                      ) : (
                        <Database size={11} />
                      )}
                      <span>Sync Pending to Firestore</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void signOutAccount()}
                    className="inline-flex items-center space-x-1.5 rounded-sm border border-alabaster/20 px-3 py-2 font-mono text-[9px] tracking-[0.16em] text-rose-cream uppercase hover:bg-alabaster/10"
                  >
                    <span>Switch Google Account</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={isGoogleSigningIn || isConnectingGmail}
                  onClick={() => void handleConnectGmail()}
                  className="inline-flex items-center space-x-2 rounded-sm bg-white px-4 py-2 font-sans text-xs font-medium text-[#1F1F1F] shadow-sm hover:bg-neutral-100 disabled:opacity-50"
                >
                  {isGoogleSigningIn || isConnectingGmail ? (
                    <Loader2 size={13} className="animate-spin text-[#4285F4]" />
                  ) : (
                    <svg viewBox="0 0 48 48" className="h-4 w-4 shrink-0" aria-hidden="true">
                      <path
                        fill="#EA4335"
                        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
                      />
                      <path
                        fill="#4285F4"
                        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
                      />
                      <path
                        fill="#FBBC05"
                        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
                      />
                      <path
                        fill="#34A853"
                        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
                      />
                    </svg>
                  )}
                  <span>Sign in with Google (Database &amp; Gmail)</span>
                </button>
              )}
            </div>
          </div>
        </section>

        {/* Razorpay Live / Test Mode & Test Data Cleanup Strip */}
        <section
          className={`rounded-sm border p-5 shadow-xl ${
            razorpayConfig.mode === "live"
              ? "border-emerald-400/30 bg-emerald-950/25"
              : "border-red-400/35 bg-red-950/25"
          }`}
        >
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center space-x-2">
                {razorpayConfig.mode === "live" ? (
                  <CreditCard size={15} className="text-emerald-300" />
                ) : (
                  <ShieldAlert size={15} className="text-red-300" />
                )}
                <span className="font-mono text-[10px] tracking-[0.2em] uppercase text-alabaster">
                  RAZORPAY PAYMENT GATEWAY —{" "}
                  {razorpayConfig.mode === "live"
                    ? "LIVE MODE ACTIVE (AUTO-CAPTURE ENABLED)"
                    : razorpayConfig.mode === "test"
                    ? "TEST MODE ACTIVE (NO REAL MONEY SETTLED)"
                    : "NOT CONFIGURED"}
                </span>
              </div>
              <p className="font-sans text-xs text-rose-cream/85 leading-relaxed">
                {razorpayConfig.mode === "live"
                  ? "Connected to live Razorpay keys (rzp_live_...) with automatic payment capture enabled. Every verified payment is captured immediately and settles into Sanjana's Razorpay-linked bank account."
                  : razorpayConfig.mode === "test"
                  ? "Your server is still running on Razorpay TEST keys (rzp_test_...), so payments are simulated and money will NOT settle into Sanjana's bank account. Replace RAZORPAY_KEY_ID (rzp_live_...) and RAZORPAY_KEY_SECRET in Settings → Secrets and re-publish the app to receive real payments."
                  : "Set RAZORPAY_KEY_ID (rzp_live_...) and RAZORPAY_KEY_SECRET in Settings → Secrets and re-publish to enable live payments."}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={() => setConfirmClearData(true)}
                disabled={isClearingData || (allOrders.length === 0 && activityLogs.length === 0)}
                className="inline-flex items-center space-x-1.5 rounded-sm border border-red-300/35 bg-red-950/55 px-3.5 py-2 font-mono text-[9px] font-semibold tracking-[0.16em] text-red-100 uppercase hover:bg-red-900/60 transition-colors disabled:opacity-40"
              >
                <Trash2 size={12} />
                <span>Clear All Test Data</span>
              </button>
            </div>
          </div>
        </section>

        {/* Email Delivery Status Banner */}
        <section className="rounded-sm border border-alabaster/15 bg-burgundy-900/45 p-5 shadow-xl space-y-3">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div className="space-y-1">
              <div className="flex items-center space-x-2">
                <Mail
                  size={15}
                  className={
                    emailConfig.configured || gmailAccessToken
                      ? "text-emerald-300"
                      : "text-amber-300"
                  }
                />
                <span className="font-mono text-[10px] tracking-[0.2em] uppercase text-alabaster">
                  CUSTOMER ORDER STATUS EMAILING —{" "}
                  {emailConfig.configured
                    ? `PERMANENT AUTO-SEND ACTIVE (${emailConfig.from})`
                    : gmailAccessToken
                    ? `ADMIN GMAIL CONNECTED (${gmailConnectedEmail || BOOTSTRAPPED_ADMIN_EMAIL})`
                    : `CONNECTED TO ADMIN MAIL (${BOOTSTRAPPED_ADMIN_EMAIL})`}
                </span>
              </div>
              <p className="font-sans text-xs text-rose-cream/80 leading-relaxed">
                {emailConfig.configured
                  ? `Permanently connected server-side via ${emailConfig.provider?.toUpperCase()} (${emailConfig.from}). Emails send automatically without any Google popups even after publishing.`
                  : gmailAccessToken
                  ? `Direct Gmail sending is active as ${gmailConnectedEmail || BOOTSTRAPPED_ADMIN_EMAIL}. Click Mail Status on any order to send formatted updates right to the customer.`
                  : `Bound to ${BOOTSTRAPPED_ADMIN_EMAIL}. For permanent zero-popup emailing across reloads and after publishing, add SMTP_USER (${BOOTSTRAPPED_ADMIN_EMAIL}) and a Gmail App Password (SMTP_PASS) in Settings → Secrets.`}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {pendingEmailCount > 0 && (
                <button
                  type="button"
                  disabled={isBulkMailing}
                  onClick={handleRequestBulkMailPending}
                  className="inline-flex items-center space-x-1.5 rounded-sm bg-alabaster px-4 py-2 font-mono text-[9px] font-semibold tracking-[0.18em] text-burgundy-950 uppercase hover:bg-rose-cream disabled:opacity-50"
                >
                  {isBulkMailing ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Send size={12} />
                  )}
                  <span>Mail All Pending ({pendingEmailCount})</span>
                </button>
              )}
              {!emailConfig.configured && gmailAccessToken && (
                <button
                  type="button"
                  onClick={() => clearGmailAccessToken()}
                  className="inline-flex items-center space-x-1.5 rounded-sm border border-alabaster/20 px-3 py-2 font-mono text-[9px] tracking-[0.16em] text-rose-cream uppercase hover:bg-alabaster/10"
                >
                  <span>Disconnect Gmail</span>
                </button>
              )}
              {!emailConfig.configured && (
                <button
                  type="button"
                  onClick={() => setShowSmtpGuide((prev) => !prev)}
                  className="inline-flex items-center space-x-1.5 rounded-sm border border-amber-300/35 bg-amber-950/40 px-3.5 py-2 font-mono text-[9px] tracking-[0.16em] text-amber-200 uppercase hover:bg-amber-900/50"
                >
                  <span>{showSmtpGuide ? "Hide Permanent Setup" : "Keep Connected Permanently"}</span>
                </button>
              )}
            </div>
          </div>

          {showSmtpGuide && !emailConfig.configured && (
            <div className="rounded-sm border border-alabaster/10 bg-burgundy-950/75 p-4 font-sans text-xs text-rose-cream/85 space-y-2">
              <p className="font-mono text-[10px] tracking-widest text-amber-200 uppercase">
                How to enable automatic Gmail delivery (for both Owner Order Alerts &amp; Customer Status Emails)
              </p>
              <ol className="list-decimal list-inside space-y-1 text-xs">
                <li>
                  Open <strong>Settings → Secrets</strong> in AI Studio and add{" "}
                  <code className="text-alabaster">SMTP_USER</code> = your Gmail address (e.g.{" "}
                  <span className="text-alabaster">diyavunnam@gmail.com</span>).
                </li>
                <li>
                  In your Google Account Security → App Passwords, create an App Password and add{" "}
                  <code className="text-alabaster">SMTP_PASS</code> = that 16-character password
                  (or alternatively set <code className="text-alabaster">RESEND_API_KEY</code>).
                </li>
                <li>
                  Optional: Set <code className="text-alabaster">ADMIN_NOTIFY_EMAIL</code> in
                  Secrets or enter your email below to receive every paid order&apos;s full details
                  automatically right after payment completes.
                </li>
              </ol>
            </div>
          )}
        </section>

        {/* Owner Paid-Order Alert Email Settings */}
        <section className="rounded-sm border border-emerald-400/25 bg-emerald-950/20 p-5 shadow-xl space-y-4">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center space-x-2 text-emerald-300">
                <Bell size={15} />
                <span className="font-mono text-[10px] tracking-[0.2em] uppercase">
                  RECEIVE PAID ORDER DETAILS AUTOMATICALLY (OWNER ALERTS)
                </span>
              </div>
              <p className="font-sans text-xs text-rose-cream/85 leading-relaxed">
                Right after a customer completes Razorpay payment on the website, the server
                automatically emails all specific order details (customer name, email, mobile
                number, full shipping address, itemized books &amp; quantities, amount paid, and
                Razorpay Payment ID) to your email below.
              </p>
            </div>

            {emailConfig.adminNotifyEmail && (
              <span className="shrink-0 self-start md:self-center rounded-sm border border-emerald-400/35 bg-emerald-950/60 px-3 py-1 font-mono text-[9px] tracking-wider text-emerald-200 uppercase">
                Active: {emailConfig.adminNotifyEmail}
              </span>
            )}
          </div>

          <form onSubmit={handleSaveOwnerEmail} className="flex flex-col sm:flex-row gap-3">
            <input
              type="email"
              value={ownerEmailInput}
              onChange={(e) => setOwnerEmailInput(e.target.value)}
              placeholder="Enter your email to receive new paid orders (e.g. diyavunnam@gmail.com)"
              className="flex-1 rounded-sm border border-alabaster/20 bg-burgundy-950 px-3.5 py-2 text-xs text-alabaster placeholder-rose-muted/50 focus:border-emerald-300/60 focus:outline-none"
            />
            <button
              type="submit"
              disabled={isSavingOwnerEmail}
              className="inline-flex items-center justify-center space-x-1.5 rounded-sm bg-alabaster px-4 py-2 font-mono text-[9px] font-semibold tracking-[0.18em] text-burgundy-950 uppercase hover:bg-rose-cream transition-colors disabled:opacity-50"
            >
              {isSavingOwnerEmail ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Check size={12} />
              )}
              <span>Save Owner Email</span>
            </button>
            <button
              type="button"
              disabled={isSendingTestAlert}
              onClick={() => void handleSendTestOwnerAlert()}
              className="inline-flex items-center justify-center space-x-1.5 rounded-sm border border-emerald-300/40 bg-emerald-950/50 px-4 py-2 font-mono text-[9px] font-semibold tracking-[0.16em] text-emerald-200 uppercase hover:bg-emerald-900/50 transition-colors disabled:opacity-50"
            >
              {isSendingTestAlert ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Send size={12} />
              )}
              <span>
                {emailConfig.configured ? "Send Test Order Alert" : "Preview Order Alert Email"}
              </span>
            </button>
          </form>
        </section>

        {/* KPI Summary Cards */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-sm border border-alabaster/10 bg-burgundy-900/40 p-5">
            <span className="font-mono text-[9px] tracking-[0.2em] text-rose-muted uppercase">
              TOTAL ORDERS
            </span>
            <p className="mt-2 font-serif text-3xl text-alabaster">{allOrders.length}</p>
            <span className="mt-1 block font-mono text-[9px] text-rose-cream/60">
              Tracked customer orders
            </span>
          </div>

          <div className="rounded-sm border border-alabaster/10 bg-burgundy-900/40 p-5">
            <span className="font-mono text-[9px] tracking-[0.2em] text-rose-muted uppercase">
              TOTAL REVENUE
            </span>
            <p className="mt-2 font-serif text-3xl text-alabaster">
              {formatCurrency(totalRevenueCents)}
            </p>
            <span className="mt-1 block font-mono text-[9px] text-emerald-300/80">
              Book price ₹199 per copy (50% off ₹399)
            </span>
          </div>

          <div className="rounded-sm border border-alabaster/10 bg-burgundy-900/40 p-5">
            <span className="font-mono text-[9px] tracking-[0.2em] text-rose-muted uppercase">
              PENDING STATUS MAILS
            </span>
            <p className="mt-2 font-serif text-3xl text-alabaster">{pendingEmailCount}</p>
            <span className="mt-1 block font-mono text-[9px] text-amber-200/80">
              Orders awaiting email notification
            </span>
          </div>

          <div className="rounded-sm border border-alabaster/10 bg-burgundy-900/40 p-5">
            <span className="font-mono text-[9px] tracking-[0.2em] text-rose-muted uppercase">
              ACTIVITY EVENTS
            </span>
            <p className="mt-2 font-serif text-3xl text-alabaster">{activityLogs.length}</p>
            <span className="mt-1 block font-mono text-[9px] text-rose-cream/60">
              Cart &amp; order activity records
            </span>
          </div>
        </section>

        {/* Main Workspace Tabs: Customer Orders | Quick Status Mailer | Activity Logs */}
        <section className="rounded-sm border border-alabaster/15 bg-burgundy-900/30 overflow-hidden shadow-xl">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between border-b border-alabaster/10 px-6 py-4 gap-4">
            <div className="flex flex-wrap items-center gap-6">
              <button
                type="button"
                onClick={() => setActiveTab("orders")}
                className={`pb-1 font-mono text-[10px] tracking-[0.2em] uppercase transition-colors border-b-2 ${
                  activeTab === "orders"
                    ? "border-alabaster text-alabaster"
                    : "border-transparent text-rose-muted hover:text-alabaster"
                }`}
              >
                Customer Orders ({allOrders.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("mailer")}
                className={`inline-flex items-center space-x-1.5 pb-1 font-mono text-[10px] tracking-[0.2em] uppercase transition-colors border-b-2 ${
                  activeTab === "mailer"
                    ? "border-amber-300 text-amber-200"
                    : "border-transparent text-rose-muted hover:text-alabaster"
                }`}
              >
                <Mail size={12} />
                <span>Order Status Mailer</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("stories")}
                className={`inline-flex items-center space-x-1.5 pb-1 font-mono text-[10px] tracking-[0.2em] uppercase transition-colors border-b-2 ${
                  activeTab === "stories"
                    ? "border-amber-300 text-amber-200"
                    : "border-transparent text-rose-muted hover:text-alabaster"
                }`}
              >
                <Feather size={12} />
                <span>Short Stories</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("records")}
                className={`pb-1 font-mono text-[10px] tracking-[0.2em] uppercase transition-colors border-b-2 ${
                  activeTab === "records"
                    ? "border-alabaster text-alabaster"
                    : "border-transparent text-rose-muted hover:text-alabaster"
                }`}
              >
                Activity Logs ({activityLogs.length})
              </button>
            </div>

            {activeTab === "orders" && (
              <button
                type="button"
                onClick={() => void syncRazorpayPaymentUpdates()}
                disabled={isSyncingPayments}
                className="inline-flex items-center space-x-1.5 rounded-sm border border-emerald-400/30 bg-emerald-950/30 px-3 py-1.5 font-mono text-[9px] tracking-widest text-emerald-200 uppercase hover:bg-emerald-900/40 disabled:opacity-45"
              >
                <RefreshCw size={11} className={isSyncingPayments ? "animate-spin" : ""} />
                <span>
                  {isSyncingPayments ? "Checking Razorpay..." : "Sync Live Razorpay Payments"}
                </span>
              </button>
            )}

            {activeTab === "records" && (
              <div className="flex flex-wrap gap-2">
                {(
                  ["ALL", "ORDER_PLACED", "ADD_TO_CART", "UPDATE_CART", "REMOVE_FROM_CART"] as const
                ).map((filterKey) => (
                  <button
                    key={filterKey}
                    type="button"
                    onClick={() => setEventFilter(filterKey)}
                    className={`rounded-sm border px-2.5 py-1 font-mono text-[9px] tracking-wider uppercase transition-colors ${
                      eventFilter === filterKey
                        ? "border-alabaster bg-alabaster text-burgundy-950 font-semibold"
                        : "border-alabaster/15 text-rose-cream/70 hover:text-alabaster"
                    }`}
                  >
                    {filterKey.replace(/_/g, " ")}
                  </button>
                ))}
              </div>
            )}
          </div>

          {activeTab === "stories" && adminToken ? (
            <AdminShortStoriesPanel
              adminToken={adminToken}
              isFirebaseAdmin={isFirebaseAdmin}
              onStatus={(msg) => setStatusMsg(msg)}
              onError={(msg) => setErrorMsg(msg)}
            />
          ) : activeTab === "mailer" ? (
            <div className="p-6 md:p-8">
              <div className="max-w-3xl space-y-6">
                <div>
                  <span className="font-mono text-[9px] tracking-[0.22em] text-amber-200 uppercase">
                    SEND CUSTOMER ORDER STATUS UPDATE
                  </span>
                  <h2 className="mt-1 font-serif text-2xl text-alabaster">
                    Mail Order Status Directly to Any Customer
                  </h2>
                  <p className="mt-1 font-sans text-xs text-rose-cream/75 leading-relaxed">
                    Select an existing order or enter customer details below to send a formatted
                    status update email with a 5-step progress tracker and tracking note.
                  </p>
                </div>

                {allOrders.length > 0 && (
                  <div>
                    <label className="mb-1.5 block font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                      Prefill From Existing Order (Optional)
                    </label>
                    <select
                      value={quickOrderSelect}
                      onChange={(e) => handleSelectExistingOrderInQuickMailer(e.target.value)}
                      className="w-full rounded-sm border border-alabaster/20 bg-burgundy-950 px-3.5 py-2.5 font-mono text-xs text-alabaster focus:border-alabaster/50 focus:outline-none"
                    >
                      <option value="">— Enter New / External Customer Order —</option>
                      {allOrders.map((o) => (
                        <option key={o.orderId} value={o.orderId}>
                          {o.orderId} • {o.buyerName} ({o.buyerEmail}) —{" "}
                          {(o.fulfillmentStatus || "CONFIRMED").toUpperCase()}
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <form onSubmit={handleQuickMailSubmit} className="space-y-4">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="mb-1 block font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                        Customer Name *
                      </label>
                      <input
                        type="text"
                        required
                        maxLength={120}
                        value={quickBuyerName}
                        onChange={(e) => setQuickBuyerName(e.target.value)}
                        placeholder="Customer full name"
                        className="w-full rounded-sm border border-alabaster/15 bg-burgundy-950 px-3.5 py-2 text-xs text-alabaster placeholder-rose-muted/40 focus:border-alabaster/45 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                        Customer Email *
                      </label>
                      <input
                        type="email"
                        required
                        maxLength={200}
                        value={quickBuyerEmail}
                        onChange={(e) => setQuickBuyerEmail(e.target.value)}
                        placeholder="customer@example.com"
                        className="w-full rounded-sm border border-alabaster/15 bg-burgundy-950 px-3.5 py-2 text-xs text-alabaster placeholder-rose-muted/40 focus:border-alabaster/45 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div>
                      <label className="mb-1 block font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                        Order Status *
                      </label>
                      <select
                        value={quickStatus}
                        onChange={(e) => setQuickStatus(e.target.value)}
                        className="w-full rounded-sm border border-alabaster/20 bg-burgundy-950 px-3 py-2 font-mono text-xs text-alabaster focus:border-alabaster/50 focus:outline-none"
                      >
                        {ORDER_FULFILLMENT_STATUSES.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                        Order ID (Optional)
                      </label>
                      <input
                        type="text"
                        maxLength={128}
                        value={quickOrderId}
                        onChange={(e) => setQuickOrderId(e.target.value)}
                        placeholder="Auto-generated if blank"
                        className="w-full rounded-sm border border-alabaster/15 bg-burgundy-950 px-3.5 py-2 font-mono text-xs text-alabaster placeholder-rose-muted/40 focus:border-alabaster/45 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                        Amount (₹)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={100000}
                        value={quickTotalRupees}
                        onChange={(e) => setQuickTotalRupees(e.target.value)}
                        className="w-full rounded-sm border border-alabaster/15 bg-burgundy-950 px-3.5 py-2 font-mono text-xs text-alabaster focus:border-alabaster/45 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div>
                      <label className="mb-1 block font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                        Book / Edition Summary
                      </label>
                      <input
                        type="text"
                        maxLength={250}
                        value={quickBookSummary}
                        onChange={(e) => setQuickBookSummary(e.target.value)}
                        placeholder="DHRUV TARA x1"
                        className="w-full rounded-sm border border-alabaster/15 bg-burgundy-950 px-3.5 py-2 text-xs text-alabaster placeholder-rose-muted/40 focus:border-alabaster/45 focus:outline-none"
                      />
                    </div>
                    <div>
                      <label className="mb-1 block font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                        Shipping Address (Optional)
                      </label>
                      <input
                        type="text"
                        maxLength={500}
                        value={quickShippingAddress}
                        onChange={(e) => setQuickShippingAddress(e.target.value)}
                        placeholder="City / Postal Code / Address"
                        className="w-full rounded-sm border border-alabaster/15 bg-burgundy-950 px-3.5 py-2 text-xs text-alabaster placeholder-rose-muted/40 focus:border-alabaster/45 focus:outline-none"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="mb-1 block font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                      Tracking ID / Delivery Note (Shown in Email &amp; Customer Order Tracker)
                    </label>
                    <textarea
                      rows={3}
                      maxLength={300}
                      value={quickStatusNote}
                      onChange={(e) => setQuickStatusNote(e.target.value)}
                      placeholder="e.g. Shipped via India Post — Tracking #IN123456789, expected delivery in 3–5 days."
                      className="w-full resize-none rounded-sm border border-alabaster/15 bg-burgundy-950 px-3.5 py-2 text-xs text-alabaster placeholder-rose-muted/40 focus:border-alabaster/45 focus:outline-none"
                    />
                  </div>

                  <label className="flex items-center space-x-2.5 text-xs text-rose-cream/85 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={quickSaveToOrders}
                      onChange={(e) => setQuickSaveToOrders(e.target.checked)}
                      className="accent-alabaster"
                    />
                    <span>
                      Save &amp; sync this order to the website Order Tracker (customer can also
                      track live under Track Order / My Orders)
                    </span>
                  </label>

                  <div className="pt-2 flex flex-wrap items-center gap-3">
                    <button
                      type="submit"
                      disabled={isSendingQuickMail}
                      className="inline-flex items-center space-x-2 rounded-sm bg-alabaster px-6 py-3 font-mono text-[10px] font-semibold tracking-[0.2em] text-burgundy-950 uppercase hover:bg-rose-cream transition-colors disabled:opacity-50"
                    >
                      {isSendingQuickMail ? (
                        <Loader2 size={13} className="animate-spin" />
                      ) : (
                        <Send size={13} />
                      )}
                      <span>
                        {emailConfig.configured
                          ? "Review & Send Order Status Email"
                          : gmailAccessToken
                          ? "Review & Send via Gmail"
                          : "Review & Send with Gmail"}
                      </span>
                    </button>
                  </div>
                </form>
              </div>
            </div>
          ) : activeTab === "orders" ? (
            allOrders.length === 0 ? (
              <div className="p-12 text-center space-y-3">
                <ShoppingBag className="mx-auto text-rose-muted" size={28} />
                <p className="font-serif text-lg text-alabaster">No customer orders yet</p>
                <p className="font-sans text-xs text-rose-muted max-w-md mx-auto">
                  Confirmed Razorpay orders appear here automatically. You can also mail an order
                  status update directly to any existing customer right now.
                </p>
                <button
                  type="button"
                  onClick={() => setActiveTab("mailer")}
                  className="mt-2 inline-flex items-center space-x-2 rounded-sm bg-alabaster px-5 py-2.5 font-mono text-[10px] font-semibold tracking-[0.18em] text-burgundy-950 uppercase hover:bg-rose-cream"
                >
                  <Mail size={12} />
                  <span>Open Order Status Mailer</span>
                </button>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-alabaster/10 bg-burgundy-950/60 font-mono text-[9px] tracking-widest text-rose-muted uppercase">
                      <th className="px-4 py-3">Order ID</th>
                      <th className="px-4 py-3">Buyer</th>
                      <th className="px-4 py-3">Books Ordered</th>
                      <th className="px-4 py-3">Shipping Address</th>
                      <th className="px-4 py-3">Payment</th>
                      <th className="px-4 py-3">Order Status</th>
                      <th className="px-4 py-3">Customer Mail</th>
                      <th className="px-4 py-3">Total</th>
                      <th className="px-4 py-3">Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-alabaster/5 text-xs">
                    {allOrders.map((order) => {
                      const pStatus = (order.paymentStatus || "paid").toLowerCase();
                      const badgeClass =
                        pStatus === "refunded"
                          ? "bg-amber-950/70 text-amber-200 border-amber-300/30"
                          : pStatus === "failed"
                          ? "bg-red-950/70 text-red-200 border-red-400/30"
                          : pStatus === "authorized"
                          ? "bg-sky-950/70 text-sky-200 border-sky-300/30"
                          : "bg-emerald-950/70 text-emerald-300 border-emerald-400/25";
                      const currentStatus = (order.fulfillmentStatus || "CONFIRMED").toUpperCase();
                      const draftStatus = draftStatusByOrderId[order.orderId] ?? currentStatus;
                      const isStatusDirty =
                        draftStatus.trim().toUpperCase() !== currentStatus.trim().toUpperCase();
                      const isNeedsEmail =
                        !order.lastEmailedStatus ||
                        order.lastEmailedStatus.trim().toUpperCase() !==
                          currentStatus.trim().toUpperCase();
                      const isSendingThis = sendingEmailOrderId === order.orderId;
                      const isUpdatingThis = updatingOrderId === order.orderId;

                      return (
                        <tr key={order.orderId} className="hover:bg-alabaster/[0.03]">
                          <td className="px-4 py-3 font-mono text-[10px] text-amber-200 whitespace-nowrap space-y-1.5">
                            <div>{order.orderId}</div>
                            <button
                              type="button"
                              onClick={() => setInspectOrder(order)}
                              className="inline-flex items-center space-x-1 rounded-sm border border-alabaster/20 bg-burgundy-950/70 px-2 py-0.5 font-mono text-[8px] tracking-wider text-alabaster uppercase hover:border-alabaster/50 hover:bg-burgundy-950"
                            >
                              <FileText size={9} />
                              <span>Full Details</span>
                            </button>
                          </td>
                          <td className="px-4 py-3">
                            <p className="font-medium text-alabaster">{order.buyerName}</p>
                            <p className="font-mono text-[10px] text-rose-muted">
                              {order.buyerEmail}
                            </p>
                            {order.buyerPhone && (
                              <p className="mt-0.5 inline-flex items-center space-x-1 font-mono text-[10px] text-emerald-300/85">
                                <Phone size={9} />
                                <span>{order.buyerPhone}</span>
                              </p>
                            )}
                          </td>
                          <td className="px-4 py-3 text-alabaster">
                            <p>{order.bookSummary}</p>
                            {order.items && order.items.length > 0 && (
                              <p className="mt-0.5 font-mono text-[9px] text-rose-muted">
                                {order.totalItems} {order.totalItems === 1 ? "copy" : "copies"}
                              </p>
                            )}
                          </td>
                          <td className="px-4 py-3 text-rose-cream/80 max-w-xs">
                            {order.shippingAddress}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap space-y-1">
                            <div className="flex items-center gap-1.5">
                              <span
                                className={`inline-block rounded-sm border px-2 py-0.5 font-mono text-[9px] uppercase ${badgeClass}`}
                              >
                                {pStatus === "paid" || pStatus === "captured"
                                  ? `PAYMENT DONE (${pStatus})`
                                  : pStatus}
                              </span>
                              {order.paymentMethod && (
                                <span className="inline-block rounded-sm border border-alabaster/15 bg-burgundy-950/60 px-1.5 py-0.5 font-mono text-[8px] text-rose-cream uppercase">
                                  {order.paymentMethod}
                                </span>
                              )}
                            </div>
                            {order.razorpayPaymentId && (
                              <p className="font-mono text-[9px] text-emerald-300/80">
                                {order.razorpayPaymentId}
                              </p>
                            )}
                            {order.adminNotifiedAtIso && (
                              <p className="font-mono text-[8px] text-emerald-300/75">
                                Owner Alert Sent
                              </p>
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="flex items-center space-x-1.5">
                              <select
                                value={draftStatus}
                                onChange={(e) =>
                                  setDraftStatusByOrderId((prev) => ({
                                    ...prev,
                                    [order.orderId]: e.target.value,
                                  }))
                                }
                                aria-label={`Order status for ${order.orderId}`}
                                className="rounded-sm border border-alabaster/20 bg-burgundy-950 px-2 py-1 font-mono text-[10px] text-alabaster focus:border-alabaster/50 focus:outline-none"
                              >
                                {ORDER_FULFILLMENT_STATUSES.map((st) => (
                                  <option key={st} value={st}>
                                    {st}
                                  </option>
                                ))}
                              </select>
                              {isStatusDirty && (
                                <button
                                  type="button"
                                  onClick={() => void handleSaveOrderStatus(order, draftStatus)}
                                  disabled={isUpdatingThis}
                                  className="rounded-sm bg-alabaster px-2 py-1 font-mono text-[9px] font-semibold tracking-wider text-burgundy-950 uppercase hover:bg-rose-cream disabled:opacity-45"
                                >
                                  {isUpdatingThis ? "Saving" : "Save"}
                                </button>
                              )}
                            </div>
                            <p className="mt-1 font-mono text-[9px] text-rose-muted">
                              Mailed: {order.lastEmailedStatus || "Not sent yet"}
                              {order.lastEmailedAtIso
                                ? ` (${new Date(order.lastEmailedAtIso).toLocaleDateString()})`
                                : ""}
                            </p>
                            {order.statusNote && (
                              <p
                                className="mt-0.5 max-w-[200px] truncate font-sans text-[10px] text-amber-200/80"
                                title={order.statusNote}
                              >
                                Note: {order.statusNote}
                              </p>
                            )}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <div className="flex flex-col gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setComposeStatusMail({
                                    order,
                                    status: draftStatus,
                                    statusNote: order.statusNote || "",
                                  })
                                }
                                disabled={Boolean(sendingEmailOrderId)}
                                className={`inline-flex items-center justify-center space-x-1.5 rounded-sm border px-3 py-1.5 font-mono text-[9px] tracking-wider uppercase transition-colors disabled:opacity-45 ${
                                  isNeedsEmail || isStatusDirty
                                    ? "border-amber-300/55 bg-amber-950/60 text-amber-200 hover:bg-amber-900/70"
                                    : "border-alabaster/25 text-alabaster hover:bg-alabaster/10"
                                }`}
                              >
                                {isSendingThis ? (
                                  <Loader2 size={10} className="animate-spin" />
                                ) : (
                                  <Mail size={10} />
                                )}
                                <span>
                                  {isSendingThis
                                    ? "Sending..."
                                    : isNeedsEmail || isStatusDirty
                                    ? "Mail Status"
                                    : "Update & Mail"}
                                </span>
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleMailOrderDetailsToOwner(order)}
                                disabled={Boolean(isMailingOwnerOrderId)}
                                className="inline-flex items-center justify-center space-x-1 rounded-sm border border-emerald-400/30 bg-emerald-950/35 px-2.5 py-1 font-mono text-[8px] tracking-wider text-emerald-200 uppercase hover:bg-emerald-900/45 disabled:opacity-45"
                              >
                                {isMailingOwnerOrderId === order.orderId ? (
                                  <Loader2 size={9} className="animate-spin" />
                                ) : (
                                  <Bell size={9} />
                                )}
                                <span>Mail Details to Me</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteOrder(order)}
                                disabled={deletingOrderId === order.orderId || isClearingData}
                                className="inline-flex items-center justify-center space-x-1 rounded-sm border border-red-400/30 bg-red-950/35 px-2.5 py-1 font-mono text-[8px] tracking-wider text-red-200 uppercase hover:bg-red-900/50 disabled:opacity-45"
                              >
                                {deletingOrderId === order.orderId ? (
                                  <Loader2 size={9} className="animate-spin" />
                                ) : (
                                  <Trash2 size={9} />
                                )}
                                <span>
                                  {deletingOrderId === order.orderId ? "Deleting..." : "Delete Order"}
                                </span>
                              </button>
                            </div>
                          </td>
                          <td className="px-4 py-3 font-mono font-semibold text-emerald-300 whitespace-nowrap">
                            {formatCurrency(order.totalCents)}
                          </td>
                          <td className="px-4 py-3 font-mono text-[10px] text-rose-muted whitespace-nowrap">
                            {new Date(order.createdAtIso).toLocaleString()}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )
          ) : filteredLogs.length === 0 ? (
            <div className="p-12 text-center">
              <p className="font-serif text-lg text-alabaster">No recorded website events yet</p>
              <p className="mt-1 font-sans text-xs text-rose-muted">
                Cart additions and verified book orders will appear here.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-alabaster/10 bg-burgundy-950/60 font-mono text-[9px] tracking-widest text-rose-muted uppercase">
                    <th className="px-4 py-3">Timestamp</th>
                    <th className="px-4 py-3">Event</th>
                    <th className="px-4 py-3">Customer</th>
                    <th className="px-4 py-3">Book / Qty</th>
                    <th className="px-4 py-3">Price</th>
                    <th className="px-4 py-3">Total</th>
                    <th className="px-4 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-alabaster/5 text-xs">
                  {filteredLogs.map((record) => (
                    <tr key={record.activityId} className="hover:bg-alabaster/[0.03]">
                      <td className="px-4 py-3 font-mono text-[10px] text-rose-muted whitespace-nowrap">
                        {new Date(record.createdAtIso).toLocaleString()}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span className="rounded-sm border border-alabaster/15 bg-burgundy-950 px-2 py-0.5 font-mono text-[9px] text-alabaster">
                          {record.eventType}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-sans font-medium text-alabaster">
                          {record.userName || "—"}
                        </p>
                        <p className="font-mono text-[10px] text-rose-muted">
                          {record.userEmail || "—"}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <p className="text-alabaster">{record.bookTitle || "—"}</p>
                        {record.quantity > 0 && (
                          <p className="font-mono text-[10px] text-rose-muted">
                            Qty: {record.quantity}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3 font-mono text-[10px] whitespace-nowrap">
                        <span className="line-through text-rose-muted mr-1.5">
                          {record.originalPrice}
                        </span>
                        <span className="text-emerald-300">{record.discountedPrice}</span>
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-alabaster whitespace-nowrap">
                        {record.totalAmount || "—"}
                      </td>
                      <td className="px-4 py-3 font-mono text-[10px] text-rose-cream/85 whitespace-nowrap">
                        {record.status || "RECORDED"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* Spreadsheet Export & Optional Google Sheet Webhook Panel */}
        <section className="rounded-sm border border-alabaster/15 bg-burgundy-900/35 p-6 md:p-7 shadow-xl space-y-5">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 border-b border-alabaster/10 pb-4">
            <div>
              <div className="flex items-center space-x-2 text-emerald-300">
                <FileSpreadsheet size={16} />
                <span className="font-mono text-[9px] tracking-[0.22em] uppercase">
                  ORDERS SPREADSHEET EXPORT &amp; WEBHOOK
                </span>
              </div>
              <h2 className="mt-1 font-serif text-xl text-alabaster">
                Export Orders CSV or Sync via Google Apps Script
              </h2>
              <p className="mt-1 font-sans text-xs text-rose-cream/70">
                Download placed orders as a Google Sheets CSV, or connect an optional{" "}
                <code className="text-alabaster">https://script.google.com/...</code> webhook URL.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => exportOrdersToCsv(allOrders)}
                disabled={allOrders.length === 0}
                className="inline-flex items-center space-x-2 rounded-sm bg-alabaster px-4 py-2.5 font-mono text-[9px] font-semibold tracking-[0.18em] text-burgundy-950 uppercase hover:bg-rose-cream transition-colors disabled:opacity-45"
              >
                <Download size={12} />
                <span>Download Orders CSV ({allOrders.length})</span>
              </button>
              {sheetWebhookUrl && (
                <button
                  type="button"
                  onClick={() => void handlePushOrdersToWebhook()}
                  disabled={isWebhookWorking || allOrders.length === 0}
                  className="inline-flex items-center space-x-1.5 rounded-sm border border-emerald-400/35 bg-emerald-950/40 px-4 py-2.5 font-mono text-[9px] font-semibold tracking-[0.16em] text-emerald-200 uppercase hover:bg-emerald-900/50 transition-colors disabled:opacity-45"
                >
                  <RefreshCw size={11} className={isWebhookWorking ? "animate-spin" : ""} />
                  <span>Push All to Sheet Webhook</span>
                </button>
              )}
            </div>
          </div>

          <form onSubmit={handleSaveWebhook} className="flex flex-col sm:flex-row gap-3">
            <input
              type="url"
              value={webhookInput}
              onChange={(e) => setWebhookInput(e.target.value)}
              placeholder="Optional: https://script.google.com/macros/s/.../exec"
              className="flex-1 rounded-sm border border-alabaster/15 bg-burgundy-950 px-3.5 py-2 text-xs text-alabaster placeholder-rose-muted/40 focus:border-alabaster/45 focus:outline-none"
            />
            <button
              type="submit"
              disabled={isWebhookWorking}
              className="inline-flex items-center justify-center space-x-1.5 rounded-sm border border-alabaster/25 px-4 py-2 font-mono text-[9px] tracking-[0.18em] text-alabaster uppercase hover:bg-alabaster/10 transition-colors disabled:opacity-45"
            >
              <Link2 size={12} />
              <span>Save Webhook</span>
            </button>
            {sheetWebhookUrl && (
              <button
                type="button"
                disabled={isWebhookWorking}
                onClick={async () => {
                  if (!adminToken) return;
                  setIsWebhookWorking(true);
                  try {
                    await saveAdminSheetWebhook(adminToken, "");
                    setSheetWebhookUrl("");
                    setWebhookInput("");
                    setStatusMsg("Disconnected Google Sheet webhook.");
                  } finally {
                    setIsWebhookWorking(false);
                  }
                }}
                className="inline-flex items-center justify-center space-x-1 rounded-sm border border-red-400/25 px-3 py-2 font-mono text-[9px] tracking-widest text-red-200 uppercase hover:bg-red-950/50 transition-colors"
              >
                <Trash2 size={11} />
                <span>Clear</span>
              </button>
            )}
          </form>
        </section>
      </main>

      {/* Order Status Mail Composer Modal (from table row) */}
      {composeStatusMail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-burgundy-950/85 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-sm border border-alabaster/20 bg-[#FAF6EE] p-6 text-burgundy-950 shadow-2xl space-y-4">
            <div className="border-b border-burgundy-950/10 pb-3">
              <span className="font-mono text-[9px] tracking-[0.2em] text-burgundy-700 uppercase">
                ORDER STATUS EMAIL UPDATE
              </span>
              <h3 className="mt-1 font-serif text-xl font-medium">
                Email Order Status to {composeStatusMail.order.buyerName}
              </h3>
              <p className="mt-1 font-mono text-[10px] text-burgundy-950/70">
                To: <strong>{composeStatusMail.order.buyerEmail}</strong>
              </p>
            </div>

            <div className="rounded-sm border border-burgundy-950/10 bg-[#F3ECE0] px-3.5 py-2.5 text-xs space-y-0.5">
              <p className="font-mono text-[10px] text-burgundy-700">
                {composeStatusMail.order.orderId} •{" "}
                {formatCurrency(composeStatusMail.order.totalCents)}
              </p>
              <p className="font-serif text-sm text-burgundy-950">
                {composeStatusMail.order.bookSummary}
              </p>
            </div>

            <div className="space-y-3">
              <div>
                <label className="mb-1 block font-mono text-[9px] tracking-[0.18em] text-burgundy-950/70 uppercase">
                  Order Status
                </label>
                <select
                  value={composeStatusMail.status}
                  onChange={(e) =>
                    setComposeStatusMail((prev) =>
                      prev ? { ...prev, status: e.target.value } : null
                    )
                  }
                  className="w-full rounded-sm border border-burgundy-950/20 bg-white px-3 py-2 font-mono text-xs text-burgundy-950 focus:border-burgundy-950 focus:outline-none"
                >
                  {ORDER_FULFILLMENT_STATUSES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="mb-1 block font-mono text-[9px] tracking-[0.18em] text-burgundy-950/70 uppercase">
                  Optional Tracking ID / Delivery Note (Shown in Email &amp; Customer Cart)
                </label>
                <textarea
                  rows={3}
                  maxLength={300}
                  value={composeStatusMail.statusNote}
                  onChange={(e) =>
                    setComposeStatusMail((prev) =>
                      prev ? { ...prev, statusNote: e.target.value } : null
                    )
                  }
                  placeholder="e.g. Dispatched via India Post — Tracking #IN123456789, expected delivery in 3–5 days."
                  className="w-full resize-none rounded-sm border border-burgundy-950/20 bg-white px-3 py-2 text-xs text-burgundy-950 placeholder-burgundy-950/40 focus:border-burgundy-950 focus:outline-none"
                />
              </div>

              <div className="rounded-sm border border-burgundy-950/10 bg-[#F3ECE0]/70 px-3 py-2 font-mono text-[10px] text-burgundy-950/75">
                Subject Preview:{" "}
                <strong className="text-burgundy-950">
                  {Boolean(composeStatusMail.order.lastEmailedStatus) ||
                  composeStatusMail.status.toUpperCase() !== "CONFIRMED"
                    ? `Order Status Update: ${composeStatusMail.status.toUpperCase()} — ${composeStatusMail.order.orderId} | V Sanjana Editions`
                    : `Order Confirmed — ${composeStatusMail.order.orderId} | V Sanjana Editions`}
                </strong>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-burgundy-950/10">
              <span className="font-mono text-[9px] uppercase tracking-wider text-burgundy-950/65">
                {emailConfig.configured
                  ? `Sending via ${emailConfig.provider?.toUpperCase()}`
                  : gmailAccessToken
                  ? `Sending via Gmail (${gmailConnectedEmail})`
                  : "Will connect your Gmail & send directly"}
              </span>
              <div className="flex items-center space-x-3">
                <button
                  type="button"
                  disabled={isSendingEmails || isConnectingGmail}
                  onClick={() => setComposeStatusMail(null)}
                  className="rounded-sm border border-burgundy-950/20 px-4 py-2 font-mono text-[10px] tracking-widest uppercase hover:bg-burgundy-950/5 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isSendingEmails || isConnectingGmail}
                  onClick={() => void handleConfirmComposeAndSendStatusMail()}
                  className="inline-flex items-center space-x-1.5 rounded-sm bg-burgundy-950 px-5 py-2 font-mono text-[10px] tracking-widest text-white uppercase hover:bg-burgundy-800 disabled:opacity-50"
                >
                  {isSendingEmails || isConnectingGmail ? (
                    <Loader2 size={12} className="animate-spin" />
                  ) : (
                    <Send size={12} />
                  )}
                  <span>
                    {isConnectingGmail
                      ? "Connecting Gmail..."
                      : isSendingEmails
                      ? "Sending Email..."
                      : emailConfig.configured
                      ? "Confirm & Send Email"
                      : gmailAccessToken
                      ? "Confirm & Send via Gmail"
                      : "Connect Gmail & Send"}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Confirmation Modal for Quick Order Status Mailer */}
      {confirmQuickMail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-burgundy-950/85 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-sm border border-alabaster/20 bg-[#FAF6EE] p-6 text-burgundy-950 shadow-2xl space-y-4">
            <div className="border-b border-burgundy-950/10 pb-3">
              <span className="font-mono text-[9px] tracking-[0.2em] text-burgundy-700 uppercase">
                CONFIRM CUSTOMER EMAIL SEND
              </span>
              <h3 className="mt-1 font-serif text-xl font-medium">
                Send Order Status to {confirmQuickMail.buyerName}?
              </h3>
              <p className="mt-1 font-mono text-[10px] text-burgundy-950/70">
                Recipient: <strong>{confirmQuickMail.buyerEmail}</strong>
              </p>
            </div>

            <div className="rounded-sm border border-burgundy-950/15 bg-[#F3ECE0] p-3.5 text-xs space-y-1.5">
              <p>
                <strong>Status:</strong>{" "}
                <span className="font-mono uppercase text-emerald-900">
                  {confirmQuickMail.orderStatus}
                </span>
              </p>
              <p>
                <strong>Edition:</strong> {confirmQuickMail.bookSummary} (₹
                {confirmQuickMail.totalRupees})
              </p>
              {confirmQuickMail.statusNote && (
                <p>
                  <strong>Tracking / Note:</strong> {confirmQuickMail.statusNote}
                </p>
              )}
              <p className="font-mono text-[10px] text-burgundy-700 pt-1">
                {emailConfig.configured
                  ? `Will send automatically via ${emailConfig.provider?.toUpperCase()}.`
                  : gmailAccessToken
                  ? `Will send directly from your Gmail (${gmailConnectedEmail}).`
                  : "Will prompt Google Sign-In to send directly from your Gmail account."}
              </p>
            </div>

            <div className="flex items-center justify-end space-x-3 pt-2">
              <button
                type="button"
                disabled={isSendingQuickMail || isConnectingGmail}
                onClick={() => setConfirmQuickMail(null)}
                className="rounded-sm border border-burgundy-950/20 px-4 py-2 font-mono text-[10px] tracking-widest uppercase hover:bg-burgundy-950/5 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSendingQuickMail || isConnectingGmail}
                onClick={() => void handleExecuteConfirmedQuickMail()}
                className="inline-flex items-center space-x-1.5 rounded-sm bg-burgundy-950 px-5 py-2 font-mono text-[10px] tracking-widest text-white uppercase hover:bg-burgundy-800 disabled:opacity-50"
              >
                {isSendingQuickMail || isConnectingGmail ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Send size={12} />
                )}
                <span>
                  {gmailAccessToken || emailConfig.configured
                    ? "Confirm & Send Email"
                    : "Connect Gmail & Send"}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Explicit Confirmation Modal for Bulk Mail Pending */}
      {confirmBulkMail && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-burgundy-950/85 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-sm border border-alabaster/20 bg-[#FAF6EE] p-6 text-burgundy-950 shadow-2xl space-y-4">
            <div className="border-b border-burgundy-950/10 pb-3">
              <span className="font-mono text-[9px] tracking-[0.2em] text-burgundy-700 uppercase">
                CONFIRM BULK STATUS EMAILS
              </span>
              <h3 className="mt-1 font-serif text-xl font-medium">
                Email {confirmBulkMail.length} Customer(s) Their Order Status?
              </h3>
            </div>

            <div className="max-h-48 overflow-y-auto rounded-sm border border-burgundy-950/15 bg-[#F3ECE0] p-3 text-xs space-y-1.5">
              {confirmBulkMail.map((o) => (
                <div
                  key={o.orderId}
                  className="flex items-center justify-between gap-2 border-b border-burgundy-950/10 pb-1 last:border-b-0 last:pb-0"
                >
                  <span className="truncate font-mono text-[10px]">
                    {o.buyerName} ({o.buyerEmail})
                  </span>
                  <span className="shrink-0 font-mono text-[9px] font-semibold uppercase text-emerald-900">
                    {(o.fulfillmentStatus || "CONFIRMED").toUpperCase()}
                  </span>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-end space-x-3 pt-2">
              <button
                type="button"
                disabled={isBulkMailing}
                onClick={() => setConfirmBulkMail(null)}
                className="rounded-sm border border-burgundy-950/20 px-4 py-2 font-mono text-[10px] tracking-widest uppercase hover:bg-burgundy-950/5 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isBulkMailing}
                onClick={() => void handleConfirmBulkMailPending()}
                className="inline-flex items-center space-x-1.5 rounded-sm bg-burgundy-950 px-5 py-2 font-mono text-[10px] tracking-widest text-white uppercase hover:bg-burgundy-800 disabled:opacity-50"
              >
                {isBulkMailing ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
                <span>Confirm &amp; Send All ({confirmBulkMail.length})</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Gmail Quick-Send Fallback Modal */}
      {gmailFallback && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-burgundy-950/85 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-sm border border-alabaster/20 bg-[#FAF6EE] p-6 text-burgundy-950 shadow-2xl space-y-4">
            <div>
              <span className="font-mono text-[9px] tracking-[0.2em] text-burgundy-700 uppercase">
                SEND STATUS EMAIL VIA GMAIL
              </span>
              <h3 className="mt-1 font-serif text-xl font-medium">
                Send Status Email to {gmailFallback.order.buyerEmail}
              </h3>
              {gmailFallback.reason && (
                <p className="mt-1.5 font-sans text-xs text-burgundy-950/75 leading-relaxed">
                  {gmailFallback.reason}
                </p>
              )}
            </div>

            <div className="rounded-sm border border-burgundy-950/15 bg-[#F3ECE0] p-3.5 space-y-2 text-xs">
              <p className="font-mono text-[10px] text-burgundy-700">
                <strong>Subject:</strong> {gmailFallback.subject}
              </p>
              <pre className="whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-burgundy-950 max-h-48 overflow-y-auto">
                {gmailFallback.textBody}
              </pre>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setGmailFallback(null)}
                className="rounded-sm border border-burgundy-950/20 px-3.5 py-2 font-mono text-[10px] tracking-widest uppercase hover:bg-burgundy-950/5"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => void handleCopyFallbackBody()}
                className="inline-flex items-center space-x-1.5 rounded-sm border border-burgundy-950/25 px-3.5 py-2 font-mono text-[10px] tracking-widest uppercase hover:bg-burgundy-950/5"
              >
                {copiedFallbackBody ? <Check size={11} /> : <Copy size={11} />}
                <span>{copiedFallbackBody ? "Copied" : "Copy Text"}</span>
              </button>
              <a
                href={buildGmailComposeUrl(
                  gmailFallback.order.buyerEmail,
                  gmailFallback.subject,
                  gmailFallback.textBody
                )}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center space-x-1.5 rounded-sm border border-burgundy-950/30 px-3.5 py-2 font-mono text-[10px] tracking-widest text-burgundy-950 uppercase hover:bg-burgundy-950/5"
              >
                <ExternalLink size={11} />
                <span>Open in Gmail</span>
              </a>
              <button
                type="button"
                disabled={isSendingPreviewViaGmail}
                onClick={() => void handleSendFallbackViaGmailNow()}
                className="inline-flex items-center space-x-1.5 rounded-sm bg-burgundy-950 px-4 py-2 font-mono text-[10px] tracking-widest text-white uppercase hover:bg-burgundy-800 disabled:opacity-50"
              >
                {isSendingPreviewViaGmail ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Send size={12} />
                )}
                <span>Send Now via Gmail</span>
              </button>
              <button
                type="button"
                onClick={() => void handleMarkFallbackMailed()}
                className="rounded-sm border border-emerald-700 bg-emerald-700 px-3.5 py-2 font-mono text-[10px] tracking-widest text-white uppercase hover:bg-emerald-800"
              >
                Mark as Mailed
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full Specific Order Details Modal */}
      {inspectOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-burgundy-950/85 backdrop-blur-sm">
          <div className="w-full max-w-xl max-h-[90vh] overflow-y-auto rounded-sm border border-alabaster/20 bg-[#FAF6EE] p-6 text-burgundy-950 shadow-2xl space-y-5">
            <div className="flex items-start justify-between gap-4 border-b border-burgundy-950/10 pb-3">
              <div>
                <span className="font-mono text-[9px] tracking-[0.2em] text-burgundy-700 uppercase">
                  SPECIFIC PAID ORDER DETAILS
                </span>
                <h3 className="mt-1 font-serif text-xl font-medium">
                  Order {inspectOrder.orderId}
                </h3>
                <p className="mt-0.5 font-mono text-[10px] text-burgundy-950/65">
                  Placed on {new Date(inspectOrder.createdAtIso).toLocaleString()}
                </p>
              </div>
              <span className="rounded-sm border border-emerald-700/30 bg-emerald-50 px-2.5 py-1 font-mono text-[9px] font-semibold tracking-widest text-emerald-900 uppercase">
                {(inspectOrder.fulfillmentStatus || "CONFIRMED").toUpperCase()}
              </span>
            </div>

            {/* Customer & Shipping Info */}
            <div className="rounded-sm border border-burgundy-950/15 bg-[#F3ECE0] p-4 space-y-2 text-xs">
              <p className="font-mono text-[9px] font-semibold tracking-[0.18em] text-burgundy-700 uppercase">
                Customer &amp; Delivery Information
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                <div>
                  <span className="block font-mono text-[9px] uppercase text-burgundy-950/55">
                    Full Name
                  </span>
                  <span className="font-medium text-burgundy-950">{inspectOrder.buyerName}</span>
                </div>
                <div>
                  <span className="block font-mono text-[9px] uppercase text-burgundy-950/55">
                    Email Address
                  </span>
                  <span className="font-mono text-[11px] text-burgundy-950">
                    {inspectOrder.buyerEmail}
                  </span>
                </div>
                <div>
                  <span className="block font-mono text-[9px] uppercase text-burgundy-950/55">
                    Mobile Number
                  </span>
                  <span className="font-mono text-[11px] text-burgundy-950">
                    {inspectOrder.buyerPhone || "Not provided"}
                  </span>
                </div>
                <div>
                  <span className="block font-mono text-[9px] uppercase text-burgundy-950/55">
                    Payment
                  </span>
                  <span className="font-mono text-[11px] uppercase text-emerald-900 font-semibold">
                    {(inspectOrder.paymentStatus || "PAID").toUpperCase()}
                    {inspectOrder.paymentMethod ? ` (${inspectOrder.paymentMethod})` : ""}
                  </span>
                </div>
              </div>
              <div className="pt-2 border-t border-burgundy-950/10">
                <span className="block font-mono text-[9px] uppercase text-burgundy-950/55">
                  Full Shipping Address
                </span>
                <p className="mt-0.5 text-xs leading-relaxed text-burgundy-950">
                  {inspectOrder.shippingAddress}
                </p>
              </div>
            </div>

            {/* Itemized Books Table */}
            <div className="rounded-sm border border-burgundy-950/15 bg-white p-4 space-y-2 text-xs">
              <p className="font-mono text-[9px] font-semibold tracking-[0.18em] text-burgundy-700 uppercase">
                Itemized Editions Ordered
              </p>
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-burgundy-950/15 font-mono text-[9px] text-burgundy-700 uppercase">
                    <th className="py-1.5">Book</th>
                    <th className="py-1.5 text-center">Qty</th>
                    <th className="py-1.5 text-right">Unit Price</th>
                    <th className="py-1.5 text-right">Subtotal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-burgundy-950/10">
                  {inspectOrder.items && inspectOrder.items.length > 0 ? (
                    inspectOrder.items.map((item) => (
                      <tr key={item.bookId}>
                        <td className="py-2 font-serif text-sm">{item.title}</td>
                        <td className="py-2 text-center font-mono">{item.quantity}</td>
                        <td className="py-2 text-right font-mono text-burgundy-950/70">
                          {formatCurrency(item.unitPriceCents)}
                        </td>
                        <td className="py-2 text-right font-mono font-semibold">
                          {formatCurrency(item.subtotalCents)}
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td className="py-2 font-serif text-sm">{inspectOrder.bookSummary}</td>
                      <td className="py-2 text-center font-mono">{inspectOrder.totalItems}</td>
                      <td className="py-2 text-right font-mono text-burgundy-950/70">—</td>
                      <td className="py-2 text-right font-mono font-semibold">
                        {formatCurrency(inspectOrder.totalCents)}
                      </td>
                    </tr>
                  )}
                </tbody>
                <tfoot>
                  <tr className="border-t border-burgundy-950/20">
                    <td
                      colSpan={3}
                      className="pt-2.5 text-right font-mono text-[10px] font-semibold uppercase text-burgundy-700"
                    >
                      Total Paid ({inspectOrder.totalItems}{" "}
                      {inspectOrder.totalItems === 1 ? "copy" : "copies"})
                    </td>
                    <td className="pt-2.5 text-right font-mono text-sm font-bold text-emerald-900">
                      {formatCurrency(inspectOrder.totalCents)}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>

            {/* Razorpay & Notification References */}
            <div className="rounded-sm border border-burgundy-950/10 bg-[#F3ECE0]/70 p-3.5 font-mono text-[10px] space-y-1">
              <div className="flex justify-between gap-2">
                <span className="text-burgundy-700 uppercase">Razorpay Payment ID</span>
                <span>{inspectOrder.razorpayPaymentId || "—"}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-burgundy-700 uppercase">Razorpay Order ID</span>
                <span>{inspectOrder.razorpayOrderId || "—"}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-burgundy-700 uppercase">Owner Alert Email</span>
                <span className="text-emerald-900">
                  {inspectOrder.adminNotifiedAtIso
                    ? `Sent to ${inspectOrder.adminNotifiedEmail || "Owner"} (${new Date(
                        inspectOrder.adminNotifiedAtIso
                      ).toLocaleTimeString()})`
                    : "Not emailed yet"}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => setInspectOrder(null)}
                className="rounded-sm border border-burgundy-950/20 px-3.5 py-2 font-mono text-[10px] tracking-widest uppercase hover:bg-burgundy-950/5"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => void handleCopyFullOrderDetails(inspectOrder)}
                className="inline-flex items-center space-x-1.5 rounded-sm border border-burgundy-950/25 px-3.5 py-2 font-mono text-[10px] tracking-widest uppercase hover:bg-burgundy-950/5"
              >
                {copiedOrderId === inspectOrder.orderId ? <Check size={11} /> : <Copy size={11} />}
                <span>
                  {copiedOrderId === inspectOrder.orderId ? "Copied Details" : "Copy Details"}
                </span>
              </button>
              <button
                type="button"
                disabled={Boolean(isMailingOwnerOrderId)}
                onClick={() => void handleMailOrderDetailsToOwner(inspectOrder)}
                className="inline-flex items-center space-x-1.5 rounded-sm bg-emerald-800 px-4 py-2 font-mono text-[10px] tracking-widest text-white uppercase hover:bg-emerald-900 disabled:opacity-50"
              >
                {isMailingOwnerOrderId === inspectOrder.orderId ? (
                  <Loader2 size={11} className="animate-spin" />
                ) : (
                  <Bell size={11} />
                )}
                <span>Email Details to Me</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Owner Order Alert Email Preview / Setup Modal (when SMTP/Resend isn't configured yet) */}
      {ownerAlertPreview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-burgundy-950/85 backdrop-blur-sm">
          <div className="w-full max-w-lg rounded-sm border border-alabaster/20 bg-[#FAF6EE] p-6 text-burgundy-950 shadow-2xl space-y-4">
            <div>
              <span className="font-mono text-[9px] tracking-[0.2em] text-emerald-800 uppercase">
                OWNER ORDER NOTIFICATION PREVIEW
              </span>
              <h3 className="mt-1 font-serif text-xl font-medium">
                Email Delivered To: {ownerAlertPreview.recipient}
              </h3>
              {ownerAlertPreview.reason && (
                <p className="mt-1.5 font-sans text-xs text-burgundy-950/75 leading-relaxed">
                  {ownerAlertPreview.reason}
                </p>
              )}
            </div>

            <div className="rounded-sm border border-burgundy-950/15 bg-[#F3ECE0] p-3.5 space-y-2 text-xs">
              <p className="font-mono text-[10px] text-burgundy-700">
                <strong>Subject:</strong> {ownerAlertPreview.subject}
              </p>
              <pre className="whitespace-pre-wrap font-sans text-[11px] leading-relaxed text-burgundy-950 max-h-56 overflow-y-auto">
                {ownerAlertPreview.textBody}
              </pre>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setOwnerAlertPreview(null)}
                className="rounded-sm border border-burgundy-950/20 px-4 py-2 font-mono text-[10px] tracking-widest uppercase hover:bg-burgundy-950/5"
              >
                Close
              </button>
              <button
                type="button"
                disabled={isSendingPreviewViaGmail}
                onClick={() => void handleSendOwnerPreviewViaGmail()}
                className="inline-flex items-center space-x-1.5 rounded-sm bg-emerald-800 px-4 py-2 font-mono text-[10px] tracking-widest text-white uppercase hover:bg-emerald-900 disabled:opacity-50"
              >
                {isSendingPreviewViaGmail ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Send size={12} />
                )}
                <span>Send Now via Gmail</span>
              </button>
              {ownerAlertPreview.recipient && ownerAlertPreview.recipient.includes("@") && (
                <a
                  href={buildGmailComposeUrl(
                    ownerAlertPreview.recipient,
                    ownerAlertPreview.subject,
                    ownerAlertPreview.textBody
                  )}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center space-x-1.5 rounded-sm bg-burgundy-950 px-4 py-2 font-mono text-[10px] tracking-widest text-white uppercase hover:bg-burgundy-800"
                >
                  <Mail size={12} />
                  <span>Open in Gmail</span>
                  <ExternalLink size={11} />
                </a>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Modal for Clearing All Test Orders & Activity Logs */}
      {confirmClearData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-burgundy-950/85 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-sm border border-alabaster/20 bg-[#FAF6EE] p-6 text-burgundy-950 shadow-2xl space-y-4">
            <div className="border-b border-burgundy-950/10 pb-3">
              <span className="font-mono text-[9px] tracking-[0.2em] text-red-700 uppercase">
                CLEAR TEST ORDERS &amp; LOGS
              </span>
              <h3 className="mt-1 font-serif text-xl font-medium">
                Remove All Existing Orders &amp; Activity Logs?
              </h3>
            </div>

            <p className="font-sans text-xs text-burgundy-950/80 leading-relaxed">
              This will permanently delete <strong>{allOrders.length}</strong> order(s) and{" "}
              <strong>{activityLogs.length}</strong> activity log(s) from both{" "}
              {isFirebaseAdmin ? "Firebase Firestore and the server" : "the server"} so your
              dashboard starts fresh for real live Razorpay payments. Your published Short Stories
              and admin settings will NOT be affected.
            </p>

            {!isFirebaseAdmin && (
              <p className="rounded-sm border border-amber-700/25 bg-amber-100/70 px-3 py-2 font-sans text-[11px] text-amber-950">
                Note: Sign in with your Admin Google account ({BOOTSTRAPPED_ADMIN_EMAIL}) first if
                you also want to delete orders saved in Firebase Firestore.
              </p>
            )}

            <div className="flex items-center justify-end space-x-3 pt-2">
              <button
                type="button"
                disabled={isClearingData}
                onClick={() => setConfirmClearData(false)}
                className="rounded-sm border border-burgundy-950/20 px-4 py-2 font-mono text-[10px] tracking-widest uppercase hover:bg-burgundy-950/5 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isClearingData}
                onClick={() => void handleConfirmClearTestData()}
                className="inline-flex items-center space-x-1.5 rounded-sm bg-red-700 px-4 py-2 font-mono text-[10px] tracking-widest text-white uppercase hover:bg-red-800 disabled:opacity-50"
              >
                {isClearingData ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Trash2 size={12} />
                )}
                <span>{isClearingData ? "Clearing..." : "Confirm & Clear All"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Confirmation Modal for Deleting a Single Customer Order */}
      {confirmDeleteOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-burgundy-950/85 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-sm border border-alabaster/20 bg-[#FAF6EE] p-6 text-burgundy-950 shadow-2xl space-y-4">
            <div className="border-b border-burgundy-950/10 pb-3">
              <span className="font-mono text-[9px] tracking-[0.2em] text-red-700 uppercase">
                DELETE CUSTOMER ORDER
              </span>
              <h3 className="mt-1 font-serif text-xl font-medium">
                Remove Order {confirmDeleteOrder.orderId}?
              </h3>
            </div>

            <p className="font-sans text-xs text-burgundy-950/80 leading-relaxed">
              This will permanently delete the order for{" "}
              <strong>{confirmDeleteOrder.buyerName}</strong> ({confirmDeleteOrder.buyerEmail}) of{" "}
              <strong>{formatCurrency(confirmDeleteOrder.totalCents)}</strong> from{" "}
              {isFirebaseAdmin ? "both Firebase Firestore and the server" : "the server"} and
              immediately update your Customer Orders and Total Revenue totals.
            </p>

            <div className="flex items-center justify-end space-x-3 pt-2">
              <button
                type="button"
                disabled={deletingOrderId === confirmDeleteOrder.orderId}
                onClick={() => setConfirmDeleteOrder(null)}
                className="rounded-sm border border-burgundy-950/20 px-4 py-2 font-mono text-[10px] tracking-widest uppercase hover:bg-burgundy-950/5 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingOrderId === confirmDeleteOrder.orderId}
                onClick={() => void handleDeleteSingleOrder(confirmDeleteOrder)}
                className="inline-flex items-center space-x-1.5 rounded-sm bg-red-700 px-4 py-2 font-mono text-[10px] tracking-widest text-white uppercase hover:bg-red-800 disabled:opacity-50"
              >
                {deletingOrderId === confirmDeleteOrder.orderId ? (
                  <Loader2 size={12} className="animate-spin" />
                ) : (
                  <Trash2 size={12} />
                )}
                <span>
                  {deletingOrderId === confirmDeleteOrder.orderId
                    ? "Deleting..."
                    : "Confirm Delete"}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
