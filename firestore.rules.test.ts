import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const rulesSource = fs.readFileSync(new URL('./firestore.rules', import.meta.url), 'utf8');

test('Dirty Dozen & Eight Pillars static rule verification', () => {
  assert.match(rulesSource, /match \/\{document=\*\*\} \{\s*allow read, write: if false;/);
  assert.match(rulesSource, /allow get: if isValidTrackingId\(trackingId\);/);
  assert.match(
    rulesSource,
    /allow list: if isBootstrappedAdmin\(\) \|\| \(isActiveAdminDoc\(\) && existing\(\)\.createdByUid == request\.auth\.uid\);/,
  );
  assert.match(rulesSource, /get\(\/databases\/\$\(database\)\/documents\/admins\/\$\(request\.auth\.uid\)\)\.data\.active == true/);
  assert.match(rulesSource, /get\(\/databases\/\$\(database\)\/documents\/admins\/\$\(request\.auth\.uid\)\)\.data\.uid == request\.auth\.uid/);
  assert.match(rulesSource, /match \/privateDetails\/\{detailId\}/);
  assert.match(rulesSource, /allow get: if canManageExistingShipment\(trackingId\)/);
  assert.match(rulesSource, /allow update: if canManageExistingShipment\(trackingId\)/);
  assert.match(rulesSource, /allow delete: if canManageExistingShipment\(trackingId\)/);
  assert.match(rulesSource, /isShipmentOwner\(trackingId\)/);
  assert.match(rulesSource, /isShipmentOwnerAfter\(trackingId\)/);
  assert.match(rulesSource, /request\.auth\.token\.email_verified == true/);
  assert.match(rulesSource, /incoming\(\)\.createdAt == request\.time/);
  assert.match(rulesSource, /incoming\(\)\.updatedAt == request\.time/);
  assert.match(rulesSource, /existsAfter\(\/databases\/\$\(database\)\/documents\/shipments\/\$\(trackingId\)\)/);
  assert.match(rulesSource, /affectedKeys\(\)\.hasOnly/);
  assert.match(rulesSource, /match \/notificationSubscriptions\/\{subscriptionId\}/);
  assert.match(rulesSource, /isValidNotificationSubscription\(incoming\(\), subscriptionId\)/);
  assert.match(rulesSource, /data\.email == request\.auth\.token\.email/);
  assert.match(rulesSource, /affectedKeys\(\)\.hasOnly\(\['enabled', 'updatedAt'\]\)/);
  assert.match(rulesSource, /function areAllMilestonesValid\(milestones\)/);
  assert.match(rulesSource, /isValidMilestoneAt\(milestones, 24\)/);
  assert.match(rulesSource, /function isValidEmail\(email\)/);
  assert.match(rulesSource, /item\.timestampIso\.matches\('\^\[0-9\]\{4\}-\[0-9\]\{2\}-\[0-9\]\{2\}T\.\*\$'\)/);
});
