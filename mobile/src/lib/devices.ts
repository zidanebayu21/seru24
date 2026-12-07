import { createDeviceCore } from '../../../web/shared/device-core';
import { rpc, secureFetch, session } from './core';

// Layar Perangkat (screens/DevicesScreen.tsx); logika bersama web di shared/device-core.ts.
export const devices = createDeviceCore({
  rpc,
  logoutOthers: async () => secureFetch('/api/auth/logout-others', { access_token: await session.getAccessToken() }),
});
