import { client } from '@levr-one/sdk';
import type { KnownRuleHash, LevrSide, RuleBlockStatus } from '@levr/shared';

/**
 * The REST calls `levr rules check` / `levr rules write` make (internal
 * D9.3/D9.4), through the `@levr-one/sdk` client: the CLI has no MCP client, and
 * there is no MCP placement tool (D8.8). The placement endpoints and the
 * rule read and PATCH routes are not in the public SDK profile (the generated
 * rule controller is excluded from the OpenAPI document), so they are called
 * through the SDK client's typed request with bearer auth, at the routes in
 * RULES_ROUTES. rules-api.contract.test.ts pins each one against the backend
 * controller that serves it, so a renamed route fails a test instead of
 * becoming a silent 404 in the published CLI (internal).
 */

/** A block status as a placement records it: the server's statuses. */
export type PlacementStatus = Exclude<
  RuleBlockStatus,
  'pending' | 'rejected_version'
>;

/** A block holding text filed as a pending version is `edited` to Levr. */
export function placementStatusOf(status: RuleBlockStatus): PlacementStatus {
  return status === 'pending' || status === 'rejected_version'
    ? 'edited'
    : status;
}

/** Every backend route this CLI calls, with its method. */
export const RULES_ROUTES = {
  ruleByKey: { method: 'GET', url: '/v1/rule/by-key/{key}' },
  ruleById: { method: 'GET', url: '/v1/rule/{id}' },
  /**
   * Round 3 F-002: never the generated PATCH /v1/rule/{id}, which the
   * client-write policy refuses (rule.clientWrite.update = false).
   */
  ruleVersion: { method: 'POST', url: '/v1/rules/{id}/versions' },
  /** Every content hash Levr knows for a rule (PR #4858 manual test). */
  knownHashes: { method: 'GET', url: '/v1/rules/{id}/known-hashes' },
  placementsList: { method: 'GET', url: '/v1/rules/placements' },
  placementsReport: { method: 'POST', url: '/v1/rules/placements' },
} as const;

/** A rule's status in Levr: the shared compare's list (round 4 F-186). */
export type RuleStatus = LevrSide['status'];

/**
 * Every rule status, as a record so the compiler checks the list is
 * complete: a status added to the shared type fails to compile here.
 */
const RULE_STATUS: Record<RuleStatus, true> = {
  proposed: true,
  active: true,
  retired: true,
  rejected: true,
  suspended: true,
};

/** Every placement status: the server's (round 4 F-186). */
const PLACEMENT_STATUS: Record<PlacementStatus, true> = {
  in_sync: true,
  stale_version: true,
  edited: true,
  conflict: true,
  missing: true,
  orphaned: true,
  suspended: true,
};

function isRuleStatus(value: unknown): value is RuleStatus {
  return typeof value === 'string' && Object.hasOwn(RULE_STATUS, value);
}

function isPlacementStatus(value: unknown): value is PlacementStatus {
  return typeof value === 'string' && Object.hasOwn(PLACEMENT_STATUS, value);
}

/** A rule as the checker compares it. */
export interface RemoteRule {
  id: string;
  identifier: string | null;
  status: RuleStatus;
  version: number;
  content_hash: string | null;
  title: string;
  body: string;
}

/** A stored placement (D8.8 GET /v1/rules/placements). */
export interface RemotePlacement {
  rule_id: string;
  rule_version: number;
  content_hash: string;
  repo_full_name: string | null;
  file_path: string;
  status: RuleBlockStatus;
  last_checked_commit: string | null;
}

export interface PlacementReportItem {
  key: string;
  file_path: string;
  /**
   * The shared compare's statuses less the two only the checker reports
   * (`pending`, `rejected_version`: text filed as a pending version), which
   * a placement records as `edited` (`placementStatusOf`).
   */
  status: PlacementStatus;
  rule_version: number;
  content_hash: string;
  /**
   * The block's tag carries the `suspended` marker: the file holds the
   * suspension notice, not the rule's text. The server keys get_rules
   * context mode on it (code review F-022), never on the version.
   */
  notice: boolean;
}

export interface PlacementReport {
  ref: string;
  commit: string | null;
  repo_full_name: string | null;
  source: 'user' | 'ci';
  placements: PlacementReportItem[];
}

