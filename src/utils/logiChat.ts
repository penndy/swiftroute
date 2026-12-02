import {
  DEMO_DISPLAY_TRACKING_ID,
  SERVICE_TIERS,
  SHIPMENT_STATUSES,
  isValidTrackingId,
  normalizeTrackingId,
  type PublicShipment,
} from './swiftroute.ts';

export const LOGI_STANDARD_MODEL = 'gemini-4-hydrogen' as const;
export const LOGI_FAST_MODEL = 'gemini-3.1-flash-lite' as const;
export const LOGI_MAX_HISTORY_MESSAGES = 20;
export const LOGI_MAX_REQUEST_MESSAGES = 30;
export const LOGI_MAX_MESSAGE_CHARS = 1200;
export const LOGI_MAX_INPUT_MESSAGE_CHARS = 2400;
export const LOGI_MAX_TOTAL_INPUT_CHARS = 12_000;
export const LOGI_MAX_TRACKING_PARAM_CHARS = 32;

export type LogiModelId = typeof LOGI_STANDARD_MODEL | typeof LOGI_FAST_MODEL;
export type LogiChatRole = 'user' | 'model';

export interface LogiChatMessage {
  role: LogiChatRole;
  text: string;
}

export function selectLogiModel(fastMode?: boolean): LogiModelId {
  return fastMode ? LOGI_FAST_MODEL : LOGI_STANDARD_MODEL;
}

export function extractTrackingIdsFromText(text: string): string[] {
  if (!text || typeof text !== 'string') return [];

  const matches = new Set<string>();
  // Match SwiftRoute prefixed IDs (e.g. SR-8X92K4M1P0 or SR 8X92K4M1P0) or 12-char alphanumeric tokens
  const candidateRegex = /\b(?:SR[-\s]?[A-Z0-9]{10}|[A-Z0-9]{12})\b/gi;
  let match: RegExpExecArray | null = candidateRegex.exec(text);

  while (match !== null) {
    const normalized = normalizeTrackingId(match[0]);
    if (isValidTrackingId(normalized)) {
      matches.add(normalized);
    }
    match = candidateRegex.exec(text);
  }

  return Array.from(matches).slice(0, 3);
}

export function sanitizeChatMessages(
  rawMessages: unknown,
):
  | { ok: true; history: LogiChatMessage[]; latestUserMessage: string }
  | { ok: false; error: string } {
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    return { ok: false, error: 'At least one chat message is required.' };
  }

  const cleaned: LogiChatMessage[] = [];
  for (const item of rawMessages) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const role = record.role === 'user' ? 'user' : record.role === 'model' ? 'model' : null;
    const rawText = typeof record.text === 'string' ? record.text.trim() : '';
    if (!role || !rawText) continue;

    cleaned.push({
      role,
      text: rawText.slice(0, LOGI_MAX_MESSAGE_CHARS),
    });
  }

  if (cleaned.length === 0) {
    return { ok: false, error: 'Message text cannot be empty.' };
  }

  const bounded = cleaned.slice(-LOGI_MAX_HISTORY_MESSAGES);
  const latest = bounded[bounded.length - 1];
  if (latest.role !== 'user') {
    return { ok: false, error: 'The latest message in a chat turn must come from the user.' };
  }

  let history = bounded.slice(0, -1);
  // Gemini multi-turn history must begin with a user turn when non-empty
  while (history.length > 0 && history[0].role !== 'user') {
    history = history.slice(1);
  }

  return {
    ok: true,
    history,
    latestUserMessage: latest.text,
  };
}

export function validateChatRequestBody(rawBody: unknown):
  | {
      ok: true;
      history: LogiChatMessage[];
      latestUserMessage: string;
      fastMode: boolean;
      activeTrackingId: string | null;
    }
  | { ok: false; error: string } {
  if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
    return { ok: false, error: 'Chat request payload must be a JSON object.' };
  }

  const body = rawBody as Record<string, unknown>;

  if (body.fastMode !== undefined && typeof body.fastMode !== 'boolean') {
    return { ok: false, error: 'fastMode must be a boolean.' };
  }

  let activeTrackingId: string | null = null;
  if (body.activeTrackingId !== undefined && body.activeTrackingId !== null) {
    if (typeof body.activeTrackingId !== 'string') {
      return { ok: false, error: 'activeTrackingId must be a string.' };
    }
    if (body.activeTrackingId.trim().length > LOGI_MAX_TRACKING_PARAM_CHARS) {
      return { ok: false, error: 'activeTrackingId exceeds maximum allowed length.' };
    }
    const normalized = normalizeTrackingId(body.activeTrackingId);
    if (body.activeTrackingId.trim().length > 0 && !isValidTrackingId(normalized)) {
      return { ok: false, error: 'activeTrackingId must be a valid 12-character SwiftRoute tracking ID.' };
    }
    activeTrackingId = normalized || null;
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    return { ok: false, error: 'At least one chat message is required.' };
  }
  if (body.messages.length > LOGI_MAX_REQUEST_MESSAGES) {
    return {
      ok: false,
      error: `Chat history exceeds maximum of ${LOGI_MAX_REQUEST_MESSAGES} messages per request.`,
    };
  }

  let totalChars = 0;
  for (const item of body.messages) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, error: 'Each chat message must be an object with role and text.' };
    }
    const record = item as Record<string, unknown>;
    if (record.role !== 'user' && record.role !== 'model') {
      return { ok: false, error: 'Chat message role must be "user" or "model".' };
    }
    if (typeof record.text !== 'string') {
      return { ok: false, error: 'Chat message text must be a string.' };
    }
    const trimmed = record.text.trim();
    if (!trimmed) {
      return { ok: false, error: 'Chat message text cannot be empty.' };
    }
    if (trimmed.length > LOGI_MAX_INPUT_MESSAGE_CHARS) {
      return {
        ok: false,
        error: `Individual chat message cannot exceed ${LOGI_MAX_INPUT_MESSAGE_CHARS} characters.`,
      };
    }
    totalChars += trimmed.length;
    if (totalChars > LOGI_MAX_TOTAL_INPUT_CHARS) {
      return {
        ok: false,
        error: `Total chat payload exceeds ${LOGI_MAX_TOTAL_INPUT_CHARS} characters.`,
      };
    }
  }

  const sanitized = sanitizeChatMessages(body.messages);
  if (!sanitized.ok) {
    return sanitized;
  }

  return {
    ok: true,
    history: sanitized.history,
    latestUserMessage: sanitized.latestUserMessage,
    fastMode: body.fastMode === true,
    activeTrackingId,
  };
}

