import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { User } from "firebase/auth";
import { Book, CartItem, OrderSummary, ReaderProfile } from "../types";
import { BOOKS } from "../data";
import { fetchCustomerOrders, recordStoreActivity } from "../lib/storeApi";
import {
  auth,
  deleteFirestoreCartItem,
  isFirebaseAdminUser,
  logActivityToFirestore,
  saveOrderToFirestore,
  signInWithGoogle,
  signOutGoogle,
  subscribeAuthState,
  subscribeUserCart,
  subscribeUserOrders,
  upsertFirestoreCartItem,
  upsertUserProfile,
} from "../lib/firebase";

const LOCAL_CART_KEY = "v_sanjana_cart";
const LOCAL_PROFILE_KEY = "v_sanjana_reader_profile";
const LOCAL_ORDER_IDS_KEY = "v_sanjana_order_ids";

export function formatCurrency(cents: number): string {
  const value = cents / 100;
  return cents % 100 === 0 ? `₹${value.toFixed(0)}` : `₹${value.toFixed(2)}`;
}

interface StoreContextValue {
  firebaseUser: User | null;
  isAuthReady: boolean;
  isFirebaseAdmin: boolean;
  isGoogleSigningIn: boolean;
  googleAuthError: string;
  signInGoogle: (options?: { selectAccount?: boolean }) => Promise<User | null>;
  signOutAccount: () => Promise<void>;
  readerProfile: ReaderProfile | null;
  setReaderProfile: (profile: ReaderProfile | null) => void;
  cartItems: CartItem[];
  totalCartItems: number;
  cartSubtotalCents: number;
  addToCart: (book: Book, quantity?: number) => Promise<void>;
  updateCartQuantity: (bookId: string, quantity: number) => Promise<void>;
  removeFromCart: (bookId: string) => Promise<void>;
  clearCartItems: (bookIds?: string[]) => void;
  isCartOpen: boolean;
  setIsCartOpen: (open: boolean) => void;
  activeDrawerTab: "cart" | "orders";
  setActiveDrawerTab: (tab: "cart" | "orders") => void;
  isOrderModalOpen: boolean;
  setIsOrderModalOpen: (open: boolean) => void;
  checkoutItems: CartItem[];
  isDirectCheckout: boolean;
  startOrderFlow: (directBook?: Book, quantity?: number) => void;
  orders: OrderSummary[];
  isLoadingOrders: boolean;
  refreshOrders: (overrideEmail?: string) => Promise<void>;
  clearLocalOrderCache: (onlyOrderId?: string) => void;
  registerPlacedOrder: (
    order: OrderSummary,
    profile: ReaderProfile,
    clearOrderedBookIds?: string[]
  ) => Promise<{ savedToFirestore: boolean; firestoreError?: string }>;
  adminToken: string | null;
  setAdminToken: (token: string | null) => void;
  adminIdDisplay: string;
  setAdminIdDisplay: (id: string) => void;
}

const StoreContext = createContext<StoreContextValue | undefined>(undefined);

function reconcileCatalogPrice(items: CartItem[]): CartItem[] {
  return items.map((item) => {
    const catalogBook = BOOKS.find((b) => b.id === item.bookId);
    if (catalogBook && typeof catalogBook.priceCents === "number") {
      return {
        ...item,
        priceCents: catalogBook.priceCents,
        title: catalogBook.title,
        subtitle: catalogBook.subtitle,
      };
    }
    return item;
  });
}

