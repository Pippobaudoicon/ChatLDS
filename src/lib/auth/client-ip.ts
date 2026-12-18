// The header Vercel sets to the visitor's IP (same value as x-forwarded-for, but kept when
// another proxy sits in front) and never takes from the client. Absent locally.
export const CLIENT_IP_HEADER = "x-vercel-forwarded-for";
