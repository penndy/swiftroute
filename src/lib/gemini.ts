import { GoogleGenAI, type Content } from '@google/genai';
import {
  LOGI_FAST_MODEL,
  LOGI_STANDARD_MODEL,
  type LogiChatMessage,
  type LogiModelId,
} from '../utils/logiChat.ts';

export class GeminiConfigError extends Error {
  readonly statusCode: number;

  constructor(message: string, statusCode = 503) {
    super(message);
    this.name = 'GeminiConfigError';
    this.statusCode = statusCode;
  }
}

export function getServerGeminiApiKey(): string {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  if (!key || key === 'MY_GEMINI_API_KEY') {
    throw new GeminiConfigError(
      'GEMINI_API_KEY is not configured. Add a valid key in Settings > Secrets to enable LOGI.',
      503,
    );
  }
  return key;
}

export function createGeminiClient(): GoogleGenAI {
  const apiKey = getServerGeminiApiKey();
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export interface SendLogiChatParams {
  model: LogiModelId;
  history: LogiChatMessage[];
  latestUserMessage: string;
  systemInstruction: string;
  client?: Pick<GoogleGenAI, 'chats'>;
  sleepFn?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

const GEMINI_TIMEOUT_MS = 25_000;
const TRANSIENT_RETRY_DELAYS_MS = [300, 900] as const;

export class GeminiTimeoutError extends Error {
  readonly statusCode = 504;

  constructor(message = 'LOGI timed out waiting for Gemini. Please try again.') {
    super(message);
    this.name = 'GeminiTimeoutError';
  }
}

export function isRetryableGeminiError(error: unknown): boolean {
  if (!error || error instanceof GeminiConfigError || error instanceof GeminiTimeoutError) {
    return false;
  }
  const errObj = error as { status?: unknown; code?: unknown; message?: unknown };
  if (typeof errObj.status === 'number') {
    return errObj.status === 429 || errObj.status === 500 || errObj.status === 502 || errObj.status === 503;
  }
  const code = typeof errObj.code === 'string' ? errObj.code.toUpperCase() : '';
  if (
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EAI_AGAIN' ||
    code === 'ENOTFOUND' ||
    code === 'UND_ERR_CONNECT_TIMEOUT'
  ) {
    return true;
  }
  const msg = typeof errObj.message === 'string' ? errObj.message.toLowerCase() : '';
  return msg.includes('fetch failed') || msg.includes('network error') || msg.includes('temporarily unavailable');
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runChatTurnWithModel(
  ai: Pick<GoogleGenAI, 'chats'>,
  model: LogiModelId,
  sdkHistory: Content[],
  latestUserMessage: string,
  systemInstruction: string,
  timeoutMs: number,
): Promise<{ reply: string; model: LogiModelId }> {
  const chat = ai.chats.create({
    model,
    history: sdkHistory,
    config: {
      systemInstruction,
    },
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const response = await Promise.race([
    chat.sendMessage({
      message: latestUserMessage,
    }),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new GeminiTimeoutError()), timeoutMs);
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });

  const reply = typeof response.text === 'string' ? response.text.trim() : '';
  if (!reply) {
    throw new Error('LOGI received an empty response from Gemini. Please try rephrasing your question.');
  }

  return { reply, model };
}

async function runChatTurnWithRetry(
  ai: Pick<GoogleGenAI, 'chats'>,
  model: LogiModelId,
  sdkHistory: Content[],
  latestUserMessage: string,
  systemInstruction: string,
  timeoutMs: number,
  sleepFn: (ms: number) => Promise<void>,
): Promise<{ reply: string; model: LogiModelId }> {
  let attempt = 0;
  while (true) {
    try {
      return await runChatTurnWithModel(
        ai,
        model,
        sdkHistory,
        latestUserMessage,
        systemInstruction,
        timeoutMs,
      );
    } catch (error) {
      if (attempt < TRANSIENT_RETRY_DELAYS_MS.length && isRetryableGeminiError(error)) {
        const delayMs = TRANSIENT_RETRY_DELAYS_MS[attempt];
        attempt += 1;
        await sleepFn(delayMs);
        continue;
      }
      throw error;
    }
  }
}

export async function sendLogiChatTurn({
  model,
  history,
  latestUserMessage,
  systemInstruction,
  client,
  sleepFn = defaultSleep,
  timeoutMs = GEMINI_TIMEOUT_MS,
}: SendLogiChatParams): Promise<{ reply: string; model: LogiModelId }> {
  const ai = client ?? createGeminiClient();

  const sdkHistory: Content[] = history.map((msg) => ({
    role: msg.role,
    parts: [{ text: msg.text }],
  }));

  try {
    return await runChatTurnWithRetry(
      ai,
      model,
      sdkHistory,
      latestUserMessage,
      systemInstruction,
      timeoutMs,
      sleepFn,
    );
  } catch (error) {
    const errObj = error as { status?: number } | undefined;
    if (errObj?.status === 503 && model === LOGI_STANDARD_MODEL) {
      return await runChatTurnWithRetry(
        ai,
        LOGI_FAST_MODEL,
        sdkHistory,
        latestUserMessage,
        systemInstruction,
        timeoutMs,
        sleepFn,
      );
    }
    throw error;
  }
}
