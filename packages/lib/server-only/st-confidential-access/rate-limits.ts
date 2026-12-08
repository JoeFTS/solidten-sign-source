import { createRateLimit } from '../rate-limit/rate-limit';

// Counted per link (a hash of the token) with a per-IP backstop. A viewer fetches each file a few
// times, plus field images: 200 a minute per link is far above a normal page, and a script pulling
// the PDF in a loop meets it within seconds. 1000 per IP leaves room for an office behind one address.
export const recipientTokenFileRateLimit = createRateLimit({
  action: 'files.token',
  max: 200,
  globalMax: 1000,
  window: '1m',
});

// On top of the 60-second wait between two codes: five codes an hour per link, so at most 25
// guesses an hour (five per code) at a one-in-a-million code.
export const confidentialCodeSendRateLimit = createRateLimit({
  action: 'confidential.code-send',
  max: 5,
  globalMax: 30,
  window: '1h',
});

// Over a link's 30 days the hourly limit alone would allow some 18,000 guesses. Ten codes a day
// (50 guesses) keeps a forwarded link's chance near 0.15% a month; a real recipient needs one or two.
export const confidentialCodeDailySendRateLimit = createRateLimit({
  action: 'confidential.code-send-daily',
  max: 10,
  globalMax: 200,
  window: '1d',
});

export const confidentialCodeVerifyRateLimit = createRateLimit({
  action: 'confidential.code-verify',
  max: 20,
  globalMax: 100,
  window: '15m',
});