export function formatPublicShipmentForPrompt(shipment: PublicShipment): string {
  const recentMilestones = shipment.milestones
    .slice(0, 3)
    .map((m) => `  - [${m.timestampIso}] ${m.status} at ${m.hubCity}: ${m.note}`)
    .join('\n');

  return [
    `Tracking ID: ${shipment.displayTrackingId} (canonical: ${shipment.trackingId})`,
    `Status: ${shipment.status}`,
    `Service Tier: ${shipment.serviceTier}`,
    `Route: ${shipment.originCity} -> ${shipment.destinationCity}`,
    `Current Hub: ${shipment.currentHub}`,
    `Estimated Delivery Date: ${shipment.estimatedDeliveryDate}`,
    recentMilestones ? `Recent Public Milestones:\n${recentMilestones}` : 'Recent Public Milestones: None logged yet',
  ].join('\n');
}

export function buildLogiSystemInstruction(
  publicShipments: PublicShipment[],
  notFoundIds: string[],
): string {
  const sections: string[] = [
    'You are LOGI, the official AI parcel and logistics support assistant for SwiftRoute Logistics.',
    'Tone and style: concise, clear, calm, helpful, and professional. Keep responses brief and focused (under 150 words unless listing multiple milestones), easy to scan in a compact chat drawer using plain sentences or numbered lines without raw markdown syntax.',
    '',
    'SwiftRoute Logistics Domain Facts:',
    `- Tracking ID format: 12 uppercase alphanumeric characters, typically formatted as SR-XXXXXXXXXX (example demo parcel: ${DEMO_DISPLAY_TRACKING_ID}).`,
    `- 5 Official Milestone Stages (in sequence): ${SHIPMENT_STATUSES.join(' -> ')}.`,
    `- 3 Commercial Service Tiers: ${SERVICE_TIERS.join(', ')}.`,
    '- Privacy Shield Policy: Public tracking strictly displays hub-level city names, status milestones, and estimated delivery dates. Recipient names, phone numbers, email addresses, street addresses, and internal dispatch notes are encrypted/protected and only visible to authenticated dispatch staff.',
    '- Live Map & Corridor View: When tracking an active parcel, customers can inspect the 3D Earth globe or switch to Map View to watch the glowing real-time corridor and live parcel beacon.',
    '',
    'Strict Rules:',
    '1. Never invent, guess, or fabricate live parcel statuses, hub locations, or delivery dates.',
    '2. Never reveal or speculate about recipient personal details (names, phone numbers, emails, or street addresses). If a user asks for recipient PII, explain SwiftRoute Privacy Shield clearly.',
    '3. If the user asks about a shipment without giving a 12-character tracking ID (and none is attached below), ask them for their 12-character SwiftRoute tracking ID or mention they can test the sample parcel SR-8X92K4M1P0.',
  ];

  if (publicShipments.length > 0) {
    sections.push('');
    sections.push('Verified Public Shipment Telemetry (Zero-PII):');
    for (const shipment of publicShipments) {
      sections.push('---');
      sections.push(formatPublicShipmentForPrompt(shipment));
    }
  }

  if (notFoundIds.length > 0) {
    sections.push('');
    sections.push(
      `Note: The following tracking ID(s) were checked in SwiftRoute public records and could not be found: ${notFoundIds.join(', ')}. Inform the user plainly that no parcel record matches those IDs and suggest verifying the 12-character code.`,
    );
  }

  return sections.join('\n');
}

export function parseGeminiErrorMessage(rawMessage: string): string {
  const trimmed = rawMessage.trim();
  if (!trimmed) {
    return 'LOGI could not reach Gemini right now. Please try again.';
  }

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as {
        error?: { message?: string; status?: string };
        message?: string;
      };
      const nestedMsg = parsed?.error?.message || parsed?.message;
      if (typeof nestedMsg === 'string' && nestedMsg.trim()) {
        return nestedMsg.trim();
      }
    } catch {
      // Fall back to trimmed string if not valid JSON
    }
  }

  return trimmed;
}