function readLocalCart(): CartItem[] {
  try {
    const raw = localStorage.getItem(LOCAL_CART_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? reconcileCatalogPrice(parsed) : [];
  } catch {
    return [];
  }
}

function writeLocalCart(items: CartItem[]) {
  try {
    localStorage.setItem(LOCAL_CART_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage errors
  }
}

function readLocalProfile(): ReaderProfile | null {
  try {
    const raw = localStorage.getItem(LOCAL_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed.email === "string" && parsed.email.trim()) {
      return {
        name: String(parsed.name || "Reader"),
        email: parsed.email.trim(),
        phone: parsed.phone ? String(parsed.phone) : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function writeLocalProfile(profile: ReaderProfile | null) {
  try {
    if (!profile) {
      localStorage.removeItem(LOCAL_PROFILE_KEY);
    } else {
      localStorage.setItem(LOCAL_PROFILE_KEY, JSON.stringify(profile));
    }
  } catch {
    // Ignore storage errors
  }
}

function readLocalOrderIds(): string[] {
  try {
    const raw = localStorage.getItem(LOCAL_ORDER_IDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function writeLocalOrderIds(orderIds: string[]) {
  try {
    localStorage.setItem(LOCAL_ORDER_IDS_KEY, JSON.stringify(orderIds.slice(0, 50)));
  } catch {
    // Ignore storage errors
  }
}

function bookToCartItem(book: Book, quantity = 1): CartItem {
  const priceCents =
    typeof book.priceCents === "number"
      ? book.priceCents
      : book.price
      ? Math.round(parseFloat(book.price.replace(/[^0-9.]/g, "")) * 100)
      : 19900;

  return {
    bookId: book.id,
    title: book.title,
    subtitle: book.subtitle,
    priceCents: Number.isFinite(priceCents) ? priceCents : 19900,
    quantity: Math.max(1, Math.min(99, quantity)),
    coverImage: book.coverImage,
  };
}

function getOrderFreshnessMs(order: OrderSummary): number {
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
    if (Number.isFinite(ms) && ms > maxMs) {
      maxMs = ms;
    }
  }
  return maxMs;
}

function mergeDefinedOrderFields(base: OrderSummary, overlay: OrderSummary): OrderSummary {
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(overlay)) {
    if (value !== undefined) {
      merged[key] = value;
    }
  }
  return merged as unknown as OrderSummary;
}

function mergeOrdersById(primary: OrderSummary[], secondary: OrderSummary[]): OrderSummary[] {
  const map = new Map<string, OrderSummary>();
  for (const o of secondary) {
    map.set(o.orderId, o);
  }
  for (const o of primary) {
    const existing = map.get(o.orderId);
    if (!existing) {
      map.set(o.orderId, o);
      continue;
    }
    const primaryMs = getOrderFreshnessMs(o);
    const secondaryMs = getOrderFreshnessMs(existing);
    // Keep rich fields (like items/statusHistory) from whichever side has them,
    // while letting the fresher timestamp win for live status & delivery updates.
    if (secondaryMs > primaryMs) {
      map.set(o.orderId, mergeDefinedOrderFields(o, existing));
    } else {
      map.set(o.orderId, mergeDefinedOrderFields(existing, o));
    }
  }
  return Array.from(map.values()).sort(
    (a, b) => new Date(b.createdAtIso).getTime() - new Date(a.createdAtIso).getTime()
  );
}

export function StoreProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [isAuthReady, setIsAuthReady] = useState(false);
  const [isGoogleSigningIn, setIsGoogleSigningIn] = useState(false);
  const [googleAuthError, setGoogleAuthError] = useState("");

  // Admin portal session held strictly in React memory (never persisted in Web Storage)
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [adminIdDisplay, setAdminIdDisplay] = useState<string>("");

  const [readerProfile, setReaderProfileState] = useState<ReaderProfile | null>(() =>
    readLocalProfile()
  );
  const [localOrderIds, setLocalOrderIds] = useState<string[]>(() => readLocalOrderIds());
  const [cartItems, setCartItems] = useState<CartItem[]>(() => readLocalCart());
  const [serverOrders, setServerOrders] = useState<OrderSummary[]>([]);
  const [firestoreOrders, setFirestoreOrders] = useState<OrderSummary[]>([]);
  const [hasLoadedFirestoreOrders, setHasLoadedFirestoreOrders] = useState(false);
  const [isLoadingOrders, setIsLoadingOrders] = useState(false);

  const [isCartOpen, setIsCartOpen] = useState(false);
  const [activeDrawerTab, setActiveDrawerTab] = useState<"cart" | "orders">("cart");
  const [isOrderModalOpen, setIsOrderModalOpen] = useState(false);
  const [directOrderItems, setDirectOrderItems] = useState<CartItem[] | null>(null);

  const localCartRef = useRef<CartItem[]>(cartItems);
  localCartRef.current = cartItems;
  const syncedCustomerOrdersRef = useRef<Set<string>>(new Set());

  const setReaderProfile = useCallback((profile: ReaderProfile | null) => {
    setReaderProfileState(profile);
    writeLocalProfile(profile);
  }, []);

  // Listen to Firebase Authentication state
  useEffect(() => {
    const unsub = subscribeAuthState((user) => {
      setFirebaseUser(user);
      setIsAuthReady(true);
      if (user?.email) {
        setReaderProfileState((prev) => {
          const merged: ReaderProfile = {
            name: user.displayName || prev?.name || user.email!.split("@")[0] || "Reader",
            email: user.email!,
            phone: prev?.phone,
          };
          writeLocalProfile(merged);
          return merged;
        });
      }
    });
    return () => unsub();
  }, []);

  // Sync user profile, cart, and orders with Firestore when signed in with verified Google account
  useEffect(() => {
    if (!isAuthReady || !firebaseUser || !firebaseUser.emailVerified) {
      setFirestoreOrders([]);
      setHasLoadedFirestoreOrders(false);
      return;
    }

    setHasLoadedFirestoreOrders(false);
    let unsubCart: (() => void) | null = null;
    let unsubOrders: (() => void) | null = null;
    let cancelled = false;

    const initFirestoreSync = async () => {
      try {
        await upsertUserProfile(firebaseUser, readerProfile?.phone);
        if (cancelled) return;

        // Push any local guest cart items into Firestore user cart
        const guestItems = localCartRef.current;
        for (const item of guestItems) {
          await upsertFirestoreCartItem(firebaseUser.uid, item).catch(() => {
            // Non-blocking sync
          });
        }
        if (cancelled) return;

        unsubCart = subscribeUserCart(firebaseUser.uid, (cloudItems) => {
          const reconciled = reconcileCatalogPrice(cloudItems);
          setCartItems(reconciled);
          writeLocalCart(reconciled);
        });

        unsubOrders = subscribeUserOrders(
          firebaseUser.uid,
          (cloudOrders) => {
            setFirestoreOrders(cloudOrders);
            setHasLoadedFirestoreOrders(true);
          },
          firebaseUser.email
        );
      } catch (err) {
        console.error("Failed to sync user profile or cloud cart/orders:", err);
      }
    };

    void initFirestoreSync();

    return () => {
      cancelled = true;
      if (unsubCart) unsubCart();
      if (unsubOrders) unsubOrders();
    };
  }, [isAuthReady, firebaseUser]);

  const signInGoogle = useCallback(
    async (options?: { selectAccount?: boolean }): Promise<User | null> => {
      setGoogleAuthError("");
      setIsGoogleSigningIn(true);
      try {
        const user = await signInWithGoogle(options);
        if (user?.emailVerified) {
          await upsertUserProfile(user, readerProfile?.phone).catch(() => {});
          void logActivityToFirestore(user, {
            eventType: "USER_LOGIN",
            bookTitle: "Account Sign-In",
            quantity: 0,
            originalPrice: "—",
            discountedPrice: "—",
            totalAmount: "—",
            status: "SIGNED_IN",
          }).catch(() => {});
        }
        return user;
      } catch (err: any) {
        const msg =
          err?.code === "auth/popup-closed-by-user"
            ? "Google sign-in popup was closed before finishing."
            : err?.message || "Unable to sign in with Google.";
        setGoogleAuthError(msg);
        return null;
      } finally {
        setIsGoogleSigningIn(false);
      }
    },
    [readerProfile?.phone]
  );

  const signOutAccount = useCallback(async () => {
    setGoogleAuthError("");
    await signOutGoogle();
    setFirestoreOrders([]);
  }, []);

  const refreshOrders = useCallback(
    async (overrideEmail?: string) => {
      const emailToQuery = (overrideEmail ?? readerProfile?.email ?? firebaseUser?.email ?? "").trim();
      if (!emailToQuery && localOrderIds.length === 0) {
        setServerOrders([]);
        return;
      }
      setIsLoadingOrders(true);
      try {
        const fetched = await fetchCustomerOrders({
          email: emailToQuery || undefined,
          orderIds: localOrderIds,
        });
        setServerOrders(fetched);
      } finally {
        setIsLoadingOrders(false);
      }
    },
    [firebaseUser?.email, readerProfile?.email, localOrderIds]
  );

  useEffect(() => {
    void refreshOrders();
  }, [refreshOrders]);

  const clearLocalOrderCache = useCallback((onlyOrderId?: string) => {
    if (onlyOrderId) {
      syncedCustomerOrdersRef.current.add(onlyOrderId);
      setLocalOrderIds((prev) => {
        const next = prev.filter((id) => id !== onlyOrderId);
        writeLocalOrderIds(next);
        return next;
      });
      setServerOrders((prev) => prev.filter((o) => o.orderId !== onlyOrderId));
      setFirestoreOrders((prev) => prev.filter((o) => o.orderId !== onlyOrderId));
      return;
    }

    try {
      localStorage.removeItem(LOCAL_ORDER_IDS_KEY);
      localStorage.removeItem("vsanjana_orders_v1");
    } catch {
      // Ignore storage errors
    }
    syncedCustomerOrdersRef.current.clear();
    setLocalOrderIds([]);
    setServerOrders([]);
    setFirestoreOrders([]);
  }, []);

  const orders = useMemo(
    () => mergeOrdersById(firestoreOrders, serverOrders),
    [firestoreOrders, serverOrders]
  );

  const clearCartItems = useCallback(
    (bookIds?: string[]) => {
      setCartItems((prev) => {
        const toRemove =
          !bookIds || bookIds.length === 0
            ? prev.map((item) => item.bookId)
            : bookIds;
        const next =
          !bookIds || bookIds.length === 0
            ? []
            : prev.filter((item) => !bookIds.includes(item.bookId));
        writeLocalCart(next);

        if (firebaseUser?.emailVerified) {
          for (const id of toRemove) {
            void deleteFirestoreCartItem(firebaseUser.uid, id).catch(() => {});
          }
        }
        return next;
      });
    },
    [firebaseUser]
  );

  // Automatically persist any locally placed customer orders missing from Firestore once signed in
  useEffect(() => {
    if (
      !isAuthReady ||
      !firebaseUser?.emailVerified ||
      !hasLoadedFirestoreOrders ||
      serverOrders.length === 0
    ) {
      return;
    }

    const cloudIds = new Set(firestoreOrders.map((o) => o.orderId));
    const userEmailLower = (firebaseUser.email || "").toLowerCase();
    const pendingSync = serverOrders.filter((o) => {
      if (cloudIds.has(o.orderId) || syncedCustomerOrdersRef.current.has(o.orderId)) {
        return false;
      }
      const isLocalOrder = localOrderIds.includes(o.orderId);
      const matchesEmail = Boolean(userEmailLower && o.buyerEmail.toLowerCase() === userEmailLower);
      return isLocalOrder || matchesEmail;
    });

    if (pendingSync.length === 0) return;

    const isAdminAccount = isFirebaseAdminUser(firebaseUser);
    let cancelled = false;
    void (async () => {
      for (const order of pendingSync) {
        if (cancelled) return;
        syncedCustomerOrdersRef.current.add(order.orderId);
        try {
          await saveOrderToFirestore(
            isAdminAccount
              ? order
              : {
                  ...order,
                  fulfillmentStatus: "CONFIRMED",
                },
            firebaseUser.uid,
            { createOnly: true }
          );
        } catch {
          // Non-blocking sync; admin auto-sync also persists server orders
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    isAuthReady,
    firebaseUser,
    hasLoadedFirestoreOrders,
    serverOrders,
    firestoreOrders,
    localOrderIds,
  ]);

  const registerPlacedOrder = useCallback(
    async (
      order: OrderSummary,
      profile: ReaderProfile,
      clearOrderedBookIds?: string[]
    ): Promise<{ savedToFirestore: boolean; firestoreError?: string }> => {
      setReaderProfile(profile);
      setLocalOrderIds((prev) => {
        const next = [order.orderId, ...prev.filter((id) => id !== order.orderId)];
        writeLocalOrderIds(next);
        return next;
      });
      setServerOrders((prev) => [order, ...prev.filter((o) => o.orderId !== order.orderId)]);
      if (clearOrderedBookIds && clearOrderedBookIds.length > 0) {
        clearCartItems(clearOrderedBookIds);
      }

      const activeUser = firebaseUser ?? auth.currentUser;
      if (!activeUser?.emailVerified) {
        return {
          savedToFirestore: false,
          firestoreError: "Please sign in with Google to sync this order to the cloud database.",
        };
      }

      let savedToFirestore = false;
      let firestoreError: string | undefined;
      for (let attempt = 0; attempt < 2 && !savedToFirestore; attempt += 1) {
        try {
          await saveOrderToFirestore(order, activeUser.uid, { isNewOrder: true });
          syncedCustomerOrdersRef.current.add(order.orderId);
          savedToFirestore = true;
          firestoreError = undefined;
        } catch (err: any) {
          firestoreError = err?.message || "Failed to save order to Firebase database.";
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 400));
          }
        }
      }

      void upsertUserProfile(activeUser, profile.phone).catch(() => {});
      void logActivityToFirestore(activeUser, {
        eventType: "ORDER_PLACED",
        bookTitle: order.bookSummary,
        quantity: order.totalItems,
        originalPrice: "₹399",
        discountedPrice: "₹199",
        totalAmount: formatCurrency(order.totalCents),
        shippingAddress: order.shippingAddress,
        orderId: order.orderId,
        status: (order.paymentStatus || "PAID").toUpperCase(),
      }).catch(() => {});

      return { savedToFirestore, firestoreError };
    },
    [setReaderProfile, clearCartItems, firebaseUser]
  );

  const addToCart = useCallback(
    async (book: Book, quantity = 1) => {
      const existing = cartItems.find((item) => item.bookId === book.id);
      const nextQty = Math.min(99, (existing?.quantity || 0) + quantity);
      const nextItem = bookToCartItem(book, nextQty);

      const updated = existing
        ? cartItems.map((i) => (i.bookId === book.id ? nextItem : i))
        : [...cartItems, nextItem];
      setCartItems(updated);
      writeLocalCart(updated);

      if (firebaseUser?.emailVerified) {
        void upsertFirestoreCartItem(firebaseUser.uid, nextItem).catch(() => {});
        void logActivityToFirestore(firebaseUser, {
          eventType: "ADD_TO_CART",
          bookTitle: book.title,
          quantity,
          originalPrice: book.originalPrice || "₹399",
          discountedPrice: book.price || "₹199",
          totalAmount: formatCurrency(nextItem.priceCents * quantity),
          status: "IN_CART",
        }).catch(() => {});
      }

      void recordStoreActivity({
        eventType: "ADD_TO_CART",
        userName: firebaseUser?.displayName || readerProfile?.name || "Guest Visitor",
        userEmail: firebaseUser?.email || readerProfile?.email || "—",
        bookTitle: book.title,
        quantity,
        originalPrice: book.originalPrice || "₹399",
        discountedPrice: book.price || "₹199",
        totalAmount: formatCurrency(nextItem.priceCents * quantity),
        status: "IN_CART",
      });
    },
    [cartItems, readerProfile, firebaseUser]
  );

  const updateCartQuantity = useCallback(
    async (bookId: string, quantity: number) => {
      const target = cartItems.find((i) => i.bookId === bookId);
      const catalogBook = BOOKS.find((b) => b.id === bookId);

      if (quantity <= 0) {
        const updated = cartItems.filter((i) => i.bookId !== bookId);
        setCartItems(updated);
        writeLocalCart(updated);

        if (firebaseUser?.emailVerified) {
          void deleteFirestoreCartItem(firebaseUser.uid, bookId).catch(() => {});
        }

        if (target) {
          if (firebaseUser?.emailVerified) {
            void logActivityToFirestore(firebaseUser, {
              eventType: "REMOVE_FROM_CART",
              bookTitle: target.title,
              quantity: 0,
              originalPrice: catalogBook?.originalPrice || "₹399",
              discountedPrice: catalogBook?.price || "₹199",
              totalAmount: "₹0",
              status: "REMOVED",
            }).catch(() => {});
          }
          void recordStoreActivity({
            eventType: "REMOVE_FROM_CART",
            userName: firebaseUser?.displayName || readerProfile?.name || "Guest Visitor",
            userEmail: firebaseUser?.email || readerProfile?.email || "—",
            bookTitle: target.title,
            quantity: 0,
            originalPrice: catalogBook?.originalPrice || "₹399",
            discountedPrice: catalogBook?.price || "₹199",
            totalAmount: "₹0",
            status: "REMOVED",
          });
        }
        return;
      }

      if (!target) return;
      const clampedQty = Math.min(99, quantity);
      const unitCents = catalogBook?.priceCents ?? target.priceCents;
      const nextItem: CartItem = { ...target, priceCents: unitCents, quantity: clampedQty };

      const updated = cartItems.map((i) => (i.bookId === bookId ? nextItem : i));
      setCartItems(updated);
      writeLocalCart(updated);

      if (firebaseUser?.emailVerified) {
        void upsertFirestoreCartItem(firebaseUser.uid, nextItem).catch(() => {});
        void logActivityToFirestore(firebaseUser, {
          eventType: "UPDATE_CART",
          bookTitle: nextItem.title,
          quantity: clampedQty,
          originalPrice: catalogBook?.originalPrice || "₹399",
          discountedPrice: catalogBook?.price || "₹199",
          totalAmount: formatCurrency(unitCents * clampedQty),
          status: "UPDATED_CART",
        }).catch(() => {});
      }

      void recordStoreActivity({
        eventType: "UPDATE_CART",
        userName: firebaseUser?.displayName || readerProfile?.name || "Guest Visitor",
        userEmail: firebaseUser?.email || readerProfile?.email || "—",
        bookTitle: nextItem.title,
        quantity: clampedQty,
        originalPrice: catalogBook?.originalPrice || "₹399",
        discountedPrice: catalogBook?.price || "₹199",
        totalAmount: formatCurrency(unitCents * clampedQty),
        status: "UPDATED_CART",
      });
    },
    [cartItems, readerProfile, firebaseUser]
  );

  const removeFromCart = useCallback(
    async (bookId: string) => {
      const target = cartItems.find((i) => i.bookId === bookId);
      const catalogBook = BOOKS.find((b) => b.id === bookId);

      const updated = cartItems.filter((i) => i.bookId !== bookId);
      setCartItems(updated);
      writeLocalCart(updated);

      if (firebaseUser?.emailVerified) {
        void deleteFirestoreCartItem(firebaseUser.uid, bookId).catch(() => {});
      }

      if (target) {
        if (firebaseUser?.emailVerified) {
          void logActivityToFirestore(firebaseUser, {
            eventType: "REMOVE_FROM_CART",
            bookTitle: target.title,
            quantity: 0,
            originalPrice: catalogBook?.originalPrice || "₹399",
            discountedPrice: catalogBook?.price || "₹199",
            totalAmount: "₹0",
            status: "REMOVED",
          }).catch(() => {});
        }
        void recordStoreActivity({
          eventType: "REMOVE_FROM_CART",
          userName: firebaseUser?.displayName || readerProfile?.name || "Guest Visitor",
          userEmail: firebaseUser?.email || readerProfile?.email || "—",
          bookTitle: target.title,
          quantity: 0,
          originalPrice: catalogBook?.originalPrice || "₹399",
          discountedPrice: catalogBook?.price || "₹199",
          totalAmount: "₹0",
          status: "REMOVED",
        });
      }
    },
    [cartItems, readerProfile, firebaseUser]
  );

  const startOrderFlow = useCallback((directBook?: Book, quantity = 1) => {
    if (directBook) {
      setDirectOrderItems([bookToCartItem(directBook, quantity)]);
    } else {
      setDirectOrderItems(null);
    }
    setIsCartOpen(false);
    setIsOrderModalOpen(true);
  }, []);

  const totalCartItems = useMemo(
    () => cartItems.reduce((sum, item) => sum + item.quantity, 0),
    [cartItems]
  );

  const cartSubtotalCents = useMemo(
    () => cartItems.reduce((sum, item) => sum + item.priceCents * item.quantity, 0),
    [cartItems]
  );

  const checkoutItems = directOrderItems ?? cartItems;
  const isDirectCheckout = directOrderItems !== null;
  const isFirebaseAdmin = useMemo(() => isFirebaseAdminUser(firebaseUser), [firebaseUser]);

  const value: StoreContextValue = {
    firebaseUser,
    isAuthReady,
    isFirebaseAdmin,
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
    clearCartItems,
    isCartOpen,
    setIsCartOpen,
    activeDrawerTab,
    setActiveDrawerTab,
    isOrderModalOpen,
    setIsOrderModalOpen,
    checkoutItems,
    isDirectCheckout,
    startOrderFlow,
    orders,
    isLoadingOrders,
    refreshOrders,
    clearLocalOrderCache,
    registerPlacedOrder,
    adminToken,
    setAdminToken,
    adminIdDisplay,
    setAdminIdDisplay,
  };

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore() {
  const ctx = useContext(StoreContext);
  if (!ctx) {
    throw new Error("useStore must be used inside a StoreProvider.");
  }
  return ctx;
}