export interface RulesApi {
  /** A rule by its RULE-n; null when the workspace does not know the key. */
  getRuleByKey(key: string): Promise<RemoteRule | null>;
  getRuleById(id: string): Promise<RemoteRule | null>;
  listPlacements(query: {
    repo_full_name: string;
    file_path_prefix?: string;
  }): Promise<RemotePlacement[]>;
  /** The keys the server stored no placement for (round 4 F-090). */
  reportPlacements(
    report: PlacementReport,
  ): Promise<{ unknown_keys: string[] }>;
  /**
   * File the file's text as a pending version of an active rule (D8.5),
   * through POST /v1/rules/{id}/versions: nothing is written to the rule, a
   * repeat returns the open record, and a `base_version` the rule has moved
   * past is refused with 409 STALE_BASE.
   */
  proposeVersion(
    ruleId: string,
    content: { title: string; body: string; base_version: number },
  ): Promise<ProposedVersion>;
  /**
   * Every content hash Levr knows for the rule: accepted versions, and
   * pending versions open or rejected. Null when the server is too old to
   * answer (404): the compare then falls back to hashes alone, and
   * `check --propose` moves no tag.
   */
  knownHashes(ruleId: string): Promise<KnownRuleHash[] | null>;
}

/**
 * What the server did with a pending version (D8.5, idempotent on content and
 * base version): filed a new one, or answered with the open or rejected one
 * already filed. Fields it did not send stay null.
 */
export interface ProposedVersion {
  outcome: 'filed' | 'open' | 'rejected' | null;
  decision_identifier: string | null;
}

const BEARER = [{ scheme: 'bearer', type: 'http' }] as const;

/** An API failure the checker must not swallow. */
export class RulesApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'RulesApiError';
  }
}

function describe(status: number, error: unknown): string {
  if (error && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return `HTTP ${status}: ${message}`;
    if (Array.isArray(message)) return `HTTP ${status}: ${message.join('; ')}`;
  }
  return `HTTP ${status}`;
}

/**
 * One rule, checked field by field, or null when the server's answer is not
 * shaped like one (round 4 F-042): no field is ever defaulted, so a body
 * without its status or version never reads as a rule.
 */
function toRule(raw: unknown): RemoteRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const nullableString = (v: unknown) => v === null || typeof v === 'string';
  if (
    typeof r['id'] !== 'string' ||
    !isRuleStatus(r['status']) ||
    typeof r['version'] !== 'number' ||
    !Number.isSafeInteger(r['version']) ||
    typeof r['title'] !== 'string' ||
    typeof r['body'] !== 'string' ||
    !nullableString(r['identifier'] ?? null) ||
    !nullableString(r['content_hash'] ?? null)
  ) {
    return null;
  }
  return {
    id: r['id'],
    identifier: (r['identifier'] as string | null | undefined) ?? null,
    status: r['status'],
    version: r['version'],
    content_hash: (r['content_hash'] as string | null | undefined) ?? null,
    title: r['title'],
    body: r['body'],
  };
}

/**
 * One stored placement, checked field by field, or null when the server's
 * row is not shaped like one (round 3 F-056).
 */
function toPlacement(raw: unknown): RemotePlacement | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const nullableString = (v: unknown) => v === null || typeof v === 'string';
  if (
    typeof p['rule_id'] !== 'string' ||
    typeof p['rule_version'] !== 'number' ||
    !Number.isSafeInteger(p['rule_version']) ||
    typeof p['content_hash'] !== 'string' ||
    typeof p['file_path'] !== 'string' ||
    !isPlacementStatus(p['status']) ||
    !nullableString(p['repo_full_name'] ?? null) ||
    !nullableString(p['last_checked_commit'] ?? null)
  ) {
    return null;
  }
  return {
    rule_id: p['rule_id'],
    rule_version: p['rule_version'],
    content_hash: p['content_hash'],
    repo_full_name: (p['repo_full_name'] as string | null | undefined) ?? null,
    file_path: p['file_path'],
    status: p['status'],
    last_checked_commit:
      (p['last_checked_commit'] as string | null | undefined) ?? null,
  };
}

function isKnownRuleHash(v: unknown): v is KnownRuleHash {
  if (!v || typeof v !== 'object') return false;
  const k = v as Record<string, unknown>;
  if (typeof k['hash'] !== 'string' || k['hash'] === '') return false;
  if (k['state'] === 'accepted') return Number.isInteger(k['version']);
  return (
    (k['state'] === 'pending' || k['state'] === 'rejected') &&
    Number.isInteger(k['base_version'])
  );
}

