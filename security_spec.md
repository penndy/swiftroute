# SwiftRoute Logistics — Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. **Strict PII Isolation (Split Collection Strategy)**: `/shipments/{trackingId}` MUST NEVER contain recipient full names, street addresses, phone numbers, emails, or exact GPS coordinates. All PII resides strictly in `/shipments/{trackingId}/privateDetails/recipient`, readable and writable ONLY by verified super administrators or the active dispatcher who owns the parent shipment (`canManageExistingShipment(trackingId)`).
2. **No Public Collection Enumeration**: Unauthenticated users may `get` a single shipment document ONLY when supplying an exact valid 12-character uppercase alphanumeric `trackingId` (`^[A-Z0-9]{12}$`). Public `list` queries on `/shipments` are strictly denied. Dispatcher `list` queries require both an active `/admins/{uid}` document (`active == true`) and `createdByUid == request.auth.uid`.
3. **Cryptographic ID & Immutability**: Document IDs for `/shipments/{trackingId}` must match `^[A-Z0-9]{12}$`. Once created, `trackingId`, `createdAt`, and `createdByUid` are immutable.
4. **Admin Authority & Verified Email**: Admin writes require `request.auth != null`, `request.auth.token.email_verified == true`, and membership via `/admins/{uid}` (`active == true`, `uid == request.auth.uid`, valid `role`) or the verified bootstrapped super-admin email (`ziggypigy622@gmail.com`). Self-assignment to `/admins/{uid}` is forbidden, and dispatchers may only update/delete their own shipments and private details.
5. **Relational Atomicity**: Creating `/shipments/{trackingId}/privateDetails/recipient` requires the parent `/shipments/{trackingId}` document to exist (via `exists()` or `existsAfter()` in an atomic batch write) and belong to the creating dispatcher (or be created by the bootstrapped super admin).
6. **Owner-Isolated Email Notification Subscriptions**: `/notificationSubscriptions/{subscriptionId}` stores user email PII and is keyed deterministically as `<trackingId>_<uid>`. Only verified Firebase Auth users (`email_verified == true`) whose `request.auth.uid` matches both the document ID suffix and `uid` field—and whose `email` matches `request.auth.token.email`—may read, create, toggle (`enabled`, `updatedAt`), or delete their own subscription.

## 2. The "Dirty Dozen" Adversarial Payloads (Must Return PERMISSION_DENIED)
1. **Unauthenticated Create**: Anonymous client attempts `setDoc(/shipments/SR8X92K4M1P0, {...})`.
2. **Public List Enumeration**: Unauthenticated client attempts `getDocs(collection(db, 'shipments'))`.
3. **Unauthenticated Private PII Read**: Anonymous client attempts `getDoc(/shipments/SR8X92K4M1P0/privateDetails/recipient)`.
4. **Non-Admin Authenticated Private PII Read**: Verified non-admin signed-in user attempts `getDoc(/shipments/SR8X92K4M1P0/privateDetails/recipient)`.
5. **Privilege Escalation (Self-Assigned Admin)**: Signed-in non-admin attempts `setDoc(/admins/<ownUid>, { uid: <ownUid>, role: 'super_admin', active: true, ... })`.
6. **Email Spoofing (Unverified Email)**: Signed-in user with `email: 'ziggypigy622@gmail.com'` and `email_verified: false` attempts admin write/read or notification subscription write.
7. **Shadow Field Injection on Public Shipment / Subscription**: Client attempts `setDoc` with extra unapproved fields.
8. **Sequential / Oversized ID Poisoning**: Client attempts `setDoc(/shipments/0001, {...})` or malformed `subscriptionId`.
9. **Client Timestamp Forgery**: Client attempts `setDoc` with client-forged `createdAt` instead of `request.time`.
10. **Immutable Field Mutation**: User attempts `updateDoc(/notificationSubscriptions/<id>, { email: 'victim@example.com', updatedAt: serverTimestamp() })` or admin mutates `createdByUid`.
11. **Unbounded Milestone Array / Oversized String**: Admin attempts update with `milestones` array length `> 25` or `originCity` length `> 80`.
12. **Cross-User Subscription Hijack / Email Injection**: Signed-in user attempts `getDoc` or `setDoc` for `/notificationSubscriptions/SR8X92K4M1P0_<otherUid>` or sets `email` different from `request.auth.token.email`.

## 3. Red Team Audit Checklist
- Global catch-all deny rule present at top of `match /databases/{database}/documents`.
- Zero `request.resource` references in `allow read` or `allow delete`.
- Every string validated with explicit `.size()` bounds and regex/enum constraints where applicable.
- Every `allow create` validates `hasAll` and `hasOnly`.
- Every `allow update` begins with validation helper + `affectedKeys().hasOnly(...)` + immutable field checks.
- Every `allow list` avoids `get()` / `exists()` lookups to prevent O(n) read amplification.
