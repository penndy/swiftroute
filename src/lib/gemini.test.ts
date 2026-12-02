import assert from 'node:assert/strict';
import test from 'node:test';
import {
  GeminiConfigError,
  getServerGeminiApiKey,
  isRetryableGeminiError,
  sendLogiChatTurn,
} from './gemini.ts';

test('getServerGeminiApiKey throws GeminiConfigError 503 when missing or set to placeholder', () => {
  const prev = process.env.GEMINI_API_KEY;
  try {
    delete process.env.GEMINI_API_KEY;
    assert.throws(
      () => getServerGeminiApiKey(),
      (err: unknown) => err instanceof GeminiConfigError && err.statusCode === 503,
    );

    process.env.GEMINI_API_KEY = 'MY_GEMINI_API_KEY';
    assert.throws(
      () => getServerGeminiApiKey(),
      (err: unknown) => err instanceof GeminiConfigError && err.statusCode === 503,
    );

    process.env.GEMINI_API_KEY = '  AIzaValidSampleKeyForUnitCheck  ';
    assert.equal(getServerGeminiApiKey(), 'AIzaValidSampleKeyForUnitCheck');
  } finally {
    if (prev === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = prev;
    }
  }
});

test('sendLogiChatTurn omits deprecated config options and sends systemInstruction cleanly', async () => {
  let capturedParams: Record<string, unknown> | undefined;
  const mockClient = {
    chats: {
      create: (params: Record<string, unknown>) => {
        capturedParams = params;
        return {
          sendMessage: async () => ({ text: 'Parcel is on schedule.' }),
        };
      },
    },
  } as unknown as Parameters<typeof sendLogiChatTurn>[0]['client'];

  const result = await sendLogiChatTurn({
    model: 'gemini-4-hydrogen',
    history: [],
    latestUserMessage: 'Where is SR-8X92K4M1P0?',
    systemInstruction: 'Brief logistics assistant instruction.',
    client: mockClient,
    sleepFn: async () => {},
  });

  assert.equal(result.reply, 'Parcel is on schedule.');
  assert.equal(result.model, 'gemini-4-hydrogen');
  const config = (capturedParams?.config ?? {}) as Record<string, unknown>;
  assert.equal('temperature' in config, false);
  assert.equal('maxOutputTokens' in config, false);
  assert.equal(config.systemInstruction, 'Brief logistics assistant instruction.');
});

test('sendLogiChatTurn retries transient 429/500 errors with [300, 900]ms backoff and does not retry 400', async () => {
  const sleepDelays: number[] = [];
  let attempts = 0;

  const retryClient = {
    chats: {
      create: () => ({
        sendMessage: async () => {
          attempts += 1;
          if (attempts === 1) {
            throw Object.assign(new Error('Rate limited'), { status: 429 });
          }
          if (attempts === 2) {
            throw Object.assign(new Error('Internal error'), { status: 500 });
          }
          return { text: 'Recovered reply after transient failures.' };
        },
      }),
    },
  } as unknown as Parameters<typeof sendLogiChatTurn>[0]['client'];

  const recovered = await sendLogiChatTurn({
    model: 'gemini-4-hydrogen',
    history: [],
    latestUserMessage: 'Status check',
    systemInstruction: 'Instruction',
    client: retryClient,
    sleepFn: async (ms) => {
      sleepDelays.push(ms);
    },
  });

  assert.equal(attempts, 3);
  assert.deepEqual(sleepDelays, [300, 900]);
  assert.equal(recovered.reply, 'Recovered reply after transient failures.');

  // Non-retryable 400 fails immediately without sleeping
  const nonRetrySleeps: number[] = [];
  let badReqAttempts = 0;
  const badReqClient = {
    chats: {
      create: () => ({
        sendMessage: async () => {
          badReqAttempts += 1;
          throw Object.assign(new Error('Bad request'), { status: 400 });
        },
      }),
    },
  } as unknown as Parameters<typeof sendLogiChatTurn>[0]['client'];

  await assert.rejects(
    () =>
      sendLogiChatTurn({
        model: 'gemini-4-hydrogen',
        history: [],
        latestUserMessage: 'Bad',
        systemInstruction: 'Instruction',
        client: badReqClient,
        sleepFn: async (ms) => {
          nonRetrySleeps.push(ms);
        },
      }),
    (err: unknown) => (err as { status?: number }).status === 400,
  );
  assert.equal(badReqAttempts, 1);
  assert.deepEqual(nonRetrySleeps, []);
  assert.equal(isRetryableGeminiError(new GeminiConfigError('missing')), false);
});

test('sendLogiChatTurn falls back from gemini-4-hydrogen to gemini-3.1-flash-lite on persistent 503', async () => {
  const calledModels: string[] = [];
  const sleepDelays: number[] = [];

  const fallbackClient = {
    chats: {
      create: ({ model }: { model: string }) => {
        calledModels.push(model);
        return {
          sendMessage: async () => {
            if (model === 'gemini-4-hydrogen') {
              throw Object.assign(new Error('Service unavailable'), { status: 503 });
            }
            return { text: 'Fallback fast model response.' };
          },
        };
      },
    },
  } as unknown as Parameters<typeof sendLogiChatTurn>[0]['client'];

  const result = await sendLogiChatTurn({
    model: 'gemini-4-hydrogen',
    history: [],
    latestUserMessage: 'Where is my shipment?',
    systemInstruction: 'Instruction',
    client: fallbackClient,
    sleepFn: async (ms) => {
      sleepDelays.push(ms);
    },
  });

  assert.equal(result.model, 'gemini-3.1-flash-lite');
  assert.equal(result.reply, 'Fallback fast model response.');
  assert.deepEqual(sleepDelays, [300, 900]);
  assert.equal(calledModels.filter((m) => m === 'gemini-4-hydrogen').length, 3);
  assert.equal(calledModels[calledModels.length - 1], 'gemini-3.1-flash-lite');
});
