import React, { useCallback, useEffect, useRef, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import { X, Check, ShieldCheck, Loader2, CreditCard, RefreshCw } from "lucide-react";
import { formatCurrency, useStore } from "../context/StoreContext";
import { placeVerifiedOrder } from "../lib/storeApi";
import { CartItem, OrderSummary } from "../types";

const PENDING_RAZORPAY_STORAGE_KEY = "vsanjana_pending_razorpay_order_v1";

interface PendingRazorpayCheckout {
  razorpayOrderId: string;
  items: CartItem[];
  buyerName: string;
  buyerEmail: string;
  buyerPhone: string;
  shippingAddress: string;
  isDirectCheckout: boolean;
  createdAtMs: number;
}

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => {
      open: () => void;
      on: (event: string, callback: (resp: any) => void) => void;
    };
  }
}

async function ensureRazorpayLoaded(): Promise<void> {
  if (window.Razorpay) return;
  await new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://checkout.razorpay.com/v1/checkout.js"]'
    );
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener(
        "error",
        () => reject(new Error("Failed to load Razorpay Checkout script.")),
        { once: true }
      );
      return;
    }
    const script = document.createElement("script");
    script.src = "https://checkout.razorpay.com/v1/checkout.js";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Failed to load Razorpay Checkout script."));
    document.head.appendChild(script);
  });
}

