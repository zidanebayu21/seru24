import { createDeviceCore } from '#shared/device-core'

// Halaman Perangkat (pages/akun/perangkat.vue); logika bersama mobile di shared/device-core.ts.
export const devices = createDeviceCore({
  rpc,
  logoutOthers: async () => secureFetch('/api/auth/logout-others', { access_token: await getAccessToken() }),
})
