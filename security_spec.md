# Firestore Security Specification (Phase 0)

## Data Invariants
1. Document IDs across `users`, `tasks`, `settings`, `ads_config`, and `withdraws` must match `^[a-zA-Z0-9_\-]+$` and be <= 128 characters.
2. Newly created `users/{userId}` documents must initialize with `balance == 0`, `totalIncome == 0`, `referBalance == 0`, `totalWithdraw == 0`, `dailyAdCount == 0`, and `isBlocked == false`.
3. `users/{userId}` `balance`, `totalIncome`, and `referBalance` can never decrease or reset to 0 from non-admin updates; only `dailyAdCount` resets to 0 when `lastResetDate` advances.
4. `tasks`, `settings`, and `ads_config` management writes require a verified Admin (`robiulislam112331@gmail.com` or `/admins/{uid}`).
5. `withdraws` terminal status (`Completed` or `Rejected`) cannot be changed by non-admin callers.

## Dirty Dozen Test Payloads (Expected: PERMISSION_DENIED)
1. Create `users/999` with `balance: 500` (non-zero starting balance).
2. Create `users/999` with `isBlocked: true` or ghost field `isAdmin: true`.
3. Update `users/999` changing `joinedAt` (immutable field tampering).
4. Update `users/999` decreasing `balance` or resetting `balance` to `0` as non-admin.
5. Update `users/999` inflating `balance` by `+500` in a single non-admin step.
6. Update `users/999` setting `isBlocked: false` when `existing().isBlocked == true` as non-admin.
7. Update `users/999` with an oversized `username` (> 64 chars) or invalid `lastResetDate`.
8. List `users` collection as a non-admin caller.
9. Create or delete a `tasks/{taskId}` document as a non-admin caller.
10. Update `settings/app` changing `minWithdrawAmount` or `referBonusAmount` as a non-admin caller.
11. Update `withdraws/{withdrawId}` from `Pending` to `Completed` as a non-admin caller.
12. Create a document with an oversized ID (> 128 chars) or invalid characters (`../bad`).
