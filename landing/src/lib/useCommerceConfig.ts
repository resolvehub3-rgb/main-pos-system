import {useEffect, useState} from 'react';
import {
  hasSyncCommerceConfig,
  loadRuntimeCommerceConfig,
  readCommerceEnv,
  type PublicCommerceEnv,
} from './commerceClient';

export interface CommerceConfigState {
  ready: boolean;
  env: PublicCommerceEnv;
  configKey: string;
}

/**
 * Resolves public Supabase config synchronously from Vite/localStorage when
 * available, or asynchronously from `/api/public-config` at runtime.
 */
export function useCommerceConfig(): CommerceConfigState {
  const [ready, setReady] = useState<boolean>(() => hasSyncCommerceConfig());
  const [env, setEnv] = useState<PublicCommerceEnv>(() => readCommerceEnv());

  useEffect(() => {
    if (ready) return;
    let active = true;
    void loadRuntimeCommerceConfig().then((resolved) => {
      if (!active) return;
      setEnv(resolved);
      setReady(true);
    });
    return () => {
      active = false;
    };
  }, [ready]);

  const configKey = `${env.supabaseUrl}::${env.supabaseAnonKey}`;
  return {ready, env, configKey};
}
