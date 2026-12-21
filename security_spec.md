# Security Specification — MedStock Ledger

## 1. Data Invariants
1. Every document inside `/users/{userId}/...` belongs strictly to the authenticated, email-verified user whose UID equals `{userId}` AND `data.ownerId`.
2. Document IDs match `^[a-zA-Z0-9_\-]+$` with length `<= 128`. Daily sheet IDs match `^\d{4}-\d{2}-\d{2}$`.
3. `metaDocId` is restricted strictly to `profile`, `catalog`, or `dateIndex`.
4. All timestamps (`createdAt`, `updatedAt`) are strictly verified against `request.time`. On update, `createdAt` and `ownerId` are immutable.
5. `ReceiptRecord` entries are append/delete-only (no client mutation after creation) to preserve audit integrity of historical indents, count notes, and stock listings.
6. Every `allow list` rule evaluates both `userId == request.auth.uid` and `resource.data.ownerId == request.auth.uid`.
7. Map sizes are strictly bounded (`catalog.items <= 1500`, `dateIndex.dates <= 4000`, `dailySheet.entries <= 1500`, `receipt.items <= 1500`) to prevent Denial-of-Wallet storage abuse.

## 2. The "Dirty Dozen" Payloads (All Must Return PERMISSION_DENIED)
1. **Cross-User Read**: User A reads `/users/userB/dailySheets/2026-12-18`.
2. **Owner Spoofing on Create**: User A writes `/users/userA/dailySheets/2026-12-18` with `ownerId: "userB"`.
3. **Unverified Email Write**: Authenticated user with `email_verified: false` attempts to create a `DailySheet`.
4. **Shadow Field Injection**: Valid `DailySheet` payload plus `"isAdmin": true`.
5. **Invalid Date Key ID**: Create `/users/userA/dailySheets/not-a-date` with mismatched `dateKey`.
6. **Negative / Invalid Year**: `DailySheet` with `year: "2026"` (string) or `year: 1800`.
7. **Client-Forged Timestamp**: Create `DailySheet` with `createdAt: Timestamp(2020-01-01)` instead of `request.time`.
8. **Immutable Field Tampering**: Update `DailySheet` modifying `ownerId` or `createdAt` or `dateKey`.
9. **Value Poisoning on Update**: Update `WorkspaceProfile` setting `facilityName` to a 500-char string.
10. **Invalid Enum Type on Receipt**: Create `ReceiptRecord` with `type: "hacked_type"`.
11. **Receipt Tampering After Create**: Attempt `update` on an existing `ReceiptRecord`.
12. **Blanket List Without Owner Filter**: Query `/users/userB/receipts` as User A.
