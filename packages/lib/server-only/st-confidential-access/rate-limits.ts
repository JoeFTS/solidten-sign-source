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

// Over a link's 60 days the hourly limit alone would allow some 36,000 guesses. Ten codes a day
// (50 guesses) is 3,000 guesses in 60 days, so a forwarded link's chance stays near 0.3% per link
// lifetime (under the 0.5% we accept); a real recipient needs one or two codes. A new link from an
// approved request starts another 60 days, but only with the sender's yes each time.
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

// "Request a new link": one open request per recipient already stops repeats, so this only caps
// churn (a request that is answered and expires again). Per link (hash of the token), with a
// per-IP backstop for one address walking many expired links.
export const confidentialLinkRequestRateLimit = createRateLimit({
  action: 'confidential.link-request',
  max: 3,
  globalMax: 30,
  window: '1d',
});

// The sender's "Send new link" button. Keyed on a hash of the approval token; one approval uses
// it up, so a handful covers a double click and a reload.
export const confidentialLinkApproveRateLimit = createRateLimit({
  action: 'confidential.link-approve',
  max: 10,
  globalMax: 60,
  window: '1h',
});

// Opening the approval page (GET) shows the title and the recipient's name. The token cannot be
// guessed, so this only stops one address from walking pages: per approval token and per IP.
export const confidentialLinkApproveViewRateLimit = createRateLimit({
  action: 'confidential.link-approve-view',
  max: 30,
  globalMax: 300,
  window: '1h',
});