export default function OrderAuthModal() {
  const {
    firebaseUser,
    isGoogleSigningIn,
    signInGoogle,
    readerProfile,
    isOrderModalOpen,
    setIsOrderModalOpen,
    setIsCartOpen,
    setActiveDrawerTab,
    checkoutItems,
    isDirectCheckout,
    registerPlacedOrder,
  } = useStore();

  const [buyerName, setBuyerName] = useState("");
  const [buyerEmail, setBuyerEmail] = useState("");
  const [buyerPhone, setBuyerPhone] = useState("");
  const [shippingAddress, setShippingAddress] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [confirmedOrder, setConfirmedOrder] = useState<{
    orderId: string;
    totalCents: number;
    bookSummary: string;
    buyerName: string;
    buyerEmail: string;
    buyerPhone?: string;
    shippingAddress: string;
    razorpayPaymentId: string;
    razorpayOrderId?: string;
    paymentMethod?: string;
    paymentStatus?: string;
    items?: Array<{
      bookId: string;
      title: string;
      quantity: number;
      unitPriceCents: number;
      subtotalCents: number;
    }>;
    createdAtIso: string;
    emailSent?: boolean;
    emailMessage?: string;
    adminNotified?: boolean;
    savedToCloud?: boolean;
  } | null>(null);
  const [paymentStage, setPaymentStage] = useState<string>("");
  const [blockedWebsiteOrigin, setBlockedWebsiteOrigin] = useState<string>("");
  const [copiedBlockedOrigin, setCopiedBlockedOrigin] = useState(false);
  const [pendingRecoveryOrder, setPendingRecoveryOrder] =
    useState<PendingRazorpayCheckout | null>(null);

  const paymentHandledRef = useRef(false);
  const finalizingRef = useRef(false);
  const pollTimerRef = useRef<number | null>(null);

  const stopPaymentPolling = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const clearPendingStorage = useCallback(() => {
    try {
      window.localStorage.removeItem(PENDING_RAZORPAY_STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
    setPendingRecoveryOrder(null);
  }, []);

  const closeRazorpayOverlay = useCallback(() => {
    try {
      const containers = document.querySelectorAll(
        ".razorpay-container, iframe.razorpay-checkout-frame"
      );
      containers.forEach((el) => el.remove());
      if (document.body) {
        document.body.style.overflow = "";
      }
      if (document.documentElement) {
        document.documentElement.style.overflow = "";
      }
    } catch {
      // Ignore DOM cleanup errors
    }
  }, []);

  const applyConfirmedOrderResult = useCallback(
    async (params: {
      order: OrderSummary;
      razorpayPaymentId: string;
      razorpayOrderId?: string;
      paymentMethod?: string;
      paymentStatus?: string;
      emailSent?: boolean;
      adminNotified?: boolean;
      buyerName: string;
      buyerEmail: string;
      buyerPhone?: string;
      clearBookIds?: string[];
    }) => {
      if (paymentHandledRef.current) return;
      paymentHandledRef.current = true;
      stopPaymentPolling();
      closeRazorpayOverlay();
      clearPendingStorage();

      setPaymentStage("Saving order to database...");
      let savedToFirestore = false;
      try {
        const res = await registerPlacedOrder(
          params.order,
          {
            name: params.buyerName,
            email: params.buyerEmail,
            phone: params.buyerPhone,
          },
          params.clearBookIds
        );
        savedToFirestore = Boolean(res?.savedToFirestore);
      } catch {
        savedToFirestore = false;
      }

      const emailMessage = params.emailSent
        ? `Order confirmation email has been sent to ${params.buyerEmail}.`
        : `Payment completed & order recorded! Live status is tracked under My Orders and in the Admin Dashboard.`;

      setSubmitError("");
      setBlockedWebsiteOrigin("");
      setIsSubmitting(false);
      setPaymentStage("");
      setIsOrderModalOpen(true);
      setConfirmedOrder({
        orderId: params.order.orderId,
        totalCents: params.order.totalCents,
        bookSummary: params.order.bookSummary,
        buyerName: params.order.buyerName,
        buyerEmail: params.order.buyerEmail,
        buyerPhone: params.order.buyerPhone,
        shippingAddress: params.order.shippingAddress,
        razorpayPaymentId: params.razorpayPaymentId || params.order.razorpayPaymentId || "",
        razorpayOrderId: params.razorpayOrderId || params.order.razorpayOrderId,
        paymentMethod: params.order.paymentMethod || params.paymentMethod,
        paymentStatus: params.order.paymentStatus || params.paymentStatus || "captured",
        items: params.order.items,
        createdAtIso: params.order.createdAtIso,
        emailSent: params.emailSent,
        emailMessage,
        adminNotified: params.adminNotified,
        savedToCloud: savedToFirestore,
      });
    },
    [
      registerPlacedOrder,
      stopPaymentPolling,
      closeRazorpayOverlay,
      clearPendingStorage,
      setIsOrderModalOpen,
    ]
  );

  const tryFinalizeByRazorpayOrder = useCallback(
    async (pending: PendingRazorpayCheckout): Promise<"paid" | "failed" | "pending"> => {
      if (paymentHandledRef.current) return "paid";
      if (finalizingRef.current) return "pending";
      finalizingRef.current = true;
      try {
        const res = await fetch("/api/payments/razorpay/finalize-by-order", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            razorpayOrderId: pending.razorpayOrderId,
            items: pending.items.map((i) => ({ bookId: i.bookId, quantity: i.quantity })),
            buyerName: pending.buyerName,
            buyerEmail: pending.buyerEmail,
            buyerPhone: pending.buyerPhone,
            shippingAddress: pending.shippingAddress,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.paid && data.order) {
          await applyConfirmedOrderResult({
            order: data.order as OrderSummary,
            razorpayPaymentId: String(data.razorpayPaymentId || data.order.razorpayPaymentId || ""),
            razorpayOrderId: String(data.razorpayOrderId || pending.razorpayOrderId),
            paymentMethod: data.paymentMethod,
            paymentStatus: data.paymentStatus,
            emailSent: Boolean(data.emailSent),
            adminNotified: Boolean(data.adminNotified),
            buyerName: pending.buyerName,
            buyerEmail: pending.buyerEmail,
            buyerPhone: pending.buyerPhone,
            clearBookIds: !pending.isDirectCheckout
              ? pending.items.map((i) => i.bookId)
              : undefined,
          });
          return "paid";
        }
        if (data?.latestStatus === "failed") {
          const errDesc = String(
            data.error || "Payment failed at Razorpay gateway. Please try again."
          );
          const isDomainBlock =
            data?.errorReason === "payment_risk_check_failed" ||
            /website does not match/i.test(errDesc);
          if (isDomainBlock) {
            const originUrl = window.location.origin;
            stopPaymentPolling();
            closeRazorpayOverlay();
            clearPendingStorage();
            setIsSubmitting(false);
            setPaymentStage("");
            setBlockedWebsiteOrigin(originUrl);
            setSubmitError(
              `Razorpay blocked this live payment because ${originUrl} is not registered in your Razorpay Dashboard (Account & Settings → Business Website Details). Add this URL in Razorpay Dashboard; any deducted UPI amount is auto-refunded.`
            );
          } else {
            setSubmitError(errDesc);
          }
          return "failed";
        }
        return "pending";
      } catch {
        return "pending";
      } finally {
        finalizingRef.current = false;
      }
    },
    [applyConfirmedOrderResult, stopPaymentPolling, closeRazorpayOverlay, clearPendingStorage]
  );

  // Recover pending Razorpay payment if a mobile UPI app / redirect reloaded the page
  useEffect(() => {
    let raw: string | null = null;
    try {
      raw = window.localStorage.getItem(PENDING_RAZORPAY_STORAGE_KEY);
    } catch {
      raw = null;
    }
    if (!raw) return;

    let parsed: PendingRazorpayCheckout | null = null;
    try {
      parsed = JSON.parse(raw) as PendingRazorpayCheckout;
    } catch {
      clearPendingStorage();
      return;
    }

    if (
      !parsed?.razorpayOrderId ||
      Date.now() - Number(parsed.createdAtMs || 0) > 30 * 60 * 1000
    ) {
      clearPendingStorage();
      return;
    }

    const pendingSnapshot = parsed;
    void tryFinalizeByRazorpayOrder(pendingSnapshot).then((result) => {
      if (result === "paid") {
        setIsOrderModalOpen(true);
      } else {
        setPendingRecoveryOrder(pendingSnapshot);
      }
    });
  }, [clearPendingStorage, tryFinalizeByRazorpayOrder, setIsOrderModalOpen]);

  useEffect(() => {
    if (firebaseUser) {
      if (firebaseUser.displayName) setBuyerName(firebaseUser.displayName);
      if (firebaseUser.email) setBuyerEmail(firebaseUser.email);
    } else if (readerProfile) {
      setBuyerName((prev) => prev || readerProfile.name || "");
      setBuyerEmail((prev) => prev || readerProfile.email || "");
    }
    if (readerProfile?.phone) {
      setBuyerPhone((prev) => prev || readerProfile.phone || "");
    }
  }, [firebaseUser?.uid, firebaseUser?.email, firebaseUser?.displayName, readerProfile]);

  useEffect(() => {
    if (!isOrderModalOpen) {
      stopPaymentPolling();
      paymentHandledRef.current = false;
      finalizingRef.current = false;
      setSubmitError("");
      setBlockedWebsiteOrigin("");
      setCopiedBlockedOrigin(false);
      setConfirmedOrder(null);
      setPaymentStage("");
      setIsSubmitting(false);
    }
  }, [isOrderModalOpen, stopPaymentPolling]);

  const totalItems = checkoutItems.reduce((sum, i) => sum + i.quantity, 0);
  const totalCents = checkoutItems.reduce((sum, i) => sum + i.priceCents * i.quantity, 0);

  const handleConfirmOrder = async (e: React.FormEvent) => {
    e.preventDefault();

    let activeUser = firebaseUser;
    if (!activeUser?.emailVerified) {
      activeUser = await signInGoogle({ selectAccount: true });
      if (!activeUser?.emailVerified) {
        setSubmitError("Please sign in with your Google account so your paid order is saved to the database.");
        return;
      }
    }

    const trimmedName = (buyerName || activeUser.displayName || "").trim();
    const trimmedEmail = (buyerEmail || activeUser.email || "").trim();
    const trimmedAddr = shippingAddress.trim();
    const digitsOnly = buyerPhone.replace(/[^0-9]/g, "");

    if (!trimmedName || !trimmedEmail || trimmedAddr.length < 5) {
      setSubmitError("Please provide your full name, email, and complete shipping address.");
      return;
    }

    if (digitsOnly.length < 10) {
      setSubmitError("Please provide a valid 10-digit mobile number for UPI & order updates.");
      return;
    }

    const formattedContact =
      digitsOnly.length === 10 ? `+91${digitsOnly}` : `+${digitsOnly}`;

    paymentHandledRef.current = false;
    finalizingRef.current = false;
    stopPaymentPolling();
    setIsSubmitting(true);
    setSubmitError("");
    setPaymentStage("Creating Razorpay order...");

    try {
      await ensureRazorpayLoaded();
      if (!window.Razorpay) {
        throw new Error("Razorpay Checkout failed to initialize. Please refresh and try again.");
      }

      // Step 1: Create authoritative Razorpay order on server (storing full shipping metadata in notes)
      const createRes = await fetch("/api/payments/razorpay/create-order", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: checkoutItems.map((i) => ({ bookId: i.bookId, quantity: i.quantity })),
          buyerName: trimmedName,
          buyerEmail: trimmedEmail,
          buyerPhone: formattedContact,
          shippingAddress: trimmedAddr,
        }),
      });
      const orderPayload = await createRes.json().catch(() => ({}));
      if (!createRes.ok || !orderPayload.razorpayOrderId) {
        throw new Error(orderPayload.error || "Unable to initiate Razorpay payment.");
      }

      const pendingCheckout: PendingRazorpayCheckout = {
        razorpayOrderId: String(orderPayload.razorpayOrderId),
        items: checkoutItems,
        buyerName: trimmedName,
        buyerEmail: trimmedEmail,
        buyerPhone: formattedContact,
        shippingAddress: trimmedAddr,
        isDirectCheckout,
        createdAtMs: Date.now(),
      };
      setPendingRecoveryOrder(pendingCheckout);
      try {
        window.localStorage.setItem(
          PENDING_RAZORPAY_STORAGE_KEY,
          JSON.stringify(pendingCheckout)
        );
      } catch {
        // Ignore storage quota errors
      }

      setPaymentStage("Waiting for payment in Razorpay...");

      // Start background Razorpay status polling so UPI QR / app payments always reflect immediately
      pollTimerRef.current = window.setInterval(() => {
        if (!paymentHandledRef.current) {
          void tryFinalizeByRazorpayOrder(pendingCheckout);
        }
      }, 2500);

      // Step 2: Launch Razorpay Checkout modal with +91 contact prefill & UPI-first display config
      const rzp = new window.Razorpay({
        key: orderPayload.keyId,
        amount: orderPayload.amount,
        currency: orderPayload.currency || "INR",
        name: "V Sanjana — Editions",
        description: checkoutItems.map((i) => `${i.title} × ${i.quantity}`).join(", "),
        order_id: orderPayload.razorpayOrderId,
        prefill: {
          name: trimmedName,
          email: trimmedEmail,
          contact: formattedContact,
        },
        config: {
          display: {
            blocks: {
              upi_block: {
                name: "Pay using UPI (Apps / QR / UPI ID)",
                instruments: [{ method: "upi" }],
              },
              other_methods: {
                name: "Cards, NetBanking & Wallets",
                instruments: [
                  { method: "card" },
                  { method: "netbanking" },
                  { method: "wallet" },
                ],
              },
            },
            sequence: ["block.upi_block", "block.other_methods"],
            preferences: {
              show_default_blocks: true,
            },
          },
        },
        notes: {
          shippingAddress: trimmedAddr.slice(0, 250),
          phone: formattedContact,
        },
        theme: {
          color: "#2C0C0E",
        },
        modal: {
          ondismiss: () => {
            if (paymentHandledRef.current) return;
            void (async () => {
              setPaymentStage("Verifying payment status with Razorpay...");
              let status = await tryFinalizeByRazorpayOrder(pendingCheckout);
              if (status === "pending") {
                await new Promise((r) => setTimeout(r, 1500));
                if (!paymentHandledRef.current) {
                  status = await tryFinalizeByRazorpayOrder(pendingCheckout);
                }
              }
              if (paymentHandledRef.current || status === "paid") return;
              stopPaymentPolling();
              setIsSubmitting(false);
              setPaymentStage("");
              if (status === "pending") {
                setSubmitError(
                  "Payment window closed before confirmation. If money was deducted, click \"I Already Paid — Verify Payment\" below."
                );
              }
            })();
          },
        },
        handler: async (response: {
          razorpay_order_id: string;
          razorpay_payment_id: string;
          razorpay_signature: string;
        }) => {
          if (paymentHandledRef.current) return;
          finalizingRef.current = true;
          stopPaymentPolling();
          try {
            setPaymentStage("Verifying payment signature...");
            const verifyRes = await fetch("/api/payments/razorpay/verify", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                razorpay_order_id: response.razorpay_order_id,
                razorpay_payment_id: response.razorpay_payment_id,
                razorpay_signature: response.razorpay_signature,
              }),
            });
            const verifyData = await verifyRes.json().catch(() => ({}));
            if (!verifyRes.ok || !verifyData.verified) {
              throw new Error(verifyData.error || "Payment verification failed.");
            }

            setPaymentStage("Recording verified order...");
            const result = await placeVerifiedOrder({
              items: checkoutItems,
              buyerName: trimmedName,
              buyerEmail: trimmedEmail,
              buyerPhone: formattedContact,
              shippingAddress: trimmedAddr,
              razorpayOrderId: verifyData.razorpayOrderId,
              razorpayPaymentId: verifyData.razorpayPaymentId,
              razorpaySignature: response.razorpay_signature,
              paymentStatus: verifyData.paymentStatus,
              paymentMethod: verifyData.paymentMethod,
            });

            await applyConfirmedOrderResult({
              order: result.order,
              razorpayPaymentId: verifyData.razorpayPaymentId,
              razorpayOrderId: verifyData.razorpayOrderId,
              paymentMethod: result.order.paymentMethod || verifyData.paymentMethod,
              paymentStatus: result.order.paymentStatus || verifyData.paymentStatus,
              emailSent: result.emailSent,
              adminNotified: result.adminNotified,
              buyerName: trimmedName,
              buyerEmail: trimmedEmail,
              buyerPhone: buyerPhone,
              clearBookIds: !isDirectCheckout
                ? checkoutItems.map((i) => i.bookId)
                : undefined,
            });
          } catch (err: any) {
            finalizingRef.current = false;
            const fallbackStatus = await tryFinalizeByRazorpayOrder(pendingCheckout);
            if (fallbackStatus !== "paid") {
              setSubmitError(
                err?.message || "Payment succeeded, but order confirmation failed. Click Verify Payment below."
              );
              setIsSubmitting(false);
              setPaymentStage("");
            }
          }
        },
      });

      rzp.on("payment.failed", (resp: any) => {
        if (paymentHandledRef.current) return;
        const errDesc = String(
          resp?.error?.description ||
            "Payment was declined by Razorpay. Please try another method."
        );
        const isDomainBlock =
          resp?.error?.reason === "payment_risk_check_failed" ||
          /website does not match/i.test(errDesc);
        stopPaymentPolling();
        setIsSubmitting(false);
        setPaymentStage("");
        if (isDomainBlock) {
          const originUrl = window.location.origin;
          closeRazorpayOverlay();
          clearPendingStorage();
          setBlockedWebsiteOrigin(originUrl);
          setSubmitError(
            `Razorpay blocked this live payment because ${originUrl} is not registered in your Razorpay Dashboard (Account & Settings → Business Website Details). Add this URL in Razorpay Dashboard; any deducted UPI amount is auto-refunded.`
          );
        } else {
          setSubmitError(errDesc);
        }
      });

      rzp.open();
    } catch (err: any) {
      stopPaymentPolling();
      setSubmitError(err?.message || "Unable to start Razorpay checkout. Please try again.");
      setIsSubmitting(false);
      setPaymentStage("");
    }
  };

  return (
    <AnimatePresence>
      {isOrderModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setIsOrderModalOpen(false)}
            className="absolute inset-0 bg-burgundy-950/85 backdrop-blur-sm"
          />

          {/* Modal */}
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: 15 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 15 }}
            transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
            className="relative max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-sm border border-burgundy-950/15 bg-[#FAF6EE] p-8 text-burgundy-950 shadow-2xl md:p-10 select-text"
          >
            <button
              onClick={() => setIsOrderModalOpen(false)}
              className="absolute top-4 right-4 p-1 text-burgundy-950/40 transition-colors hover:text-burgundy-950"
              aria-label="Close order modal"
            >
              <X size={18} />
            </button>

            {/* Header */}
            <div className="mb-6 flex items-center justify-between border-b border-burgundy-950/10 pb-4 pr-6">
              <div className="flex items-center space-x-2">
                <div className="h-2 w-2 rounded-full bg-emerald-600" />
                <span className="font-mono text-[9px] font-semibold tracking-widest uppercase">
                  Direct Edition Acquisition
                </span>
              </div>
            </div>

            {confirmedOrder ? (
              <div className="space-y-4 py-2">
                <div className="text-center space-y-2">
                  <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                    <Check size={24} />
                  </div>
                  <span className="inline-block rounded-sm border border-emerald-700/25 bg-emerald-100 px-3 py-1 font-mono text-[10px] font-semibold tracking-[0.2em] text-emerald-900 uppercase">
                    PAYMENT DONE &amp; ORDER CONFIRMED
                  </span>
                  <h3 className="font-serif text-2xl font-light text-burgundy-950">
                    Thank you, {confirmedOrder.buyerName}
                  </h3>
                </div>

                {/* Specific Order Details Receipt */}
                <div className="rounded-sm border border-burgundy-950/15 bg-[#F3ECE0] p-4 space-y-3 text-xs text-burgundy-950">
                  <div className="flex items-center justify-between border-b border-burgundy-950/10 pb-2">
                    <span className="font-mono text-[9px] tracking-widest text-burgundy-700 uppercase">
                      Order ID
                    </span>
                    <span className="font-mono text-[11px] font-semibold">
                      {confirmedOrder.orderId}
                    </span>
                  </div>

                  {/* Itemized Books */}
                  <div className="space-y-1.5 border-b border-burgundy-950/10 pb-2.5">
                    <span className="block font-mono text-[9px] tracking-widest text-burgundy-700 uppercase">
                      Items Ordered
                    </span>
                    {confirmedOrder.items && confirmedOrder.items.length > 0 ? (
                      confirmedOrder.items.map((item) => (
                        <div
                          key={item.bookId}
                          className="flex items-center justify-between text-xs"
                        >
                          <span className="font-serif text-sm">
                            {item.title} × {item.quantity}
                          </span>
                          <span className="font-mono font-semibold">
                            {formatCurrency(item.subtotalCents)}
                          </span>
                        </div>
                      ))
                    ) : (
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-serif text-sm">{confirmedOrder.bookSummary}</span>
                        <span className="font-mono font-semibold">
                          {formatCurrency(confirmedOrder.totalCents)}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between pt-1 border-t border-burgundy-950/10">
                      <span className="font-mono text-[9px] tracking-wider uppercase text-burgundy-950/70">
                        Total Paid
                      </span>
                      <span className="font-serif text-base font-semibold text-emerald-800">
                        {formatCurrency(confirmedOrder.totalCents)}
                      </span>
                    </div>
                  </div>

                  {/* Customer & Delivery Specifics */}
                  <div className="space-y-1 border-b border-burgundy-950/10 pb-2.5">
                    <div className="flex justify-between gap-2">
                      <span className="font-mono text-[9px] uppercase text-burgundy-700">
                        Email
                      </span>
                      <span className="font-mono text-[10px] text-right">
                        {confirmedOrder.buyerEmail}
                      </span>
                    </div>
                    {confirmedOrder.buyerPhone && (
                      <div className="flex justify-between gap-2">
                        <span className="font-mono text-[9px] uppercase text-burgundy-700">
                          Mobile
                        </span>
                        <span className="font-mono text-[10px] text-right">
                          {confirmedOrder.buyerPhone}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-between gap-3">
                      <span className="font-mono text-[9px] uppercase text-burgundy-700 shrink-0">
                        Shipping
                      </span>
                      <span className="font-sans text-[11px] text-right leading-snug">
                        {confirmedOrder.shippingAddress}
                      </span>
                    </div>
                  </div>

                  {/* Payment Reference */}
                  <div className="space-y-1 font-mono text-[10px]">
                    <div className="flex justify-between gap-2">
                      <span className="text-burgundy-700 uppercase text-[9px]">Payment Status</span>
                      <span className="font-semibold text-emerald-800 uppercase">
                        PAYMENT DONE ({(confirmedOrder.paymentStatus || "CAPTURED").toUpperCase()})
                      </span>
                    </div>
                    <div className="flex justify-between gap-2">
                      <span className="text-burgundy-700 uppercase text-[9px]">Payment ID</span>
                      <span className="text-emerald-900 font-semibold">
                        {confirmedOrder.razorpayPaymentId}
                      </span>
                    </div>
                    {confirmedOrder.paymentMethod && (
                      <div className="flex justify-between gap-2">
                        <span className="text-burgundy-700 uppercase text-[9px]">Method</span>
                        <span className="uppercase">{confirmedOrder.paymentMethod}</span>
                      </div>
                    )}
                  </div>
                </div>

                {confirmedOrder.emailMessage && (
                  <p className="text-center font-mono text-[10px] tracking-wide text-emerald-800">
                    {confirmedOrder.emailMessage}
                  </p>
                )}

                {!firebaseUser && !confirmedOrder.savedToCloud && (
                  <div className="flex items-center justify-between gap-3 rounded-sm border border-burgundy-950/15 bg-[#F3ECE0] px-3.5 py-2.5">
                    <span className="font-sans text-[11px] text-burgundy-950/80">
                      Sign in with Google to also link this receipt to your cloud account
                    </span>
                    <button
                      type="button"
                      disabled={isGoogleSigningIn}
                      onClick={() =>
                        void signInGoogle().then((u) => {
                          if (u) {
                            setConfirmedOrder((prev) =>
                              prev ? { ...prev, savedToCloud: true } : prev
                            );
                          }
                        })
                      }
                      className="shrink-0 rounded-sm border border-burgundy-950/15 bg-white px-3 py-1.5 font-sans text-[11px] font-medium text-[#1F1F1F] shadow-sm hover:bg-neutral-50 disabled:opacity-50"
                    >
                      {isGoogleSigningIn ? "Signing in..." : "Save to Google"}
                    </button>
                  </div>
                )}

                <div className="mt-4 flex flex-col gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      setIsOrderModalOpen(false);
                      setActiveDrawerTab("orders");
                      setIsCartOpen(true);
                    }}
                    className="w-full rounded-sm bg-burgundy-950 py-3 font-mono text-[10px] tracking-widest text-white uppercase transition-colors hover:bg-burgundy-800"
                  >
                    Track Order in My Orders
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsOrderModalOpen(false)}
                    className="w-full rounded-sm border border-burgundy-950/20 py-2.5 font-mono text-[10px] tracking-widest text-burgundy-950 uppercase transition-colors hover:bg-burgundy-950/5"
                  >
                    Return to Bibliography
                  </button>
                </div>
              </div>
            ) : (
              <div>
                <div className="mb-5">
                  <span className="font-mono text-[8px] tracking-[0.2em] text-burgundy-700 uppercase">
                    EDITION CHECKOUT // SHIPPING &amp; PAYMENT
                  </span>
                  <h3 className="mt-1 font-serif text-2xl font-light tracking-wide text-burgundy-950 uppercase">
                    Complete Your Order
                  </h3>
                </div>

                {/* Firebase Google Account Verification Strip (Required for Cloud Database Sync) */}
                <div className="mb-5 rounded-sm border border-burgundy-950/15 bg-[#F3ECE0] px-4 py-3">
                  {firebaseUser ? (
                    <div className="flex items-center justify-between gap-3">
                      <div className="flex items-center space-x-2 text-xs text-emerald-900 min-w-0">
                        <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-600" />
                        <span className="truncate">
                          Signed in as <strong>{firebaseUser.email}</strong> — order saves directly
                          to database
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={isGoogleSigningIn}
                        onClick={() => void signInGoogle({ selectAccount: true })}
                        className="shrink-0 font-mono text-[9px] tracking-wider text-burgundy-700 uppercase underline hover:text-burgundy-950 disabled:opacity-50"
                      >
                        Switch Account
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <p className="font-sans text-xs text-burgundy-950/85 leading-relaxed">
                        Sign in with your Google account first so your order is automatically saved
                        to our cloud database after Razorpay payment.
                      </p>
                      <button
                        type="button"
                        disabled={isGoogleSigningIn}
                        onClick={() => void signInGoogle({ selectAccount: true })}
                        className="inline-flex w-full items-center justify-center space-x-2 rounded-sm border border-burgundy-950/20 bg-white px-4 py-2.5 font-sans text-xs font-medium text-[#1F1F1F] shadow-sm hover:bg-neutral-50 disabled:opacity-50"
                      >
                        {isGoogleSigningIn ? (
                          <Loader2 size={14} className="animate-spin text-[#4285F4]" />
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
                        <span>Sign in with Google to Continue</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Items summary */}
                <div className="mb-5 space-y-2 rounded-sm border border-burgundy-950/10 bg-[#F3ECE0] p-4">
                  {checkoutItems.map((item) => (
                    <div
                      key={item.bookId}
                      className="flex items-center justify-between text-xs text-burgundy-950"
                    >
                      <span className="font-serif text-sm">
                        {item.title} × {item.quantity}
                      </span>
                      <div className="flex items-baseline space-x-2">
                        <span className="font-mono text-xs font-semibold">
                          {formatCurrency(item.priceCents * item.quantity)}
                        </span>
                      </div>
                    </div>
                  ))}
                  <div className="flex items-center justify-between border-t border-burgundy-950/10 pt-2">
                    <span className="font-mono text-[9px] tracking-widest text-burgundy-950/60 uppercase">
                      Total ({totalItems} {totalItems === 1 ? "book" : "books"})
                    </span>
                    <span className="font-serif text-lg font-semibold text-burgundy-950">
                      {formatCurrency(totalCents)}
                    </span>
                  </div>
                </div>

                <form onSubmit={handleConfirmOrder} className="space-y-4">
                  <div>
                    <label className="mb-1 block font-mono text-[9px] tracking-wider text-burgundy-950/60 uppercase">
                      Full Name
                    </label>
                    <input
                      type="text"
                      required
                      maxLength={120}
                      value={buyerName}
                      onChange={(e) => setBuyerName(e.target.value)}
                      placeholder="Your full name"
                      className="w-full rounded-sm border border-burgundy-950/15 bg-[#F3ECE0] px-4 py-2 text-sm font-sans placeholder-burgundy-950/35 focus:border-burgundy-950 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block font-mono text-[9px] tracking-wider text-burgundy-950/60 uppercase">
                      Email Address (For Order Confirmation &amp; Status Updates)
                    </label>
                    <input
                      type="email"
                      required
                      maxLength={200}
                      value={buyerEmail}
                      onChange={(e) => setBuyerEmail(e.target.value)}
                      placeholder="you@example.com"
                      className="w-full rounded-sm border border-burgundy-950/15 bg-[#F3ECE0] px-4 py-2 text-sm font-sans placeholder-burgundy-950/35 focus:border-burgundy-950 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block font-mono text-[9px] tracking-wider text-burgundy-950/60 uppercase">
                      Mobile Number (For UPI &amp; Delivery Updates)
                    </label>
                    <input
                      type="tel"
                      required
                      maxLength={15}
                      value={buyerPhone}
                      onChange={(e) => setBuyerPhone(e.target.value)}
                      placeholder="10-digit mobile number (e.g. 9876543210)"
                      className="w-full rounded-sm border border-burgundy-950/15 bg-[#F3ECE0] px-4 py-2 text-sm font-sans placeholder-burgundy-950/35 focus:border-burgundy-950 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block font-mono text-[9px] tracking-wider text-burgundy-950/60 uppercase">
                      Shipping Address
                    </label>
                    <textarea
                      required
                      rows={3}
                      minLength={5}
                      maxLength={500}
                      value={shippingAddress}
                      onChange={(e) => setShippingAddress(e.target.value)}
                      placeholder="House / Street / City / Postal Code / Country"
                      className="w-full resize-none rounded-sm border border-burgundy-950/15 bg-[#F3ECE0] px-4 py-2 text-sm font-sans placeholder-burgundy-950/35 focus:border-burgundy-950 focus:outline-none"
                    />
                  </div>

                  {submitError && (
                    <div className="rounded-sm border border-red-200 bg-red-50 px-3 py-2.5 text-xs text-red-800 space-y-2">
                      <p>{submitError}</p>
                      {blockedWebsiteOrigin && (
                        <div className="flex flex-wrap items-center gap-2 pt-0.5">
                          <code className="rounded bg-white/80 px-2 py-1 font-mono text-[10px] text-burgundy-950 border border-red-200 break-all">
                            {blockedWebsiteOrigin}
                          </code>
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(blockedWebsiteOrigin);
                              setCopiedBlockedOrigin(true);
                              window.setTimeout(() => setCopiedBlockedOrigin(false), 2500);
                            }}
                            className="rounded-sm border border-burgundy-950/20 bg-white px-2.5 py-1 font-mono text-[9px] font-semibold tracking-wider text-burgundy-950 uppercase hover:bg-burgundy-950 hover:text-white"
                          >
                            {copiedBlockedOrigin ? "Copied URL" : "Copy Website URL"}
                          </button>
                        </div>
                      )}
                      {pendingRecoveryOrder && (
                        <button
                          type="button"
                          disabled={isSubmitting}
                          onClick={() => {
                            setIsSubmitting(true);
                            setPaymentStage("Verifying payment with Razorpay...");
                            void tryFinalizeByRazorpayOrder(pendingRecoveryOrder).then((status) => {
                              if (status !== "paid") {
                                setIsSubmitting(false);
                                setPaymentStage("");
                                if (status === "pending") {
                                  setSubmitError(
                                    "Razorpay still shows this order as unpaid. If you just paid, wait 5 seconds and click Verify Payment again."
                                  );
                                }
                              }
                            });
                          }}
                          className="inline-flex items-center space-x-1.5 rounded-sm border border-emerald-700/30 bg-emerald-700 px-3 py-1.5 font-mono text-[9px] font-semibold tracking-wider text-white uppercase hover:bg-emerald-800 disabled:opacity-50"
                        >
                          <RefreshCw size={11} className={isSubmitting ? "animate-spin" : ""} />
                          <span>I Already Paid — Verify Payment</span>
                        </button>
                      )}
                    </div>
                  )}

                  <button
                    type="submit"
                    disabled={isSubmitting || checkoutItems.length === 0}
                    className="flex w-full items-center justify-center space-x-2 rounded-sm bg-burgundy-950 py-3 font-mono text-[10px] tracking-[0.2em] text-white uppercase transition-colors hover:bg-burgundy-800 disabled:opacity-50"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 size={14} className="animate-spin" />
                        <span>{paymentStage || "PROCESSING PAYMENT..."}</span>
                      </>
                    ) : (
                      <>
                        <CreditCard size={14} />
                        <span>PAY {formatCurrency(totalCents)} WITH RAZORPAY</span>
                      </>
                    )}
                  </button>

                  <p className="flex items-center justify-center space-x-1.5 font-mono text-[9px] tracking-wider text-burgundy-950/50 uppercase">
                    <ShieldCheck size={12} />
                    <span>Secured by Razorpay UPI, Cards &amp; NetBanking</span>
                  </p>
                </form>
              </div>
            )}
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
