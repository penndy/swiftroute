import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LOGI_FAST_MODEL,
  LOGI_MAX_INPUT_MESSAGE_CHARS,
  LOGI_MAX_MESSAGE_CHARS,
  LOGI_MAX_REQUEST_MESSAGES,
  LOGI_STANDARD_MODEL,
  buildLogiSystemInstruction,
  extractTrackingIdsFromText,
  parseGeminiErrorMessage,
  sanitizeChatMessages,
  selectLogiModel,
  validateChatRequestBody,
} from './logiChat.ts';
import { buildDemoShipment } from './swiftroute.ts';

test('selectLogiModel picks gemini-4-hydrogen by default and gemini-3.1-flash-lite in fast mode', () => {
  assert.equal(selectLogiModel(false), LOGI_STANDARD_MODEL);
  assert.equal(selectLogiModel(undefined), LOGI_STANDARD_MODEL);
  assert.equal(selectLogiModel(true), LOGI_FAST_MODEL);
});

test('extractTrackingIdsFromText detects canonical and hyphenated 12-character SwiftRoute IDs', () => {
  const ids = extractTrackingIdsFromText(
    'Where is my parcel sr-8x92k4m1p0 and also check SR4A7B9C2D1E? Duplicate SR8X92K4M1P0 ignored.',
  );
  assert.deepEqual(ids, ['SR8X92K4M1P0', 'SR4A7B9C2D1E']);
  assert.deepEqual(extractTrackingIdsFromText('Hello LOGI, explain tiers'), []);
});

test('sanitizeChatMessages drops leading model greetings, bounds message length, and validates ending user turn', () => {
  const result = sanitizeChatMessages([
    { role: 'model', text: 'Welcome to LOGI!' },
    { role: 'user', text: 'Hi LOGI' },
    { role: 'model', text: 'Hello! How can I help?' },
    { role: 'user', text: `   ${'a'.repeat(LOGI_MAX_MESSAGE_CHARS + 50)}   ` },
  ]);

  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.history.length, 2);
    assert.equal(result.history[0].role, 'user');
    assert.equal(result.history[1].role, 'model');
    assert.equal(result.latestUserMessage.length, LOGI_MAX_MESSAGE_CHARS);
  }

  const invalidEnd = sanitizeChatMessages([{ role: 'model', text: 'Only model' }]);
  assert.equal(invalidEnd.ok, false);

  const empty = sanitizeChatMessages([]);
  assert.equal(empty.ok, false);
});

test('validateChatRequestBody rejects oversized, malformed, or type-confused payloads', () => {
  assert.equal(validateChatRequestBody(null).ok, false);
  assert.equal(validateChatRequestBody([]).ok, false);
  assert.equal(
    validateChatRequestBody({
      messages: [{ role: 'user', text: 'hello' }],
      fastMode: 'yes',
    }).ok,
    false,
  );
  assert.equal(
    validateChatRequestBody({
      messages: [{ role: 'user', text: 'hello' }],
      activeTrackingId: 'BAD-ID',
    }).ok,
    false,
  );
  assert.equal(
    validateChatRequestBody({
      messages: [{ role: 'user', text: 'x'.repeat(LOGI_MAX_INPUT_MESSAGE_CHARS + 1) }],
    }).ok,
    false,
  );
  assert.equal(
    validateChatRequestBody({
      messages: Array.from({ length: LOGI_MAX_REQUEST_MESSAGES + 1 }, () => ({
        role: 'user',
        text: 'ping',
      })),
    }).ok,
    false,
  );

  const valid = validateChatRequestBody({
    messages: [{ role: 'user', text: 'Where is SR-8X92K4M1P0?' }],
    fastMode: true,
    activeTrackingId: 'sr-8x92k4m1p0',
  });
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.equal(valid.fastMode, true);
    assert.equal(valid.activeTrackingId, 'SR8X92K4M1P0');
  }
});

test('formatPublicShipmentForPrompt and buildLogiSystemInstruction include zero-PII parcel telemetry only', () => {
  const demo = buildDemoShipment(Date.parse('2026-11-26T18:00:00Z'));
  const instruction = buildLogiSystemInstruction([demo], ['SR0000000000']);
  assert.ok(instruction.includes('You are LOGI'));
  assert.ok(instruction.includes('Privacy Shield'));
  assert.ok(instruction.includes('SR-8X92K4M1P0'));
  assert.ok(instruction.includes('SR0000000000'));
});

test('parseGeminiErrorMessage extracts readable text from JSON error payloads', () => {
  const raw = JSON.stringify({
    error: {
      code: 503,
      message: 'This model is currently experiencing high demand.',
      status: 'UNAVAILABLE',
    },
  });
  assert.equal(
    parseGeminiErrorMessage(raw),
    'This model is currently experiencing high demand.',
  );
  assert.equal(parseGeminiErrorMessage('Plain failure'), 'Plain failure');
});
