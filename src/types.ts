export interface Book {
  id: string;
  title: string;
  subtitle: string;
  year: string;
  genre: string;
  publisher: string;
  description: string;
  coverImage: string;
  quote: string;
  pages: number;
  isbn: string;
  purchaseUrl: string;
  accolades: string[];
  isComingSoon?: boolean;
  originalPrice?: string;
  discountLabel?: string;
  price?: string;
  priceCents?: number;
}

export interface CartItem {
  bookId: string;
  title: string;
  subtitle: string;
  priceCents: number;
  quantity: number;
  coverImage: string;
}

export interface ReaderProfile {
  name: string;
  email: string;
  phone?: string;
}

export interface OrderStatusHistoryEntry {
  status: string;
  note?: string;
  emailed: boolean;
  updatedAtIso: string;
}

export interface OrderItemDetail {
  bookId: string;
  title: string;
  quantity: number;
  unitPriceCents: number;
  subtotalCents: number;
}

export interface OrderSummary {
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
  paymentStatus?: "paid" | "authorized" | "captured" | "refunded" | "failed";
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

export type ActivityEventType =
  | "USER_LOGIN"
  | "ADD_TO_CART"
  | "UPDATE_CART"
  | "REMOVE_FROM_CART"
  | "ORDER_PLACED";

export interface ActivityRecord {
  activityId: string;
  userId: string;
  eventType: ActivityEventType;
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

export interface SheetIntegration {
  userId: string;
  spreadsheetId: string;
  spreadsheetUrl: string;
  title: string;
  sheetTabName: string;
  autoSync: boolean;
  updatedAtIso: string;
}

export interface JournalEntry {
  id: string;
  title: string;
  category: string;
  date: string;
  readTime: string;
  excerpt: string;
  content: string;
  image: string;
}

export interface Accolade {
  award: string;
  organization: string;
  year: string;
}

export interface ShortStory {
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
  createdAtIso?: string;
  updatedAtIso?: string;
  isBuiltIn?: boolean;
}