async function getRule(url: string, path: Record<string, unknown>) {
  const result = await client.get<unknown, unknown>({
    url,
    path,
    security: BEARER,
  });
  if (result.ok) {
    // Null only for a 404: a 200 that is not a rule is an error, never an
    // unknown key (round 4 F-042).
    const rule = toRule(result.data);
    if (!rule) {
      throw new RulesApiError(
        result.response.status,
        'reading a rule failed: the answer is not a rule',
      );
    }
    return rule;
  }
  if (result.response.status === 404) return null;
  throw new RulesApiError(
    result.response.status,
    `reading a rule failed: ${describe(result.response.status, result.error)}`,
  );
}

export function createRulesApi(): RulesApi {
  return {
    getRuleByKey(key) {
      const n = /^RULE-(\d+)$/i.exec(key.trim())?.[1];
      if (!n) return Promise.resolve(null);
      return getRule(RULES_ROUTES.ruleByKey.url, { key: n });
    },
    getRuleById(id) {
      return getRule(RULES_ROUTES.ruleById.url, { id });
    },
    async listPlacements(query) {
      const result = await client.get<unknown, unknown>({
        url: RULES_ROUTES.placementsList.url,
        query,
        security: BEARER,
      });
      if (!result.ok) {
        throw new RulesApiError(
          result.response.status,
          `listing placements failed: ${describe(result.response.status, result.error)}`,
        );
      }
      // Never read an unexpected answer as "no placements": a full
      // --publish run would then miss every stored placement (round 3
      // F-056).
      const placements = (result.data as { placements?: unknown } | null)
        ?.placements;
      if (!Array.isArray(placements)) {
        throw new RulesApiError(
          result.response.status,
          'listing placements failed: the answer holds no placements list',
        );
      }
      return placements.map((raw, i) => {
        const placement = toPlacement(raw);
        if (!placement) {
          throw new RulesApiError(
            result.response.status,
            `listing placements failed: placement ${i} is not a placement row`,
          );
        }
        return placement;
      });
    },
    async reportPlacements(report) {
      const result = await client.post<unknown, unknown>({
        url: RULES_ROUTES.placementsReport.url,
        body: report,
        headers: { 'Content-Type': 'application/json' },
        security: BEARER,
      });
      if (!result.ok) {
        throw new RulesApiError(
          result.response.status,
          `reporting placements failed: ${describe(result.response.status, result.error)}`,
        );
      }
      // Never read an unexpected answer as "every key stored" (round 4
      // F-042).
      const unknownKeys = (result.data as { unknown_keys?: unknown } | null)
        ?.unknown_keys;
      if (
        !Array.isArray(unknownKeys) ||
        !unknownKeys.every((k): k is string => typeof k === 'string')
      ) {
        throw new RulesApiError(
          result.response.status,
          'reporting placements failed: the answer holds no unknown_keys list',
        );
      }
      return { unknown_keys: unknownKeys };
    },
    async knownHashes(ruleId) {
      const result = await client.get<unknown, unknown>({
        url: RULES_ROUTES.knownHashes.url,
        path: { id: ruleId },
        security: BEARER,
      });
      if (!result.ok) {
        if (result.response.status === 404) return null;
        throw new RulesApiError(
          result.response.status,
          `reading a rule's known versions failed: ${describe(result.response.status, result.error)}`,
        );
      }
      const hashes = (result.data as { hashes?: unknown } | null)?.hashes;
      if (!Array.isArray(hashes)) {
        throw new RulesApiError(
          result.response.status,
          "reading a rule's known versions failed: the answer has no hashes",
        );
      }
      return hashes.filter(isKnownRuleHash);
    },
    async proposeVersion(ruleId, content) {
      const result = await client.post<unknown, unknown>({
        url: RULES_ROUTES.ruleVersion.url,
        path: { id: ruleId },
        body: content,
        headers: { 'Content-Type': 'application/json' },
        security: BEARER,
      });
      if (!result.ok) {
        throw new RulesApiError(
          result.response.status,
          `filing a pending version failed: ${describe(result.response.status, result.error)}`,
        );
      }
      const data = (result.data ?? {}) as Record<string, unknown>;
      const outcome = data['outcome'];
      const identifier = data['decision_identifier'];
      return {
        outcome:
          outcome === 'filed' || outcome === 'open' || outcome === 'rejected'
            ? outcome
            : null,
        decision_identifier: typeof identifier === 'string' ? identifier : null,
      };
    },
  };
}
