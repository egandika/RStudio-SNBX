import { IsolatedPlaytest } from './isolatedPlaytest';
export function createBrowserIsolatedPlaytest():IsolatedPlaytest {
  return new IsolatedPlaytest(()=>{
    if(typeof Worker==='undefined')throw new Error('Dedicated Workers are unavailable; no main-thread fallback');
    return new Worker(new URL('./isolatedPlaytest.worker.ts',import.meta.url),{type:'module',name:'Isolated playtest'});
  });
}
export const browserIsolatedPlaytest=createBrowserIsolatedPlaytest();
