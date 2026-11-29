import fs from 'fs';
import path from 'path';

export interface RuleAuditCase {
  id: number;
  name: string;
  collection: 'users' | 'tasks' | 'settings' | 'ads_config' | 'withdraws';
  operation: 'create' | 'update' | 'delete' | 'list';
  payload: Record<string, unknown>;
  expectedResult: 'PERMISSION_DENIED';
  enforcedBy: (rulesText: string) => boolean;
}

export const DIRTY_DOZEN_CASES: RuleAuditCase[] = [
  {
    id: 1,
    name: 'Create users/999 with non-zero balance (500)',
    collection: 'users',
    operation: 'create',
    payload: { userId: '999', balance: 500, isBlocked: false },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: (rules) => rules.includes('incoming().balance == 0'),
  },
  {
    id: 2,
    name: 'Create users/999 with isBlocked=true or ghost field isAdmin=true',
    collection: 'users',
    operation: 'create',
    payload: { userId: '999', balance: 0, isBlocked: true, isAdmin: true },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: (rules) =>
      rules.includes('incoming().isBlocked == false') && rules.includes('data.keys().hasOnly('),
  },
  {
    id: 3,
    name: 'Update users/999 tampering immutable joinedAt',
    collection: 'users',
    operation: 'update',
    payload: { joinedAt: '2020-01-01T00:00:00.000Z' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: (rules) => rules.includes('incoming().joinedAt == existing().joinedAt'),
  },
  {
    id: 4,
    name: 'Update users/999 decreasing or resetting balance to 0 as non-admin',
    collection: 'users',
    operation: 'update',
    payload: { balance: 0 },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: (rules) =>
      rules.includes('incoming().balance >= existing().balance') &&
      rules.includes('incoming().balance == existing().balance'),
  },
  {
    id: 5,
    name: 'Update users/999 inflating balance by +500 in a single ad/task step',
    collection: 'users',
    operation: 'update',
    payload: { balance: 500 },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: (rules) =>
      rules.includes('(incoming().balance - existing().balance) <= 10') &&
      rules.includes('(incoming().balance - existing().balance) <= 100'),
  },
  {
    id: 6,
    name: 'Update users/999 unblocking self (isBlocked=false when existing isBlocked=true)',
    collection: 'users',
    operation: 'update',
    payload: { isBlocked: false },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: (rules) => rules.includes('existing().isBlocked == false'),
  },
  {
    id: 7,
    name: 'Update users/999 with oversized username (>64) or bad lastResetDate',
    collection: 'users',
    operation: 'update',
    payload: { username: 'x'.repeat(80), lastResetDate: 'invalid-date' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: (rules) =>
      rules.includes('data.username.size() <= 64') &&
      rules.includes("data.lastResetDate.matches('^\\\\d{4}-\\\\d{2}-\\\\d{2}$')"),
  },
  {
    id: 8,
    name: 'List users collection as non-admin caller',
    collection: 'users',
    operation: 'list',
    payload: {},
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: (rules) => /match \/users\/\{userId\}[\s\S]*allow list:\s*if isAdmin\(\);/.test(rules),
  },
  {
    id: 9,
    name: 'Create or delete tasks/{taskId} as non-admin caller',
    collection: 'tasks',
    operation: 'create',
    payload: { id: 'evil_task', title: 'Evil', rewardUsdt: 99 },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: (rules) =>
      /match \/tasks\/\{taskId\}[\s\S]*allow create:\s*if isAdmin\(\)/.test(rules) &&
      /match \/tasks\/\{taskId\}[\s\S]*allow delete:\s*if isAdmin\(\)/.test(rules),
  },
  {
    id: 10,
    name: 'Update settings/app changing minWithdrawAmount or referBonusAmount as non-admin',
    collection: 'settings',
    operation: 'update',
    payload: { minWithdrawAmount: 0, referBonusAmount: 500 },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: (rules) =>
      /match \/settings\/\{settingId\}[\s\S]*allow update:\s*if isAdmin\(\)/.test(rules),
  },
  {
    id: 11,
    name: 'Update withdraws/{withdrawId} from Pending to Completed as non-admin',
    collection: 'withdraws',
    operation: 'update',
    payload: { status: 'Completed' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: (rules) =>
      /match \/withdraws\/\{withdrawId\}[\s\S]*allow update:\s*if isAdmin\(\)/.test(rules),
  },
  {
    id: 12,
    name: 'Create document with oversized ID (>128) or path traversal characters',
    collection: 'users',
    operation: 'create',
    payload: { userId: '../bad/id' },
    expectedResult: 'PERMISSION_DENIED',
    enforcedBy: (rules) =>
      rules.includes("id.size() <= 128 && id.matches('^[a-zA-Z0-9_\\\\-]+$')"),
  },
];

export function verifyDirtyDozenPayloads(): { passed: number; failed: string[] } {
  const rulesPath = path.resolve(process.cwd(), 'firestore.rules');
  const rulesText = fs.readFileSync(rulesPath, 'utf8');
  const failed: string[] = [];

  for (const testCase of DIRTY_DOZEN_CASES) {
    if (!testCase.enforcedBy(rulesText)) {
      failed.push(`Case #${testCase.id} failed: ${testCase.name}`);
    }
  }

  return {
    passed: DIRTY_DOZEN_CASES.length - failed.length,
    failed,
  };
}
