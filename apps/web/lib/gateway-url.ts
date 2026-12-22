export const gatewayUrl = (process.env.NEXT_PUBLIC_GATEWAY_URL ||
  "https://serve-gateway.getonlinetechapp.workers.dev").replace(/\/+$/, "");
