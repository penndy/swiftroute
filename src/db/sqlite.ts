import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  BLUEPRINT_CONSTRAINTS,
  DEMO_TRACKING_ID,
  SERVICE_TIERS,
  SHIPMENT_STATUSES,
  buildDemoShipment,
  formatTrackingId,
  isValidTrackingId,
  normalizeTrackingId,
  validateCreateShipmentInput,
  validatePrivateDetailsInput,
  validateStaffMemberInput,
  type AdminUserRecord,
  type MilestoneEntry,
  type PrivateRecipientDetails,
  type PublicShipment,
  type ServiceTier,
  type ShipmentStatus,
} from '../utils/swiftroute.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveSchemaSqlPath(): string {
  const candidates = [
    path.resolve(__dirname, '../../sql/schema.sql'),
    path.resolve(__dirname, 'sql/schema.sql'),
    path.resolve(process.cwd(), 'sql/schema.sql'),
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[2];
}

const SCHEMA_SQL_PATH = resolveSchemaSqlPath();

export class ValidationError extends Error {
  readonly statusCode = 400;
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export class AuthorizationError extends Error {
  readonly statusCode = 403;
  constructor(message = 'Forbidden') {
    super(message);
    this.name = 'AuthorizationError';
  }
}

export class IdempotencyConflictError extends Error {
  readonly statusCode = 409;
  constructor(message = 'Idempotency-Key conflict.') {
    super(message);
    this.name = 'IdempotencyConflictError';
  }
}

export interface DispatchAuditEntry {
  id: number;
  actorUid: string;
  actorEmail: string;
  action: string;
  trackingId: string | null;
  summary: string;
  createdAt: string;
}

export interface CreateShipmentPayload {
  trackingId: string;
  status: ShipmentStatus;
  originCity: string;
  destinationCity: string;
  currentHub: string;
  estimatedDeliveryDate: string;
  serviceTier: ServiceTier;
  initialNote: string;
  milestoneId?: string;
  timestampIso?: string;
  recipientName: string;
  recipientPhone: string;
  recipientEmail: string;
  streetAddress: string;
  internalDispatchNotes: string;
  actorUid: string;
  actorEmail: string;
  idempotencyKey?: string;
}

export interface AppendMilestonePayload {
  trackingId: string;
  status: ShipmentStatus;
  currentHub: string;
  estimatedDeliveryDate: string;
  note: string;
  milestoneId?: string;
  timestampIso?: string;
  actorUid: string;
  actorEmail: string;
  idempotencyKey?: string;
}

export interface UpdatePrivateDetailsPayload {
  trackingId: string;
  recipientName: string;
  recipientPhone: string;
  recipientEmail: string;
  streetAddress: string;
  internalDispatchNotes: string;
  actorUid: string;
  actorEmail: string;
  idempotencyKey?: string;
}

export interface ReconcileShipmentPayload {
  trackingId: string;
  status: ShipmentStatus;
  originCity: string;
  destinationCity: string;
  currentHub: string;
  estimatedDeliveryDate: string;
  serviceTier: ServiceTier;
  milestones: Array<
    Omit<MilestoneEntry, 'id' | 'timestampIso'> & {
      id?: string;
      timestampIso?: string;
    }
  >;
  privateDetails?: {
    recipientName: string;
    recipientPhone: string;
    recipientEmail: string;
    streetAddress: string;
    internalDispatchNotes: string;
  };
  actorUid: string;
  actorEmail: string;
  isSuperAdmin: boolean;
  idempotencyKey?: string;
}

interface ShipmentRow {
  tracking_id: string;
  display_tracking_id: string;
  status: string;
  origin_city: string;
  destination_city: string;
  current_hub: string;
  estimated_delivery_date: string;
  service_tier: string;
  created_by_uid: string;
  created_at: string;
  updated_at: string;
}

interface MilestoneRow {
  id: string;
  tracking_id: string;
  status: string;
  hub_city: string;
  note: string;
  timestamp_iso: string;
}

interface PrivateDetailsRow {
  tracking_id: string;
  recipient_name: string;
  recipient_phone: string;
  recipient_email: string;
  street_address: string;
  internal_dispatch_notes: string;
}

interface StaffRow {
  uid: string;
  email: string;
  display_name: string;
  role: string;
  active: number;
}

interface AuditRow {
  id: number;
  actor_uid: string;
  actor_email: string;
  action: string;
  tracking_id: string | null;
  summary: string;
  created_at: string;
}

export class SwiftRouteSqlStore {
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(dbPath?: string) {
    const resolvedPath =
      dbPath ||
      process.env.SQLITE_DB_PATH ||
      path.resolve(process.cwd(), 'data', 'swiftroute.db');

    if (resolvedPath !== ':memory:') {
      fs.mkdirSync(path.dirname(resolvedPath), { recursive: true });
    }

    this.db = new DatabaseSync(resolvedPath);
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.db.exec('PRAGMA temp_store = MEMORY;');
    if (resolvedPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA synchronous = NORMAL;');
    }

    const schemaSql = fs.readFileSync(SCHEMA_SQL_PATH, 'utf8');
    this.db.exec(schemaSql);
    this.seedDemoShipmentIfMissing();
  }

