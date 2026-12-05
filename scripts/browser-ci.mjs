import {randomBytes} from 'node:crypto';
import {mkdir,writeFile,rm} from 'node:fs/promises';
import {writeFileSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
import {preview,createLogger} from 'vite';
await mkdir('.cache/audit',{recursive:true});const credentialFile=resolve('.cache/browser-ci-credential.log');
const token=randomBytes(32).toString('hex');process.env.SBOX_AGENT_TOKEN=token;process.env.SBOX_STUDIO_MCP_ENABLED='0';
const logger=createLogger('silent');logger.info=message=>{if(message.includes('bearer token:'))writeFileSync(credentialFile,message,{mode:0o600});};
const results=[];let server;
const cases=['diagnostics.browser.mjs','stage8.browser.mjs','persistence.browser.mjs','stage6.browser.mjs','stage7.browser.mjs','stage3.production.browser.mjs','liveWorker.browser.mjs','isolatedPlaytest.browser.mjs'];
try{
 server=await preview({customLogger:logger,preview:{host:'0.0.0.0',port:0,strictPort:false}});
 const address=server.httpServer.address();if(!address||typeof address!=='object')throw new Error('Browser audit server unavailable');
 const env={...process.env,SBOX_BROWSER_URL:`http://127.0.0.1:${address.port}`,SBOX_AUDIT_SERVER_LOG:credentialFile,SBOX_PRODUCTION_ONLY:'1'};
 for(const test of cases){
  const start=performance.now();const result=await new Promise(resolveResult=>{
   const child=spawn(process.execPath,['tests/'+test],{env,stdio:['ignore','pipe','pipe'],detached:process.platform!=='win32'});let log='',timedOut=false;
   const append=data=>{if(log.length<64000)log+=data.toString().slice(0,64000-log.length);};child.stdout.on('data',append);child.stderr.on('data',append);
   const kill=()=>{try{if(process.platform!=='win32')process.kill(-child.pid,'SIGKILL');else child.kill('SIGKILL');}catch{}};
   const timer=setTimeout(()=>{timedOut=true;kill();},120000);
   child.on('error',error=>append(String(error)));child.on('close',code=>{clearTimeout(timer);kill();resolveResult({test,status:code===0&&!timedOut?'passed':'failed',exitCode:code,timedOut,elapsedMs:Math.round(performance.now()-start),log:log.split(token).join('[redacted]')});});
  });results.push(result);console.log(`${result.status}: ${test} (${result.elapsedMs}ms)`);if(result.status!=='passed'){console.error(result.log);throw new Error('Production browser acceptance failed');}
 }
}finally{
 if(server){server.httpServer.closeAllConnections?.();await new Promise(resolveClose=>server.httpServer.close(resolveClose));}
 await rm(credentialFile,{force:true});await writeFile('.cache/audit/browser-results.json',JSON.stringify({format:'snbx-browser-audit-v1',nativeStudioVerified:false,results},null,2)+'\n');
}
