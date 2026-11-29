import React, { useEffect, useState } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  ShoppingCart,
  X,
  Plus,
  Minus,
  Trash2,
  ArrowUpRight,
  Package,
  ShieldCheck,
  RefreshCw,
  Mail,
  Loader2,
  CheckCircle2,
} from "lucide-react";
import { formatCurrency, useStore } from "../context/StoreContext";
import { requestCustomerOrderStatusEmail } from "../lib/storeApi";
import { BOOKS } from "../data";

export default function CartDrawer() {
  const {
    firebaseUser,
    isGoogleSigningIn,
    googleAuthError,
    signInGoogle,
    signOutAccount,
    readerProfile,
    setReaderProfile,
    cartItems,
    totalCartItems,
    cartSubtotalCents,
    addToCart,
    updateCartQuantity,
    removeFromCart,
    isCartOpen,
    setIsCartOpen,
    activeDrawerTab,
    setActiveDrawerTab,
    startOrderFlow,
    orders,
    isLoadingOrders,
    refreshOrders,
  } = useStore();

  const [lookupEmail, setLookupEmail] = useState(readerProfile?.email || "");
  const [mailingOrderId, setMailingOrderId] = useState<string | null>(null);
  const [orderMailNotice, setOrderMailNotice] = useState<
    Record<string, { ok: boolean; text: string }>
  >({});

  useEffect(() => {
    if (readerProfile?.email) {
      setLookupEmail(readerProfile.email);
    }
  }, [readerProfile?.email]);

  useEffect(() => {
    if (!isCartOpen || activeDrawerTab !== "orders") return;
    void refreshOrders();
    const interval = window.setInterval(() => {
      void refreshOrders();
    }, 8000);
    return () => window.clearInterval(interval);
  }, [isCartOpen, activeDrawerTab, refreshOrders]);

  const handleLookupOrders = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = lookupEmail.trim();
    if (!trimmed || !trimmed.includes("@")) return;
    setReaderProfile({
      name: readerProfile?.name || "Reader",
      email: trimmed,
      phone: readerProfile?.phone,
    });
    await refreshOrders(trimmed);
  };

  const handleRequestStatusEmail = async (orderId: string, buyerEmail: string) => {
    setMailingOrderId(orderId);
    try {
      const result = await requestCustomerOrderStatusEmail(orderId, buyerEmail);
      setOrderMailNotice((prev) => ({
        ...prev,
        [orderId]: { ok: result.sent, text: result.message },
      }));
      if (result.sent) {
        await refreshOrders();
      }
    } catch (err: any) {
      setOrderMailNotice((prev) => ({
        ...prev,
        [orderId]: { ok: false, text: err?.message || "Unable to send status email." },
      }));
    } finally {
      setMailingOrderId(null);
    }
  };

  return (
    <AnimatePresence>
      {isCartOpen && (
        <div className="fixed inset-0 z-50 flex justify-end">
          {/* Backdrop */}
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setIsCartOpen(false)}
            className="absolute inset-0 bg-burgundy-950/80 backdrop-blur-sm"
          />

          {/* Slide-over Panel */}
          <motion.aside
            initial={{ x: "100%" }}
            animate={{ x: 0 }}
            exit={{ x: "100%" }}
            transition={{ duration: 0.45, ease: [0.16, 1, 0.3, 1] }}
            className="relative z-10 flex h-full w-full max-w-md flex-col border-l border-alabaster/15 bg-burgundy-950 text-alabaster shadow-2xl"
          >
            {/* Header */}
            <div className="flex items-center justify-between border-b border-alabaster/10 px-6 py-5">
              <div className="flex items-center space-x-3">
                <ShoppingCart size={18} className="text-alabaster" />
                <div>
                  <span className="block font-mono text-[8px] tracking-[0.3em] text-rose-muted uppercase">
                    V SANJANA EDITIONS
                  </span>
                  <h3 className="font-serif text-xl font-light tracking-wide text-alabaster">
                    BOOK BAG
                  </h3>
                </div>
              </div>

              <button
                onClick={() => setIsCartOpen(false)}
                className="p-1.5 text-rose-cream/60 transition-colors hover:text-alabaster"
                aria-label="Close cart"
              >
                <X size={20} />
              </button>
            </div>

            {/* Firebase Google Account / Reader Session Strip */}
            <div className="border-b border-alabaster/10 bg-burgundy-900/50 px-6 py-3 space-y-2">
              {firebaseUser ? (
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center space-x-1.5">
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      <p className="truncate font-sans text-xs font-medium text-alabaster">
                        {firebaseUser.displayName || readerProfile?.name || "Reader"}
                      </p>
                    </div>
                    <p className="truncate font-mono text-[9px] text-rose-muted">
                      {firebaseUser.email} • Cloud Synced
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void signOutAccount()}
                    className="shrink-0 border border-alabaster/20 px-2.5 py-1 font-mono text-[9px] tracking-wider text-rose-cream uppercase transition-colors hover:border-alabaster/45 hover:text-alabaster"
                  >
                    SIGN OUT
                  </button>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-sans text-[11px] text-rose-cream/85">
                      Sign in with Google to sync your cart &amp; orders
                    </p>
                    {readerProfile?.email && (
                      <p className="truncate font-mono text-[9px] text-rose-muted">
                        Guest email: {readerProfile.email}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={isGoogleSigningIn}
                    onClick={() => void signInGoogle()}
                    className="shrink-0 inline-flex items-center space-x-2 rounded-sm bg-white px-3 py-1.5 font-sans text-[11px] font-medium text-[#1F1F1F] shadow-sm transition-opacity hover:opacity-95 disabled:opacity-50"
                  >
                    {isGoogleSigningIn ? (
                      <Loader2 size={12} className="animate-spin text-[#4285F4]" />
                    ) : (
                      <svg viewBox="0 0 48 48" className="h-3.5 w-3.5 shrink-0" aria-hidden="true">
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
                    <span>Sign in</span>
                  </button>
                </div>
              )}
              {googleAuthError && (
                <p className="font-sans text-[10px] text-amber-200">{googleAuthError}</p>
              )}
            </div>

            {/* Tabs (Customer Only: Cart & My Orders) */}
            <div className="grid grid-cols-2 border-b border-alabaster/10">
              <button
                onClick={() => setActiveDrawerTab("cart")}
                className={`py-3 font-mono text-[10px] tracking-[0.2em] uppercase transition-colors ${
                  activeDrawerTab === "cart"
                    ? "border-b-2 border-alabaster bg-burgundy-900/40 text-alabaster"
                    : "text-rose-muted hover:text-rose-cream"
                }`}
              >
                CART ({totalCartItems})
              </button>
              <button
                onClick={() => setActiveDrawerTab("orders")}
                className={`py-3 font-mono text-[10px] tracking-[0.2em] uppercase transition-colors ${
                  activeDrawerTab === "orders"
                    ? "border-b-2 border-alabaster bg-burgundy-900/40 text-alabaster"
                    : "text-rose-muted hover:text-rose-cream"
                }`}
              >
                MY ORDERS ({orders.length})
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto px-6 py-6">
              {activeDrawerTab === "cart" ? (
                cartItems.length === 0 ? (
                  <div className="flex h-full flex-col items-center justify-center py-12 text-center">
                    <div className="flex h-14 w-14 items-center justify-center rounded-full border border-alabaster/15 bg-burgundy-900/60 text-rose-cream">
                      <ShoppingCart size={22} />
                    </div>
                    <h4 className="mt-5 font-serif text-xl font-light text-alabaster">
                      Your cart is empty
                    </h4>
                    <p className="mt-2 max-w-xs font-sans text-xs font-light leading-relaxed text-rose-cream/70">
                      Add a copy of V Sanjana&apos;s edition to begin your order.
                    </p>
                    {BOOKS[0] && (
                      <button
                        onClick={() => void addToCart(BOOKS[0], 1)}
                        className="mt-6 inline-flex items-center space-x-2 border border-alabaster bg-alabaster px-5 py-2.5 font-mono text-[10px] tracking-widest text-burgundy-950 uppercase transition-colors hover:bg-transparent hover:text-alabaster"
                      >
                        <ShoppingCart size={12} />
                        <span>
                          ADD {BOOKS[0].title} — {BOOKS[0].price || "₹199"}
                        </span>
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-4">
                    {cartItems.map((item) => {
                      const catalogBook = BOOKS.find((b) => b.id === item.bookId);
                      return (
                      <div
                        key={item.bookId}
                        className="flex gap-4 border border-alabaster/10 bg-burgundy-900/40 p-4 rounded-sm"
                      >
                        <img
                          src={item.coverImage}
                          alt={item.title}
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            const target = e.target as HTMLImageElement;
                            target.src =
                              "https://images.unsplash.com/photo-1519681393784-d120267933ba?auto=format&fit=crop&w=400&q=80";
                          }}
                          className="h-24 w-16 shrink-0 rounded-sm border border-alabaster/10 object-cover"
                        />

                        <div className="flex flex-1 flex-col justify-between">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <h4 className="font-serif text-base font-medium tracking-wide text-alabaster">
                                {item.title}
                              </h4>
                              <div className="mt-0.5 flex items-center space-x-2 font-mono text-[10px]">
                                {catalogBook?.originalPrice && (
                                  <span className="text-rose-muted line-through">
                                    {catalogBook.originalPrice}
                                  </span>
                                )}
                                <span className="text-alabaster">
                                  {formatCurrency(item.priceCents)} each
                                </span>
                                {catalogBook?.discountLabel && (
                                  <span className="text-emerald-300">
                                    {catalogBook.discountLabel}
                                  </span>
                                )}
                              </div>
                            </div>
                            <button
                              onClick={() => void removeFromCart(item.bookId)}
                              className="p-1 text-rose-muted transition-colors hover:text-alabaster"
                              aria-label={`Remove ${item.title}`}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>

                          <div className="mt-3 flex items-center justify-between">
                            <div className="flex items-center border border-alabaster/15 bg-burgundy-950">
                              <button
                                onClick={() =>
                                  void updateCartQuantity(item.bookId, item.quantity - 1)
                                }
                                className="flex h-7 w-7 items-center justify-center text-rose-cream transition-colors hover:bg-alabaster hover:text-burgundy-950"
                                aria-label="Decrease quantity"
                              >
                                <Minus size={11} />
                              </button>
                              <span className="w-8 text-center font-mono text-xs text-alabaster">
                                {item.quantity}
                              </span>
                              <button
                                onClick={() =>
                                  void updateCartQuantity(item.bookId, item.quantity + 1)
                                }
                                className="flex h-7 w-7 items-center justify-center text-rose-cream transition-colors hover:bg-alabaster hover:text-burgundy-950"
                                aria-label="Increase quantity"
                              >
                                <Plus size={11} />
                              </button>
                            </div>

                            <span className="font-serif text-base text-alabaster">
                              {formatCurrency(item.priceCents * item.quantity)}
                            </span>
                          </div>
                        </div>
                      </div>
                      );
                    })}
                  </div>
                )
              ) : (
                <div className="space-y-4">
                  {/* Track Orders by Email */}
                  <form
                    onSubmit={handleLookupOrders}
                    className="rounded-sm border border-alabaster/10 bg-burgundy-900/50 p-3.5 space-y-2.5"
                  >
                    <label className="flex items-center space-x-1.5 font-mono text-[9px] tracking-[0.18em] text-rose-muted uppercase">
                      <Mail size={10} />
                      <span>Track Orders by Email</span>
                    </label>
                    <div className="flex gap-2">
                      <input
                        type="email"
                        value={lookupEmail}
                        onChange={(e) => setLookupEmail(e.target.value)}
                        placeholder="Enter your order email"
                        className="flex-1 min-w-0 rounded-sm border border-alabaster/15 bg-burgundy-950 px-3 py-1.5 text-xs text-alabaster placeholder-rose-muted/40 focus:border-alabaster/45 focus:outline-none"
                      />
                      <button
                        type="submit"
                        disabled={isLoadingOrders}
                        className="inline-flex items-center space-x-1 rounded-sm bg-alabaster px-3 py-1.5 font-mono text-[9px] font-semibold tracking-wider text-burgundy-950 uppercase hover:bg-rose-cream disabled:opacity-50"
                      >
                        <RefreshCw size={10} className={isLoadingOrders ? "animate-spin" : ""} />
                        <span>Track</span>
                      </button>
                    </div>
                  </form>

                  {orders.length === 0 ? (
                    <div className="py-10 text-center">
                      <Package size={26} className="mx-auto text-rose-muted" />
                      <p className="mt-4 font-serif text-lg text-alabaster">No orders found yet</p>
                      <p className="mt-1 font-sans text-xs text-rose-cream/60">
                        Confirmed orders placed here or matching your email will appear with live
                        status tracking.
                      </p>
                    </div>
                  ) : (
                    orders.map((order) => {
                      const displayStatus = (
                        order.fulfillmentStatus ||
                        order.lastEmailedStatus ||
                        "CONFIRMED"
                      ).toUpperCase();
                      const stages = [
                        "CONFIRMED",
                        "PACKED",
                        "SHIPPED",
                        "OUT FOR DELIVERY",
                        "DELIVERED",
                      ];
                      const isCancelled = displayStatus.includes("CANCEL");
                      const matchedIdx = stages.findIndex((st) => displayStatus.includes(st));
                      const activeStageIdx = isCancelled ? -1 : matchedIdx >= 0 ? matchedIdx : 0;
                      const notice = orderMailNotice[order.orderId];
                      const isMailingThis = mailingOrderId === order.orderId;

                      return (
                        <div
                          key={order.orderId}
                          className="border border-alabaster/10 bg-burgundy-900/40 p-4 rounded-sm space-y-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-[9px] tracking-wider text-rose-muted uppercase">
                              {order.orderId}
                            </span>
                            <div className="flex items-center gap-1.5">
                              {order.paymentStatus && (
                                <span
                                  className={`border px-2 py-0.5 font-mono text-[8px] tracking-widest uppercase ${
                                    order.paymentStatus === "paid" ||
                                    order.paymentStatus === "captured"
                                      ? "border-emerald-400/40 bg-emerald-500/20 text-emerald-200"
                                      : order.paymentStatus === "failed"
                                      ? "border-red-400/40 bg-red-500/15 text-red-200"
                                      : "border-alabaster/20 bg-burgundy-950/70 text-rose-cream"
                                  }`}
                                >
                                  {order.paymentStatus === "paid" ||
                                  order.paymentStatus === "captured"
                                    ? `PAYMENT DONE (${order.paymentStatus})`
                                    : order.paymentStatus}
                                </span>
                              )}
                              <span
                                className={`border px-2 py-0.5 font-mono text-[8px] tracking-widest uppercase ${
                                  isCancelled
                                    ? "border-red-400/40 bg-red-500/15 text-red-200"
                                    : "border-emerald-400/30 bg-emerald-500/10 text-emerald-300"
                                }`}
                              >
                                {displayStatus}
                              </span>
                            </div>
                          </div>

                          <p className="font-serif text-base text-alabaster">{order.bookSummary}</p>

                          {isCancelled ? (
                            <div className="rounded-sm border border-red-400/30 bg-red-950/40 px-2.5 py-1.5 font-mono text-[9px] tracking-wider text-red-200 uppercase">
                              Order Cancelled
                            </div>
                          ) : (
                            <div className="grid grid-cols-5 gap-1 pt-1">
                              {stages.map((st, idx) => (
                                <div key={st} className="space-y-1">
                                  <div
                                    className={`h-1 rounded-full ${
                                      idx <= activeStageIdx ? "bg-emerald-400" : "bg-alabaster/15"
                                    }`}
                                  />
                                  <span
                                    className={`block truncate font-mono text-[7px] uppercase ${
                                      idx === activeStageIdx
                                        ? "text-emerald-300 font-semibold"
                                        : idx < activeStageIdx
                                        ? "text-rose-cream/80"
                                        : "text-rose-muted/60"
                                    }`}
                                    title={st}
                                  >
                                    {st === "OUT FOR DELIVERY" ? "OUT" : st}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}

                          {order.statusNote && (
                            <p className="rounded-sm border border-amber-300/20 bg-burgundy-950/60 px-2.5 py-1.5 font-sans text-[11px] text-amber-100/90">
                              {order.statusNote}
                            </p>
                          )}

                          <p className="font-sans text-[11px] text-rose-cream/70">
                            Ship to: {order.shippingAddress}
                          </p>
                          {order.razorpayPaymentId && (
                            <p className="font-mono text-[9px] text-emerald-300/80">
                              Razorpay ID: {order.razorpayPaymentId}
                            </p>
                          )}
                          {order.lastEmailedStatus && (
                            <p className="font-mono text-[9px] text-amber-200/90">
                              Status emailed to {order.buyerEmail}: {order.lastEmailedStatus}
                            </p>
                          )}

                          {order.statusHistory && order.statusHistory.length > 0 && (
                            <div className="border-t border-alabaster/10 pt-2 space-y-1">
                              <span className="block font-mono text-[8px] tracking-widest text-rose-muted uppercase">
                                Recent Updates
                              </span>
                              {order.statusHistory.slice(0, 3).map((entry, idx) => (
                                <div
                                  key={`${entry.updatedAtIso}-${idx}`}
                                  className="flex items-center justify-between gap-2 font-mono text-[9px] text-rose-cream/75"
                                >
                                  <span className="truncate">
                                    {entry.status}
                                    {entry.emailed ? " (Mailed)" : ""}
                                  </span>
                                  <span className="shrink-0 text-rose-muted">
                                    {new Date(entry.updatedAtIso).toLocaleDateString()}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Customer self-service status email button */}
                          {order.buyerEmail && order.buyerEmail.includes("@") && (
                            <div className="pt-1 space-y-1.5">
                              <button
                                type="button"
                                disabled={isMailingThis}
                                onClick={() =>
                                  void handleRequestStatusEmail(order.orderId, order.buyerEmail)
                                }
                                className="inline-flex w-full items-center justify-center space-x-1.5 rounded-sm border border-alabaster/20 bg-burgundy-950/60 py-1.5 font-mono text-[9px] tracking-wider text-alabaster uppercase transition-colors hover:border-alabaster/45 hover:bg-burgundy-950 disabled:opacity-50"
                              >
                                {isMailingThis ? (
                                  <Loader2 size={11} className="animate-spin" />
                                ) : (
                                  <Mail size={11} />
                                )}
                                <span>
                                  {isMailingThis
                                    ? "Sending Status Email..."
                                    : "Email Current Status to Me"}
                                </span>
                              </button>
                              {notice && (
                                <p
                                  className={`flex items-start space-x-1.5 font-sans text-[10px] leading-snug ${
                                    notice.ok ? "text-emerald-300" : "text-amber-200/90"
                                  }`}
                                >
                                  {notice.ok && (
                                    <CheckCircle2 size={11} className="mt-0.5 shrink-0" />
                                  )}
                                  <span>{notice.text}</span>
                                </p>
                              )}
                            </div>
                          )}

                          <div className="flex items-center justify-between border-t border-alabaster/10 pt-2">
                            <span className="font-mono text-[9px] text-rose-muted">
                              {new Date(order.createdAtIso).toLocaleDateString()}
                            </span>
                            <span className="font-serif text-base font-medium text-alabaster">
                              {formatCurrency(order.totalCents)}
                            </span>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              )}
            </div>

            {/* Footer Checkout CTA */}
            {activeDrawerTab === "cart" && cartItems.length > 0 && (
              <div className="border-t border-alabaster/10 bg-burgundy-900/60 px-6 py-5 space-y-4">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-[10px] tracking-widest text-rose-muted uppercase">
                    SUBTOTAL ({totalCartItems} {totalCartItems === 1 ? "COPY" : "COPIES"})
                  </span>
                  <div className="flex items-baseline space-x-2">
                    <span className="font-serif text-2xl font-light text-alabaster">
                      {formatCurrency(cartSubtotalCents)}
                    </span>
                  </div>
                </div>

                <button
                  onClick={() => startOrderFlow()}
                  className="flex w-full items-center justify-center space-x-2 border border-alabaster bg-alabaster py-3 font-mono text-[10px] tracking-[0.2em] text-burgundy-950 uppercase transition-colors hover:bg-transparent hover:text-alabaster"
                >
                  <span>ORDER BOOK{totalCartItems > 1 ? "S" : ""}</span>
                  <ArrowUpRight size={14} />
                </button>

                <p className="flex items-center justify-center space-x-1.5 font-mono text-[8px] tracking-wider text-rose-muted uppercase">
                  <ShieldCheck size={11} />
                  <span>Direct Checkout via Razorpay UPI, Cards &amp; NetBanking</span>
                </p>
              </div>
            )}
          </motion.aside>
        </div>
      )}
    </AnimatePresence>
  );
}
