# Firestore Security Specification (Phase 0 & Phase 5 Audit)

## 1. Data Invariants
1. **Default Deny**: All unmatched paths under `/databases/{database}/documents` are denied by default.
2. **PII Isolation**: User profiles (`/users/{userId}`), orders (`/orders/{orderId}`), and activity logs (`/activityLogs/{activityId}`) contain PII (`email`, `phone`, `shippingAddress`) and are strictly readable only by the owning authenticated user (`uid == request.auth.uid`) or a verified admin.
3. **Master Gate on Subcollections**: `/users/{userId}/cart/{bookId}` writes require the parent `/users/{userId}` document to exist (`exists(...)`) and belong to `request.auth.uid`.
4. **No Self-Assigned Roles**: Regular users cannot write to `/admins/{adminUid}` or inject `role`/`isAdmin` shadow keys into `/users/{userId}`.
5. **Immutable Audit & Terminal State Protection**: `createdAt`, `userId`, and `orderId` are immutable after creation; orders and activity logs cannot be deleted; non-admin users cannot mutate confirmed orders; terminal fulfillment states (`DELIVERED`, `CANCELLED`) are locked except for verified admin overrides.
6. **Temporal Integrity**: All `createdAt` and `updatedAt` timestamps must match `request.time`.
7. **Secure List Queries**: Every `allow list` checks `resource.data.userId == request.auth.uid` (or `isBootstrappedAdmin()` without `get()`/`exists()` DB lookups).

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated Order Read**: Unauthenticated client requests `get /orders/ord_123`.
2. **Cross-User PII Leak**: User B (`uid: "userB"`) attempts `get /users/userA` or `get /orders/ord_owned_by_A`.
3. **Blanket List Scraping**: User B attempts `list /orders` without filtering to `userId == "userB"`.
4. **Identity Spoofing on Order Create**: User B creates `/orders/ord_spoof` with `userId: "userA"`.
5. **Shadow Field Injection (User Profile)**: User A creates/updates `/users/userA` with extra key `isAdmin: true`.
6. **Privilege Escalation (`/admins`)**: Non-owner user attempts `create /admins/attacker_uid`.
7. **Email Spoofing Attack**: User with `token.email == "diyavunnam@gmail.com"` and `token.email_verified == false` attempts admin read/write.
8. **Orphaned Cart Write**: User creates `/users/userA/cart/dhruv-tara` when `/users/userA` does not exist.
9. **Client Timestamp Forgery**: User creates `/orders/ord_backdate` with client-supplied `createdAt` instead of `request.time`.
10. **Order Tampering by Customer**: Customer attempts `update /orders/ord_123` to change `totalCents` or `fulfillmentStatus` to `DELIVERED`.
11. **Resource Poisoning (Oversized ID / String)**: User attempts `create /orders/<200-char-id>` or `shippingAddress` exceeding 500 characters.
12. **Order Deletion Attempt**: Customer or admin attempts `delete /orders/ord_123`.
