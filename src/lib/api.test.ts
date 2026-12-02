import assert from 'node:assert/strict';
import test from 'node:test';
import { apiUrl } from './api.ts';

test('apiUrl keeps local same-origin paths and joins deployed API origins', () => {
  assert.equal(apiUrl('/api/chat', ''), '/api/chat');
  assert.equal(apiUrl('api/chat', 'https://api.example.com/'), 'https://api.example.com/api/chat');
});
