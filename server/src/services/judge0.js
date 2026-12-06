import { config } from '../config.js';

// Judge0 CE language ids — https://ce.judge0.com/languages
export const JUDGE0_LANGUAGE_IDS = {
  javascript: 63, // Node.js 12.14.0
  python: 71, // Python 3.8.1
  cpp: 54, // C++ (GCC 9.2.0)
  java: 62, // Java (OpenJDK 13.0.1)
};

const toBase64 = (s) => Buffer.from(s ?? '', 'utf8').toString('base64');
const fromBase64 = (s) => (s ? Buffer.from(s, 'base64').toString('utf8') : '');

export class ExecutionError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

/**
 * Runs code on Judge0 synchronously (wait=true) and returns a normalised result.
 * fetchImpl is injectable so the service can be unit-tested without the network.
 */
export async function runCode({ language, code, stdin = '' }, { fetchImpl = fetch, judge0 = config.judge0 } = {}) {
  const languageId = JUDGE0_LANGUAGE_IDS[language];
  if (!languageId) throw new ExecutionError(`Unsupported language: ${language}`, 400);

  const headers = { 'Content-Type': 'application/json' };
  if (judge0.apiKey) {
    headers['X-RapidAPI-Key'] = judge0.apiKey;
    if (judge0.apiHost) headers['X-RapidAPI-Host'] = judge0.apiHost;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  let res;
  try {
    res = await fetchImpl(`${judge0.url}/submissions?base64_encoded=true&wait=true`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ language_id: languageId, source_code: toBase64(code), stdin: toBase64(stdin) }),
      signal: controller.signal,
    });
  } catch (err) {
    throw new ExecutionError(err.name === 'AbortError' ? 'Code execution timed out' : 'Code runner unreachable');
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 429) throw new ExecutionError('Code runner is busy, try again in a minute', 429);
  if (!res.ok) throw new ExecutionError(`Code runner error (${res.status})`);

  const data = await res.json();
  return {
    status: data.status?.description ?? 'Unknown',
    stdout: fromBase64(data.stdout),
    stderr: fromBase64(data.stderr),
    compileOutput: fromBase64(data.compile_output),
    time: data.time ? Number(data.time) : null,
    memoryKb: data.memory ?? null,
  };
}