  ping(): boolean {
    if (this.closed) return false;
    try {
      const row = this.db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
      return row?.ok === 1;
    } catch {
      return false;
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }

  private runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = fn();
      this.db.exec('COMMIT;');
      return result;
    } catch (error) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore rollback errors if connection already rolled back
      }
      throw error;
    }
  }

  private normalizeIdempotencyKey(raw?: string): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > 128 || !/^[a-zA-Z0-9_.:-]+$/.test(trimmed)) {
      throw new ValidationError('Invalid Idempotency-Key header format.');
    }
    return trimmed;
  }

  private computePayloadHash(value: unknown): string {
    return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  }

  private resolveSafeMilestoneId(raw?: string): string {
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed && trimmed.length <= 128 && /^[a-zA-Z0-9_-]+$/.test(trimmed)) {
        return trimmed;
      }
    }
    return `ms-${crypto.randomUUID()}`;
  }

  private resolveSafeTimestampIso(raw?: string): string {
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed.length >= 10 && trimmed.length <= 40 && !Number.isNaN(Date.parse(trimmed))) {
        return trimmed;
      }
    }
    return new Date().toISOString();
  }

  private getIdempotentReplay<T>(
    idempotencyKey: string | null,
    operation: string,
    actorUid: string,
    payloadHash: string,
  ): T | null {
    if (!idempotencyKey) return null;
    const row = this.db
      .prepare(
        `SELECT operation, actor_uid, payload_hash, response_json
         FROM sync_idempotency_keys
         WHERE idempotency_key = ?`,
      )
      .get(idempotencyKey) as
      | {
          operation: string;
          actor_uid: string;
          payload_hash: string;
          response_json: string;
        }
      | undefined;

    if (!row) return null;
    if (row.operation !== operation || row.actor_uid !== actorUid || row.payload_hash !== payloadHash) {
      throw new IdempotencyConflictError(
        'Idempotency-Key has already been used with a different operation or payload.',
      );
    }
    return JSON.parse(row.response_json) as T;
  }

  private saveIdempotentResponse(
    idempotencyKey: string | null,
    operation: string,
    trackingId: string | null,
    actorUid: string,
    payloadHash: string,
    statusCode: number,
    responseValue: unknown,
    createdAt: string,
  ): void {
    const cutoffIso = new Date(Date.now() - 7 * 86_400_000).toISOString();
    this.db
      .prepare(
        `DELETE FROM sync_idempotency_keys
         WHERE idempotency_key IN (
           SELECT idempotency_key FROM sync_idempotency_keys WHERE created_at < ? LIMIT 100
         )`,
      )
      .run(cutoffIso);

    if (!idempotencyKey) return;
    this.db
      .prepare(
        `INSERT OR IGNORE INTO sync_idempotency_keys (
          idempotency_key, operation, tracking_id, actor_uid, payload_hash, status_code, response_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        idempotencyKey,
        operation,
        trackingId,
        actorUid,
        payloadHash,
        statusCode,
        JSON.stringify(responseValue),
        createdAt,
      );
  }

  private seedDemoShipmentIfMissing(): void {
    const existing = this.db
      .prepare('SELECT tracking_id FROM shipments WHERE tracking_id = ?')
      .get(DEMO_TRACKING_ID) as { tracking_id: string } | undefined;
    if (existing) return;

    const demo = buildDemoShipment();
    const nowIso = new Date().toISOString();
    this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO shipments (
            tracking_id, display_tracking_id, status, origin_city, destination_city,
            current_hub, estimated_delivery_date, service_tier, created_by_uid, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          demo.trackingId,
          demo.displayTrackingId,
          demo.status,
          demo.originCity,
          demo.destinationCity,
          demo.currentHub,
          demo.estimatedDeliveryDate,
          demo.serviceTier,
          'system-demo-seed',
          nowIso,
          demo.updatedAtIso || nowIso,
        );

      const insertMilestone = this.db.prepare(
        `INSERT OR IGNORE INTO shipment_milestones (
          id, tracking_id, status, hub_city, note, timestamp_iso, recorded_by_uid
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const m of demo.milestones) {
        insertMilestone.run(
          m.id,
          demo.trackingId,
          m.status,
          m.hubCity,
          m.note,
          m.timestampIso,
          'system-demo-seed',
        );
      }

      this.db
        .prepare(
          `INSERT OR IGNORE INTO private_recipient_details (
            tracking_id, recipient_name, recipient_phone, recipient_email,
            street_address, internal_dispatch_notes, updated_by_uid, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          demo.trackingId,
          'Alex Mercer (Pacific MedSupply)',
          '+1 (206) 555-0194',
          'receiving@pacificmedsupply.example',
          '1420 Westlake Ave N, Loading Dock 3, Seattle, WA 98109',
          'Call dock supervisor 15 minutes prior to arrival. Signature required upon delivery.',
          'system-demo-seed',
          nowIso,
          nowIso,
        );
    });
  }

  private mapShipmentRow(row: ShipmentRow, milestones: MilestoneEntry[]): PublicShipment {
    const status = SHIPMENT_STATUSES.includes(row.status as ShipmentStatus)
      ? (row.status as ShipmentStatus)
      : 'Order Created';
    const serviceTier = SERVICE_TIERS.includes(row.service_tier as ServiceTier)
      ? (row.service_tier as ServiceTier)
      : SERVICE_TIERS[0];

    return {
      trackingId: row.tracking_id,
      displayTrackingId: row.display_tracking_id,
      status,
      originCity: row.origin_city,
      destinationCity: row.destination_city,
      currentHub: row.current_hub,
      estimatedDeliveryDate: row.estimated_delivery_date,
      serviceTier,
      milestones,
      createdByUid: row.created_by_uid,
      updatedAtIso: row.updated_at,
      source: 'firestore',
    };
  }

  private getMilestonesForTrackingId(trackingId: string): MilestoneEntry[] {
    const rows = this.db
      .prepare(
        `SELECT id, tracking_id, status, hub_city, note, timestamp_iso
         FROM shipment_milestones
         WHERE tracking_id = ?
         ORDER BY timestamp_iso DESC
         LIMIT ?`,
      )
      .all(trackingId, BLUEPRINT_CONSTRAINTS.maxMilestones) as unknown as MilestoneRow[];

    return rows.map((m) => ({
      id: m.id,
      status: SHIPMENT_STATUSES.includes(m.status as ShipmentStatus)
        ? (m.status as ShipmentStatus)
        : 'Order Created',
      hubCity: m.hub_city,
      note: m.note,
      timestampIso: m.timestamp_iso,
    }));
  }

  /**
   * Public non-sensitive lookup. Strictly selects public hub columns only;
   * never joins or reads private_recipient_details.
   */
  getPublicShipmentById(rawTrackingId: string): PublicShipment | null {
    const canonical = normalizeTrackingId(rawTrackingId);
    if (!isValidTrackingId(canonical)) return null;

    try {
      const row = this.db
        .prepare(
          `SELECT tracking_id, display_tracking_id, status, origin_city, destination_city,
                  current_hub, estimated_delivery_date, service_tier, created_by_uid, created_at, updated_at
           FROM shipments
           WHERE tracking_id = ?`,
        )
        .get(canonical) as ShipmentRow | undefined;

      if (!row) return null;
      const milestones = this.getMilestonesForTrackingId(canonical);
      return this.mapShipmentRow(row, milestones);
    } catch (error) {
      console.error('SQLite public shipment query failed:', error);
      throw new Error('Unable to retrieve shipment telemetry.', { cause: error });
    }
  }

  listShipmentsForStaff(actorUid: string, isSuperAdmin: boolean): PublicShipment[] {
    try {
      const rows = (
        isSuperAdmin
          ? this.db
              .prepare(
                `SELECT tracking_id, display_tracking_id, status, origin_city, destination_city,
                        current_hub, estimated_delivery_date, service_tier, created_by_uid, created_at, updated_at
                 FROM shipments
                 ORDER BY updated_at DESC
                 LIMIT 200`,
              )
              .all()
          : this.db
              .prepare(
                `SELECT tracking_id, display_tracking_id, status, origin_city, destination_city,
                        current_hub, estimated_delivery_date, service_tier, created_by_uid, created_at, updated_at
                 FROM shipments
                 WHERE created_by_uid = ?
                 ORDER BY updated_at DESC
                 LIMIT 200`,
              )
              .all(actorUid)
      ) as unknown as ShipmentRow[];

      return rows.map((row) =>
        this.mapShipmentRow(row, this.getMilestonesForTrackingId(row.tracking_id)),
      );
    } catch (error) {
      console.error('SQLite listShipmentsForStaff failed:', error);
      throw new Error('Unable to load dispatch shipments.', { cause: error });
    }
  }

  getPrivateDetailsForStaff(
    rawTrackingId: string,
    actorUid: string,
    isSuperAdmin: boolean,
  ): PrivateRecipientDetails | null {
    const canonical = normalizeTrackingId(rawTrackingId);
    if (!isValidTrackingId(canonical)) return null;

    try {
      const parent = this.db
        .prepare('SELECT created_by_uid FROM shipments WHERE tracking_id = ?')
        .get(canonical) as { created_by_uid: string } | undefined;
      if (!parent) return null;
      if (!isSuperAdmin && parent.created_by_uid !== actorUid) {
        return null;
      }

      const row = this.db
        .prepare(
          `SELECT tracking_id, recipient_name, recipient_phone, recipient_email,
                  street_address, internal_dispatch_notes
           FROM private_recipient_details
           WHERE tracking_id = ?`,
        )
        .get(canonical) as PrivateDetailsRow | undefined;

      if (!row) return null;
      return {
        trackingId: row.tracking_id,
        recipientName: row.recipient_name,
        recipientPhone: row.recipient_phone,
        recipientEmail: row.recipient_email,
        streetAddress: row.street_address,
        internalDispatchNotes: row.internal_dispatch_notes,
      };
    } catch (error) {
      console.error('SQLite getPrivateDetailsForStaff failed:', error);
      throw new Error('Unable to load recipient details.', { cause: error });
    }
  }

  createShipmentWithDetails(payload: CreateShipmentPayload): PublicShipment {
    const canonical = normalizeTrackingId(payload.trackingId);
    const idempotencyKey = this.normalizeIdempotencyKey(payload.idempotencyKey);
    const validationErr = validateCreateShipmentInput({
      trackingId: canonical,
      originCity: payload.originCity,
      destinationCity: payload.destinationCity,
      currentHub: payload.currentHub,
      estimatedDeliveryDate: payload.estimatedDeliveryDate,
      initialNote: payload.initialNote,
      recipientName: payload.recipientName,
      recipientPhone: payload.recipientPhone,
      recipientEmail: payload.recipientEmail,
      streetAddress: payload.streetAddress,
      internalDispatchNotes: payload.internalDispatchNotes,
    });
    if (validationErr) {
      throw new ValidationError(validationErr);
    }

    if (!SHIPMENT_STATUSES.includes(payload.status)) {
      throw new ValidationError('Invalid shipment status.');
    }
    if (!SERVICE_TIERS.includes(payload.serviceTier)) {
      throw new ValidationError('Invalid service tier.');
    }

    const nowIso = this.resolveSafeTimestampIso(payload.timestampIso);
    const displayTrackingId = formatTrackingId(canonical);
    const milestoneId = this.resolveSafeMilestoneId(payload.milestoneId);
    const cleanOrigin = payload.originCity.trim().slice(0, BLUEPRINT_CONSTRAINTS.originCityMax);
    const cleanDest = payload.destinationCity.trim().slice(0, BLUEPRINT_CONSTRAINTS.destinationCityMax);
    const cleanHub = payload.currentHub.trim().slice(0, BLUEPRINT_CONSTRAINTS.currentHubMax);
    const cleanEta = payload.estimatedDeliveryDate.trim();
    const cleanNote = payload.initialNote.trim().slice(0, BLUEPRINT_CONSTRAINTS.milestoneNoteMax);
    const cleanRName = payload.recipientName.trim().slice(0, BLUEPRINT_CONSTRAINTS.recipientNameMax);
    const cleanRPhone = payload.recipientPhone.trim().slice(0, BLUEPRINT_CONSTRAINTS.recipientPhoneMax);
    const cleanREmail = payload.recipientEmail.trim().slice(0, BLUEPRINT_CONSTRAINTS.recipientEmailMax);
    const cleanStreet = payload.streetAddress.trim().slice(0, BLUEPRINT_CONSTRAINTS.streetAddressMax);
    const cleanNotes = payload.internalDispatchNotes.trim().slice(0, BLUEPRINT_CONSTRAINTS.internalNotesMax);

    const payloadHash = this.computePayloadHash({
      canonical,
      status: payload.status,
      cleanOrigin,
      cleanDest,
      cleanHub,
      cleanEta,
      serviceTier: payload.serviceTier,
      cleanNote,
      cleanRName,
      cleanRPhone,
      cleanREmail,
      cleanStreet,
      cleanNotes,
    });

    try {
      const replayedOrCreated = this.runInTransaction(() => {
        const replayed = this.getIdempotentReplay<PublicShipment>(
          idempotencyKey,
          'CREATE_SHIPMENT',
          payload.actorUid,
          payloadHash,
        );
        if (replayed) {
          return replayed;
        }

        this.db
          .prepare(
            `INSERT INTO shipments (
              tracking_id, display_tracking_id, status, origin_city, destination_city,
              current_hub, estimated_delivery_date, service_tier, created_by_uid, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            canonical,
            displayTrackingId,
            payload.status,
            cleanOrigin,
            cleanDest,
            cleanHub,
            cleanEta,
            payload.serviceTier,
            payload.actorUid,
            nowIso,
            nowIso,
          );

        this.db
          .prepare(
            `INSERT INTO shipment_milestones (
              id, tracking_id, status, hub_city, note, timestamp_iso, recorded_by_uid
            ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            milestoneId,
            canonical,
            payload.status,
            cleanHub,
            cleanNote,
            nowIso,
            payload.actorUid,
          );

        this.db
          .prepare(
            `INSERT INTO private_recipient_details (
              tracking_id, recipient_name, recipient_phone, recipient_email,
              street_address, internal_dispatch_notes, updated_by_uid, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            canonical,
            cleanRName,
            cleanRPhone,
            cleanREmail,
            cleanStreet,
            cleanNotes,
            payload.actorUid,
            nowIso,
            nowIso,
          );

        this.db
          .prepare(
            `INSERT INTO dispatch_audit_logs (
              actor_uid, actor_email, action, tracking_id, summary, created_at
            ) VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            payload.actorUid,
            payload.actorEmail,
            'CREATE_SHIPMENT',
            canonical,
            `Created ${displayTrackingId} (${cleanOrigin} -> ${cleanDest})`,
            nowIso,
          );

        const created = this.getPublicShipmentById(canonical);
        if (!created) {
          throw new Error('Failed to load created shipment.');
        }

        this.saveIdempotentResponse(
          idempotencyKey,
          'CREATE_SHIPMENT',
          canonical,
          payload.actorUid,
          payloadHash,
          201,
          created,
          nowIso,
        );

        return created;
      });

      return replayedOrCreated;
    } catch (error) {
      if (error instanceof IdempotencyConflictError || error instanceof ValidationError) {
        throw error;
      }
      console.error('SQLite createShipmentWithDetails failed:', error);
      throw new Error(
        error instanceof Error && error.message.includes('UNIQUE')
          ? 'A shipment with this tracking ID already exists.'
          : 'Failed to persist shipment record.',
        { cause: error },
      );
    }
  }

  appendMilestone(payload: AppendMilestonePayload): PublicShipment | null {
    const canonical = normalizeTrackingId(payload.trackingId);
    const idempotencyKey = this.normalizeIdempotencyKey(payload.idempotencyKey);
    if (!isValidTrackingId(canonical)) {
      throw new ValidationError('Invalid tracking ID.');
    }
    if (!SHIPMENT_STATUSES.includes(payload.status)) {
      throw new ValidationError('Invalid shipment status.');
    }
    const hub = payload.currentHub.trim();
    if (
      hub.length < BLUEPRINT_CONSTRAINTS.currentHubMin ||
      hub.length > BLUEPRINT_CONSTRAINTS.currentHubMax
    ) {
      throw new ValidationError('Current hub must be between 2 and 100 characters.');
    }
    const cleanEta = payload.estimatedDeliveryDate.trim();
    if (!BLUEPRINT_CONSTRAINTS.datePattern.test(cleanEta)) {
      throw new ValidationError('Estimated delivery date must be YYYY-MM-DD.');
    }

    const noteText = (
      payload.note.trim() || `Shipment marked as ${payload.status} at ${hub}.`
    ).slice(0, BLUEPRINT_CONSTRAINTS.milestoneNoteMax);
    const nowIso = this.resolveSafeTimestampIso(payload.timestampIso);
    const milestoneId = this.resolveSafeMilestoneId(payload.milestoneId);
    const payloadHash = this.computePayloadHash({
      canonical,
      status: payload.status,
      hub,
      cleanEta,
      noteText,
      milestoneId: payload.milestoneId ? milestoneId : undefined,
    });

    try {
      return this.runInTransaction(() => {
        const replayed = this.getIdempotentReplay<PublicShipment>(
          idempotencyKey,
          'APPEND_MILESTONE',
          payload.actorUid,
          payloadHash,
        );
        if (replayed) {
          return replayed;
        }

        const existing = this.db
          .prepare('SELECT tracking_id FROM shipments WHERE tracking_id = ?')
          .get(canonical) as { tracking_id: string } | undefined;
        if (!existing) return null;

        const existingMilestone = this.db
          .prepare('SELECT id, tracking_id FROM shipment_milestones WHERE id = ?')
          .get(milestoneId) as { id: string; tracking_id: string } | undefined;

        if (existingMilestone && existingMilestone.tracking_id !== canonical) {
          throw new ValidationError('Milestone ID already belongs to another shipment.');
        }

        if (!existingMilestone) {
          this.db
            .prepare(
              `UPDATE shipments
               SET status = ?, current_hub = ?, estimated_delivery_date = ?, updated_at = ?
               WHERE tracking_id = ?`,
            )
            .run(payload.status, hub, cleanEta, nowIso, canonical);

          this.db
            .prepare(
              `INSERT INTO shipment_milestones (
                id, tracking_id, status, hub_city, note, timestamp_iso, recorded_by_uid
              ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(milestoneId, canonical, payload.status, hub, noteText, nowIso, payload.actorUid);

          this.db
            .prepare(
              `INSERT INTO dispatch_audit_logs (
                actor_uid, actor_email, action, tracking_id, summary, created_at
              ) VALUES (?, ?, ?, ?, ?, ?)`,
            )
            .run(
              payload.actorUid,
              payload.actorEmail,
              'APPEND_MILESTONE',
              canonical,
              `Updated status to ${payload.status} at ${hub}`,
              nowIso,
            );
        }

        const updatedShipment = this.getPublicShipmentById(canonical);
        if (updatedShipment) {
          this.saveIdempotentResponse(
            idempotencyKey,
            'APPEND_MILESTONE',
            canonical,
            payload.actorUid,
            payloadHash,
            200,
            updatedShipment,
            nowIso,
          );
        }
        return updatedShipment;
      });
    } catch (error) {
      if (error instanceof IdempotencyConflictError || error instanceof ValidationError) {
        throw error;
      }
      console.error('SQLite appendMilestone failed:', error);
      throw new Error('Failed to record shipment milestone.', { cause: error });
    }
  }

  updatePrivateDetails(payload: UpdatePrivateDetailsPayload): PrivateRecipientDetails | null {
    const canonical = normalizeTrackingId(payload.trackingId);
    const idempotencyKey = this.normalizeIdempotencyKey(payload.idempotencyKey);
    if (!isValidTrackingId(canonical)) {
      throw new ValidationError('Invalid tracking ID.');
    }

    const validationErr = validatePrivateDetailsInput({
      recipientName: payload.recipientName,
      recipientPhone: payload.recipientPhone,
      recipientEmail: payload.recipientEmail,
      streetAddress: payload.streetAddress,
      internalDispatchNotes: payload.internalDispatchNotes,
    });
    if (validationErr) {
      throw new ValidationError(validationErr);
    }

    const cleanDetails: PrivateRecipientDetails = {
      trackingId: canonical,
      recipientName: payload.recipientName.trim().slice(0, BLUEPRINT_CONSTRAINTS.recipientNameMax),
      recipientPhone: payload.recipientPhone.trim().slice(0, BLUEPRINT_CONSTRAINTS.recipientPhoneMax),
      recipientEmail: payload.recipientEmail.trim().slice(0, BLUEPRINT_CONSTRAINTS.recipientEmailMax),
      streetAddress: payload.streetAddress.trim().slice(0, BLUEPRINT_CONSTRAINTS.streetAddressMax),
      internalDispatchNotes: payload.internalDispatchNotes
        .trim()
        .slice(0, BLUEPRINT_CONSTRAINTS.internalNotesMax),
    };
    const payloadHash = this.computePayloadHash(cleanDetails);
    const nowIso = new Date().toISOString();

    try {
      return this.runInTransaction(() => {
        const replayed = this.getIdempotentReplay<PrivateRecipientDetails>(
          idempotencyKey,
          'UPDATE_PRIVATE_DETAILS',
          payload.actorUid,
          payloadHash,
        );
        if (replayed) {
          return replayed;
        }

        const parent = this.db
          .prepare('SELECT tracking_id FROM shipments WHERE tracking_id = ?')
          .get(canonical) as { tracking_id: string } | undefined;
        if (!parent) return null;

        this.db
          .prepare(
            `INSERT INTO private_recipient_details (
              tracking_id, recipient_name, recipient_phone, recipient_email,
              street_address, internal_dispatch_notes, updated_by_uid, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(tracking_id) DO UPDATE SET
              recipient_name = excluded.recipient_name,
              recipient_phone = excluded.recipient_phone,
              recipient_email = excluded.recipient_email,
              street_address = excluded.street_address,
              internal_dispatch_notes = excluded.internal_dispatch_notes,
              updated_by_uid = excluded.updated_by_uid,
              updated_at = excluded.updated_at`,
          )
          .run(
            canonical,
            cleanDetails.recipientName,
            cleanDetails.recipientPhone,
            cleanDetails.recipientEmail,
            cleanDetails.streetAddress,
            cleanDetails.internalDispatchNotes,
            payload.actorUid,
            nowIso,
            nowIso,
          );

        this.db
          .prepare(
            `INSERT INTO dispatch_audit_logs (
              actor_uid, actor_email, action, tracking_id, summary, created_at
            ) VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            payload.actorUid,
            payload.actorEmail,
            'UPDATE_PRIVATE_DETAILS',
            canonical,
            'Updated internal recipient delivery instructions',
            nowIso,
          );

        this.saveIdempotentResponse(
          idempotencyKey,
          'UPDATE_PRIVATE_DETAILS',
          canonical,
          payload.actorUid,
          payloadHash,
          200,
          cleanDetails,
          nowIso,
        );

        return cleanDetails;
      });
    } catch (error) {
      if (error instanceof IdempotencyConflictError || error instanceof ValidationError) {
        throw error;
      }
      console.error('SQLite updatePrivateDetails failed:', error);
      throw new Error('Failed to update recipient details.', { cause: error });
    }
  }

  reconcileShipmentFromSnapshot(payload: ReconcileShipmentPayload): {
    shipment: PublicShipment;
    privateDetails: PrivateRecipientDetails | null;
  } {
    const canonical = normalizeTrackingId(payload.trackingId);
    const idempotencyKey = this.normalizeIdempotencyKey(payload.idempotencyKey);
    if (!isValidTrackingId(canonical)) {
      throw new ValidationError('Invalid tracking ID.');
    }
    if (!SHIPMENT_STATUSES.includes(payload.status)) {
      throw new ValidationError('Invalid shipment status.');
    }
    if (!SERVICE_TIERS.includes(payload.serviceTier)) {
      throw new ValidationError('Invalid service tier.');
    }

    const origin = payload.originCity.trim();
    if (origin.length < BLUEPRINT_CONSTRAINTS.originCityMin || origin.length > BLUEPRINT_CONSTRAINTS.originCityMax) {
      throw new ValidationError(
        `Origin city must be ${BLUEPRINT_CONSTRAINTS.originCityMin}–${BLUEPRINT_CONSTRAINTS.originCityMax} characters.`,
      );
    }
    const dest = payload.destinationCity.trim();
    if (dest.length < BLUEPRINT_CONSTRAINTS.destinationCityMin || dest.length > BLUEPRINT_CONSTRAINTS.destinationCityMax) {
      throw new ValidationError(
        `Destination city must be ${BLUEPRINT_CONSTRAINTS.destinationCityMin}–${BLUEPRINT_CONSTRAINTS.destinationCityMax} characters.`,
      );
    }
    const hub = payload.currentHub.trim();
    if (hub.length < BLUEPRINT_CONSTRAINTS.currentHubMin || hub.length > BLUEPRINT_CONSTRAINTS.currentHubMax) {
      throw new ValidationError(
        `Current transit hub must be ${BLUEPRINT_CONSTRAINTS.currentHubMin}–${BLUEPRINT_CONSTRAINTS.currentHubMax} characters.`,
      );
    }
    const cleanEta = payload.estimatedDeliveryDate.trim();
    if (!BLUEPRINT_CONSTRAINTS.datePattern.test(cleanEta)) {
      throw new ValidationError('Estimated delivery date must use YYYY-MM-DD format.');
    }

    if (!Array.isArray(payload.milestones) || payload.milestones.length === 0) {
      throw new ValidationError('At least one milestone entry is required for reconciliation.');
    }

    const milestoneHashInputs: Array<{
      id: string | null;
      status: ShipmentStatus;
      hubCity: string;
      note: string;
      timestampIso: string | null;
    }> = [];

    const sanitizedMilestones: MilestoneEntry[] = payload.milestones
      .slice(0, BLUEPRINT_CONSTRAINTS.maxMilestones)
      .map((item) => {
        if (!SHIPMENT_STATUSES.includes(item.status)) {
          throw new ValidationError('Invalid milestone status in snapshot.');
        }
        const mHub = item.hubCity.trim().slice(0, BLUEPRINT_CONSTRAINTS.currentHubMax);
        const mNote = item.note.trim().slice(0, BLUEPRINT_CONSTRAINTS.milestoneNoteMax);
        if (mHub.length < BLUEPRINT_CONSTRAINTS.currentHubMin || mNote.length < BLUEPRINT_CONSTRAINTS.milestoneNoteMin) {
          throw new ValidationError('Milestone entries require valid hubCity and note values.');
        }
        const rawId = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : null;
        const rawTs =
          typeof item.timestampIso === 'string' && item.timestampIso.trim()
            ? item.timestampIso.trim()
            : null;
        milestoneHashInputs.push({
          id: rawId,
          status: item.status,
          hubCity: mHub,
          note: mNote,
          timestampIso: rawTs,
        });
        return {
          id: this.resolveSafeMilestoneId(item.id),
          status: item.status,
          hubCity: mHub,
          note: mNote,
          timestampIso: this.resolveSafeTimestampIso(item.timestampIso),
        };
      });

    let sanitizedPrivate: PrivateRecipientDetails | undefined;
    if (payload.privateDetails) {
      const privErr = validatePrivateDetailsInput(payload.privateDetails);
      if (privErr) {
        throw new ValidationError(privErr);
      }
      sanitizedPrivate = {
        trackingId: canonical,
        recipientName: payload.privateDetails.recipientName.trim().slice(0, BLUEPRINT_CONSTRAINTS.recipientNameMax),
        recipientPhone: payload.privateDetails.recipientPhone.trim().slice(0, BLUEPRINT_CONSTRAINTS.recipientPhoneMax),
        recipientEmail: payload.privateDetails.recipientEmail.trim().slice(0, BLUEPRINT_CONSTRAINTS.recipientEmailMax),
        streetAddress: payload.privateDetails.streetAddress.trim().slice(0, BLUEPRINT_CONSTRAINTS.streetAddressMax),
        internalDispatchNotes: payload.privateDetails.internalDispatchNotes
          .trim()
          .slice(0, BLUEPRINT_CONSTRAINTS.internalNotesMax),
      };
    }

    const payloadHash = this.computePayloadHash({
      canonical,
      status: payload.status,
      origin,
      dest,
      hub,
      cleanEta,
      serviceTier: payload.serviceTier,
      milestones: milestoneHashInputs,
      sanitizedPrivate,
    });
    const nowIso = new Date().toISOString();
    const displayTrackingId = formatTrackingId(canonical);

    try {
      return this.runInTransaction(() => {
        const replayed = this.getIdempotentReplay<{
          shipment: PublicShipment;
          privateDetails: PrivateRecipientDetails | null;
        }>(idempotencyKey, 'RECONCILE_SHIPMENT', payload.actorUid, payloadHash);
        if (replayed) {
          return replayed;
        }

        const existing = this.db
          .prepare('SELECT tracking_id, created_by_uid FROM shipments WHERE tracking_id = ?')
          .get(canonical) as { tracking_id: string; created_by_uid: string } | undefined;

        const isDemoSeedOwner =
          canonical === DEMO_TRACKING_ID && existing?.created_by_uid === 'system-demo-seed';

        if (
          existing &&
          !payload.isSuperAdmin &&
          !isDemoSeedOwner &&
          existing.created_by_uid !== payload.actorUid
        ) {
          throw new AuthorizationError('Forbidden');
        }

        const nextCreatorUid =
          existing && !isDemoSeedOwner ? existing.created_by_uid : payload.actorUid;

        this.db
          .prepare(
            `INSERT INTO shipments (
              tracking_id, display_tracking_id, status, origin_city, destination_city,
              current_hub, estimated_delivery_date, service_tier, created_by_uid, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(tracking_id) DO UPDATE SET
              status = excluded.status,
              origin_city = excluded.origin_city,
              destination_city = excluded.destination_city,
              current_hub = excluded.current_hub,
              estimated_delivery_date = excluded.estimated_delivery_date,
              service_tier = excluded.service_tier,
              created_by_uid = excluded.created_by_uid,
              updated_at = excluded.updated_at`,
          )
          .run(
            canonical,
            displayTrackingId,
            payload.status,
            origin,
            dest,
            hub,
            cleanEta,
            payload.serviceTier,
            nextCreatorUid,
            nowIso,
            nowIso,
          );

        const checkMilestoneOwner = this.db.prepare(
          'SELECT tracking_id FROM shipment_milestones WHERE id = ?',
        );
        const upsertMilestone = this.db.prepare(
          `INSERT INTO shipment_milestones (
            id, tracking_id, status, hub_city, note, timestamp_iso, recorded_by_uid
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO UPDATE SET
            status = excluded.status,
            hub_city = excluded.hub_city,
            note = excluded.note,
            timestamp_iso = excluded.timestamp_iso
          WHERE shipment_milestones.tracking_id = excluded.tracking_id`,
        );

        for (const m of sanitizedMilestones) {
          const owner = checkMilestoneOwner.get(m.id) as { tracking_id: string } | undefined;
          const safeMilestoneId =
            owner && owner.tracking_id !== canonical ? `${canonical}-${m.id}`.slice(0, 128) : m.id;
          upsertMilestone.run(
            safeMilestoneId,
            canonical,
            m.status,
            m.hubCity,
            m.note,
            m.timestampIso,
            payload.actorUid,
          );
        }

        if (sanitizedPrivate) {
          this.db
            .prepare(
              `INSERT INTO private_recipient_details (
                tracking_id, recipient_name, recipient_phone, recipient_email,
                street_address, internal_dispatch_notes, updated_by_uid, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(tracking_id) DO UPDATE SET
                recipient_name = excluded.recipient_name,
                recipient_phone = excluded.recipient_phone,
                recipient_email = excluded.recipient_email,
                street_address = excluded.street_address,
                internal_dispatch_notes = excluded.internal_dispatch_notes,
                updated_by_uid = excluded.updated_by_uid,
                updated_at = excluded.updated_at`,
            )
            .run(
              canonical,
              sanitizedPrivate.recipientName,
              sanitizedPrivate.recipientPhone,
              sanitizedPrivate.recipientEmail,
              sanitizedPrivate.streetAddress,
              sanitizedPrivate.internalDispatchNotes,
              payload.actorUid,
              nowIso,
              nowIso,
            );
        }

        this.db
          .prepare(
            `INSERT INTO dispatch_audit_logs (
              actor_uid, actor_email, action, tracking_id, summary, created_at
            ) VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run(
            payload.actorUid,
            payload.actorEmail,
            'RECONCILE_SHIPMENT',
            canonical,
            `Reconciled ${displayTrackingId} (${payload.status} at ${hub})`,
            nowIso,
          );

        const shipment = this.getPublicShipmentById(canonical);
        if (!shipment) {
          throw new Error('Failed to load reconciled shipment.');
        }

        const privateDetails = this.getPrivateDetailsForStaff(
          canonical,
          payload.actorUid,
          payload.isSuperAdmin,
        );
        const result = { shipment, privateDetails };

        this.saveIdempotentResponse(
          idempotencyKey,
          'RECONCILE_SHIPMENT',
          canonical,
          payload.actorUid,
          payloadHash,
          200,
          result,
          nowIso,
        );

        return result;
      });
    } catch (error) {
      if (
        error instanceof IdempotencyConflictError ||
        error instanceof ValidationError ||
        error instanceof AuthorizationError
      ) {
        throw error;
      }
      console.error('SQLite reconcileShipmentFromSnapshot failed:', error);
      throw new Error('Failed to reconcile shipment snapshot.', { cause: error });
    }
  }

  upsertStaffUser(
    record: AdminUserRecord,
    meta?: { idempotencyKey?: string; actorUid?: string; actorEmail?: string },
  ): AdminUserRecord {
    const validationErr = validateStaffMemberInput({
      uid: record.uid,
      email: record.email,
      displayName: record.displayName,
    });
    if (validationErr) {
      throw new ValidationError(validationErr);
    }

    const idempotencyKey = this.normalizeIdempotencyKey(meta?.idempotencyKey);
    const cleanRecord: AdminUserRecord = {
      uid: record.uid.trim(),
      email: record.email.trim().toLowerCase(),
      displayName: record.displayName.trim(),
      role: record.role,
      active: Boolean(record.active),
    };
    const payloadHash = this.computePayloadHash(cleanRecord);
    const actorUid = meta?.actorUid || cleanRecord.uid;
    const nowIso = new Date().toISOString();

    try {
      return this.runInTransaction(() => {
        const replayed = this.getIdempotentReplay<AdminUserRecord>(
          idempotencyKey,
          'UPSERT_STAFF',
          actorUid,
          payloadHash,
        );
        if (replayed) {
          return replayed;
        }

        this.db
          .prepare(
            `INSERT INTO staff_users (uid, email, display_name, role, active, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(uid) DO UPDATE SET
               email = excluded.email,
               display_name = excluded.display_name,
               role = excluded.role,
               active = excluded.active,
               updated_at = excluded.updated_at`,
          )
          .run(
            cleanRecord.uid,
            cleanRecord.email,
            cleanRecord.displayName,
            cleanRecord.role,
            cleanRecord.active ? 1 : 0,
            nowIso,
            nowIso,
          );

        if (meta?.actorUid && meta?.actorEmail) {
          this.db
            .prepare(
              `INSERT INTO dispatch_audit_logs (
                actor_uid, actor_email, action, tracking_id, summary, created_at
              ) VALUES (?, ?, ?, ?, ?, ?)`,
            )
            .run(
              meta.actorUid,
              meta.actorEmail,
              'AUTHORIZE_STAFF',
              null,
              `Authorized ${cleanRecord.role} (${cleanRecord.email})`,
              nowIso,
            );
        }

        this.saveIdempotentResponse(
          idempotencyKey,
          'UPSERT_STAFF',
          null,
          actorUid,
          payloadHash,
          201,
          cleanRecord,
          nowIso,
        );

        return cleanRecord;
      });
    } catch (error) {
      if (error instanceof IdempotencyConflictError || error instanceof ValidationError) {
        throw error;
      }
      console.error('SQLite upsertStaffUser failed:', error);
      throw new Error(
        error instanceof Error && error.message.includes('UNIQUE')
          ? 'A staff account with this email already exists for another UID.'
          : 'Failed to save staff authorization record.',
        { cause: error },
      );
    }
  }

  getStaffUserByUid(uid: string): AdminUserRecord | null {
    try {
      const row = this.db
        .prepare('SELECT uid, email, display_name, role, active FROM staff_users WHERE uid = ?')
        .get(uid) as StaffRow | undefined;
      if (!row) return null;
      return {
        uid: row.uid,
        email: row.email,
        displayName: row.display_name,
        role: row.role === 'super_admin' ? 'super_admin' : 'dispatcher',
        active: row.active === 1,
      };
    } catch {
      return null;
    }
  }

  isAuthorizedStaff(uid: string): boolean {
    const staff = this.getStaffUserByUid(uid);
    return Boolean(staff && staff.active);
  }

  listStaffUsers(): AdminUserRecord[] {
    try {
      const rows = this.db
        .prepare('SELECT uid, email, display_name, role, active FROM staff_users ORDER BY created_at DESC')
        .all() as unknown as StaffRow[];

      return rows.map((r) => ({
        uid: r.uid,
        email: r.email,
        displayName: r.display_name,
        role: r.role === 'super_admin' ? 'super_admin' : 'dispatcher',
        active: r.active === 1,
      }));
    } catch (error) {
      console.error('SQLite listStaffUsers failed:', error);
      throw new Error('Unable to list staff directory.', { cause: error });
    }
  }

  listAuditLogs(limit = 30): DispatchAuditEntry[] {
    const bounded = Math.max(1, Math.min(100, Math.floor(limit)));
    try {
      const rows = this.db
        .prepare(
          `SELECT id, actor_uid, actor_email, action, tracking_id, summary, created_at
           FROM dispatch_audit_logs
           ORDER BY id DESC
           LIMIT ?`,
        )
        .all(bounded) as unknown as AuditRow[];

      return rows.map((r) => ({
        id: r.id,
        actorUid: r.actor_uid,
        actorEmail: r.actor_email,
        action: r.action,
        trackingId: r.tracking_id,
        summary: r.summary,
        createdAt: r.created_at,
      }));
    } catch (error) {
      console.error('SQLite listAuditLogs failed:', error);
      throw new Error('Unable to load dispatch audit logs.', { cause: error });
    }
  }

  listAuditLogsForActor(actorUid: string, limit = 30): DispatchAuditEntry[] {
    const bounded = Math.max(1, Math.min(100, Math.floor(limit)));
    try {
      const rows = this.db
        .prepare(
          `SELECT id, actor_uid, actor_email, action, tracking_id, summary, created_at
           FROM dispatch_audit_logs
           WHERE actor_uid = ?
           ORDER BY id DESC
           LIMIT ?`,
        )
        .all(actorUid, bounded) as unknown as AuditRow[];

      return rows.map((r) => ({
        id: r.id,
        actorUid: r.actor_uid,
        actorEmail: r.actor_email,
        action: r.action,
        trackingId: r.tracking_id,
        summary: r.summary,
        createdAt: r.created_at,
      }));
    } catch (error) {
      console.error('SQLite listAuditLogsForActor failed:', error);
      throw new Error('Unable to load dispatch audit logs.', { cause: error });
    }
  }

  listAuditLogsForShipment(
    rawTrackingId: string,
    actorUid: string,
    isSuperAdmin: boolean,
    limit = 200,
  ): DispatchAuditEntry[] {
    const canonical = normalizeTrackingId(rawTrackingId);
    if (!isValidTrackingId(canonical)) {
      return [];
    }

    const bounded = Math.max(1, Math.min(250, Math.floor(limit)));
    try {
      const parent = this.db
        .prepare('SELECT created_by_uid FROM shipments WHERE tracking_id = ?')
        .get(canonical) as { created_by_uid: string } | undefined;
      if (!parent) {
        return [];
      }
      if (!isSuperAdmin && parent.created_by_uid !== actorUid) {
        throw new AuthorizationError('Forbidden');
      }

      const rows = (
        isSuperAdmin
          ? this.db
              .prepare(
                `SELECT id, actor_uid, actor_email, action, tracking_id, summary, created_at
                 FROM dispatch_audit_logs
                 WHERE tracking_id = ?
                 ORDER BY id DESC
                 LIMIT ?`,
              )
              .all(canonical, bounded)
          : this.db
              .prepare(
                `SELECT id, actor_uid, actor_email, action, tracking_id, summary, created_at
                 FROM dispatch_audit_logs
                 WHERE tracking_id = ? AND actor_uid = ?
                 ORDER BY id DESC
                 LIMIT ?`,
              )
              .all(canonical, actorUid, bounded)
      ) as unknown as AuditRow[];

      return rows.map((r) => ({
        id: r.id,
        actorUid: r.actor_uid,
        actorEmail: r.actor_email,
        action: r.action,
        trackingId: r.tracking_id,
        summary: r.summary,
        createdAt: r.created_at,
      }));
    } catch (error) {
      if (error instanceof AuthorizationError) {
        throw error;
      }
      console.error('SQLite listAuditLogsForShipment failed:', error);
      throw new Error('Unable to load shipment audit logs.', { cause: error });
    }
  }
}

let sharedStore: SwiftRouteSqlStore | null = null;

export function getSqlStore(): SwiftRouteSqlStore {
  if (!sharedStore) {
    sharedStore = new SwiftRouteSqlStore();
  }
  return sharedStore;
}
